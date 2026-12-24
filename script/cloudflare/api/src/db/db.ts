// Drizzle access layer for D1.
//
// - createDb(env.DB) -> typed drizzle instance (schema in ./schema.ts)
// - guard(db, expected, ...postconditions) -> the _txn_guard statement that
//   aborts a batch unless the preceding statement changed exactly `expected`
//   rows and every postcondition is true. Postconditions are SQL expressions
//   built with drizzle `sql` fragments, so column names are checked by tsc.
//   SQLite `changes()` only reports the LAST statement of a batch, so a guard
//   covers every earlier write through its postconditions (see db tests).
// - runBatch(db, [...]) -> executes one atomic D1 batch; results[i].meta.changes
//   tells how many rows each write touched (0 = conditional write missed).
// - changesOf(result) -> number of rows changed by a write.
//
// D1 has no interactive transactions. Read-then-write logic MUST be expressed
// as a conditional write followed by guard() inside one batch.

import { drizzle } from "drizzle-orm/d1";
import { sql, type SQL } from "drizzle-orm";
import { schema, txnGuard } from "./schema.ts";

export type Db = ReturnType<typeof createDb>;

export function createDb(d1: D1Database) {
    return drizzle(d1, { schema });
}

export function guard(db: Db, expected: number = 1, ...postconditions: SQL[]) {
    const cond = sql.join([sql`changes() = ${expected}`, ...postconditions.map(c => sql`(${c})`)], sql` AND `);
    return db.insert(txnGuard)
        .values({ id: 1, ok: sql`CASE WHEN ${cond} THEN 1 ELSE 0 END` })
        .onConflictDoUpdate({
            target: txnGuard.id,
            set: { ok: sql`CASE WHEN ${txnGuard.ok} = 1 AND excluded.ok = 1 THEN 1 ELSE 0 END` }
        });
}

type BatchItems = NonNullable<Parameters<Db["batch"]>[0]>;
export type BatchItem = BatchItems extends readonly (infer U)[] ? U : never;

/** Run one atomic D1 batch; returns one D1Result per item (meta.changes per write). */
export async function runBatch(db: Db, items: BatchItem[]): Promise<D1Result[]> {
    if (!items.length) return [];
    const [first, ...rest] = items;
    return db.batch([first, ...rest]);
}

export interface ChangesMeta {
    changes?: number;
}

/** Number of rows changed by a write (D1 meta.changes). */
export function changesOf(result: { meta?: ChangesMeta | null } | null | undefined): number {
    return Number(result?.meta?.changes ?? 0);
}

/** Boolean helper for "this conditional write hit exactly one row". */
export function changedOne(result: { meta?: ChangesMeta | null } | null | undefined): boolean {
    return changesOf(result) === 1;
}
