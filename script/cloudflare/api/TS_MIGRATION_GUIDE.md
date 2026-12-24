# TypeScript + Drizzle migration guide (wkjasdka-api Worker)

Every file in `src/` was mechanically renamed `.mjs` → `.ts` and got a
`// @ts-nocheck` header. Your job is to convert ONLY your assigned file(s) to
strict TypeScript that uses Drizzle for all database access. Everything else
(`src/db/schema.ts`, `src/db/db.ts`, `src/types.ts`, `src/lib/session-auth.ts`,
`src/lib/two-step.ts`, tests, configs) is already done and must not be edited.

## Non-negotiable rules

1. Remove the `// @ts-nocheck` line; the file must pass `npx tsc -p tsconfig.json`.
2. **Preserve behaviour exactly.** Same routes, status codes, response bodies,
   messages, headers, ordering of reads/writes, TTLs, limits, error handling,
   logging. This is a port, not a redesign. Do not "improve" logic.
3. Types: no `any` (`unknown` + narrowing is fine), no `@ts-ignore`, no
   `as any`. Avoid `as` casts except narrow, documented cases (e.g.
   `req.params.id as string` from Express is NOT needed — use `String(req.params.id)`).
4. Never build SQL by string interpolation of values. Column/table names only
   through drizzle references (`${table.column}` inside `sql` templates).
5. Keep the existing comments (they document Render parity decisions). Update
   only comments that mention `pool.query`, `?1` placeholders or `rowCount`.
6. No new dependencies. Do not change public HTTP behaviour.

## Imports you will use

```ts
import type { Express, Request, Response, NextFunction } from "express";
import { and, or, eq, ne, gt, gte, lt, lte, isNull, isNotNull, inArray, notInArray, like, desc, asc, sql, count } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { changesOf, guard, runBatch, type Db } from "../db/db.ts";
import { loginUsers, loginSessions, /* ...tables... */ } from "../db/schema.ts";
import type { AppDeps, AppEnv, LoginSession, HmacFn, SendEmail } from "../types.ts";
```

Signature: `export function registerXRoutes(app: Express, deps: AppDeps): void`.
Destructure at the top: `const { db, ensureSchema, hmac, sendEmail, env, now, logger, fetchImpl, sessionAuth } = deps;`
(`pool` becomes `db`; there is no `pool` any more.)

## Schema and value shapes (src/db/schema.ts)

- Column property names are camelCase (`loginSessions.accountId`), SQL names snake_case.
- Timestamp columns: accept `Date | ISO string` on write, return `Date` on read
  (nullable columns return `Date | null`). Keep the existing `iso(at)` strings.
- Boolean columns: write `true/false`, read `boolean`.
- `accountPasskeys.transports`: write `string[]`, read `string[]` (json column).
- `accountPasskeys.publicKey`: write/read `Buffer` (blob).
- Integer PK `id` columns and `uid`, `counter`, `lastUsedStep`: numbers.
- `text("x", { enum: [...] })` columns accept only the listed strings.

## Query translation cheat-sheet

The old code is node-postgres style (`pool.query(sql, params)` → `{ rows, rowCount }`).

```ts
// SELECT one row
const row = await db.select({ a: t.colA, b: t.colB }).from(t).where(eq(t.k, v)).get(); // T | undefined
// SELECT many
const rows = await db.select().from(t).where(and(eq(t.k, v), isNull(t.x))).orderBy(desc(t.createdAt)).limit(10);
// rowCount on a SELECT  → rows.length

// INSERT ... RETURNING
const inserted = await db.insert(t).values({ ... }).returning({ id: t.id });   // array
const inserted = await db.insert(t).values({ ... }).returning().get();          // first row | undefined

// INSERT / UPDATE / DELETE without RETURNING
const res = await db.insert(t).values({ ... }).run();      // D1Result
const res = await db.update(t).set({ col: v }).where(eq(t.k, v)).run();
const res = await db.delete(t).where(eq(t.k, v)).run();
// old `rowCount === 1` (write)  → changesOf(res) === 1 ; rowCount === 0 → changesOf(res) === 0

// INSERT ... ON CONFLICT (a) DO NOTHING
db.insert(t).values({ ... }).onConflictDoNothing({ target: t.a })
// INSERT ... ON CONFLICT (a) DO UPDATE SET col = excluded.col
db.insert(t).values({ ... }).onConflictDoUpdate({ target: t.a, set: { col: sql`excluded.col` } })

// Aggregates
const agg = await db.select({ c: sql<number>`COUNT(*)`, m: sql<number>`MAX(${t.n})` }).from(t).where(...).get();
// old code usually did Number(row.count || 0): keep that.

// EXISTS / CASE / other expressions: drizzle sql fragments with column refs
const expr = sql`EXISTS (SELECT 1 FROM ${loginSessions} WHERE ${loginSessions.tokenHash} = ${hash})`;
// values inside sql`` are bound parameters automatically.
```

Joins:

```ts
const row = await db.select({ u: loginUsers, s: loginSessions })
  .from(loginSessions).innerJoin(loginUsers, eq(loginUsers.accountId, loginSessions.accountId)).where(...).get();
// or select individual columns; left-joined columns are typed nullable.
```

For `SELECT 1 ... LIMIT 1` existence checks: `db.select({ one: sql<number>`1` }).from(t).where(...).limit(1)` then `.length > 0`.

## Atomic batches and guard()

D1 has no interactive transactions. Multi-write operations are ONE batch:

```ts
// OLD
await pool.batch([
  { sql: "UPDATE t SET a = ?1 WHERE b = ?2 AND c = ?3", params: [x, y, z] },
  guard(1, { sql: "EXISTS (SELECT 1 FROM t WHERE b = ?)", params: [y] })
]);
// NEW
const results = await runBatch(db, [
  db.update(t).set({ a: x }).where(and(eq(t.b, y), eq(t.c, z))),
  guard(db, 1, sql`EXISTS (SELECT 1 FROM ${t} WHERE ${t.b} = ${y})`)
]);
// results[i].meta.changes (use changesOf(results[i])) — same as before.
```

`guard(db, expected, ...postconditions)` = the `_txn_guard` statement that
aborts the batch unless the preceding statement changed exactly `expected`
rows AND every postcondition is true. Postconditions are drizzle `sql`
fragments. Several guards may appear in one batch.

Placement rules (unchanged): a guard must directly follow the write it checks;
for multi-write batches the last guard must carry postconditions covering every
earlier write.

## Helpers already provided

- `src/lib/two-step.ts`: `usableEmailSql(now)`, `otherFactorExists(method, accountId, now, credentialId?)`
  → **return drizzle `SQL`** (pass straight to guard/where), and
  `getRecoveryCodeVerificationTargets(db, accountId, now)`, `getRecoveryCodeStatus(db, accountId)`,
  `getTwoStepAvailableMethods(db, accountId, now)`, `isTwoStepEnabled(db, accountId)`.
  The old `startIndex` / `{sql, params}` plumbing is gone: do not renumber placeholders.
- `src/lib/session-auth.ts`: `sessionAuth.requireSession`, `sessionAuth.requireRecentSecurityVerification`,
  `sessionAuth.hasRecentSecurityVerification(session, at)`, `sessionAuth.newSessionInsert(account, req, at)`
  → `{ token, expiresAtIso, statement }`; push `.statement` into `runBatch`.
- `req.loginSession` is typed as `LoginSession` (snake_case fields: `username`, `account_id`,
  `username_key`, `session_id`, `expires_at: Date`, `token_hash`, `security_verified_at: Date | null`).
  Inside `requireSession`-protected handlers it is present; use `req.loginSession!` ONLY after that
  middleware, or a local `const session = req.loginSession; if (!session) return res.status(401)...` is NOT wanted
  (behaviour must not change) — prefer a tiny helper `const session = requireLogin(req)` that throws
  if missing, or non-null assertion with a comment `// set by requireSession`.
- `src/db/db.ts`: `type Db`, `guard`, `runBatch`, `changesOf`, `changedOne`, `type BatchItem`.

## Request bodies / params

```ts
const body = (req.body ?? {}) as Record<string, unknown>;
const email = typeof body.email === "string" ? body.email : "";
const param = String(req.params.sessionId ?? "");
```
Keep every existing validation and error message exactly.

## Verification (required before you finish)

```bash
cd /home/ubuntu/repo/script/cloudflare/api
npx tsc -p tsconfig.json 2>&1 | grep -E "YOUR/FILE/PATH"    # must print nothing
grep -n "@ts-nocheck\|pool\.\|rowCount" YOUR/FILE             # must print nothing
```

The shared tests (`test/registration.test.ts`, `test/login-security.test.ts`)
run through `createApp` and may not pass until all files are migrated — that
is expected; do not edit tests. You may write a scratch script under
`/tmp` to sanity-check a query against `test/fake-d1.ts` if useful.
