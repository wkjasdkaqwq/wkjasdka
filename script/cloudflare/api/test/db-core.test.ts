// Drizzle access-layer semantics against the real migration DDL:
// - guard() aborts the whole batch when its expected change count or any
//   postcondition is false, and several guards in one batch must all hold;
// - postconditions can observe rows written earlier in the same batch;
// - runBatch() reports per-statement changes() and rolls back on failure;
// - writes that match nothing report changes = 0 (conditional-write miss).
import test from "node:test";
import assert from "node:assert/strict";
import { and, eq, sql } from "drizzle-orm";
import { createFakeD1, asD1, type FakeD1 } from "./fake-d1.ts";
import { createDb, guard, runBatch, changesOf, changedOne } from "../src/db/db.ts";
import { loginUsers, verifiedEmails } from "../src/db/schema.ts";

function setup(): { fake: FakeD1; db: ReturnType<typeof createDb> } {
    const fake = createFakeD1();
    fake.applyMigration("../migrations/0001_account_core.sql");
    fake.applyMigration("../migrations/0002_login_security.sql");
    fake.applyMigration("../migrations/0003_community_sso.sql"); fake.applyMigration("../migrations/0004_community_core.sql");
fake.applyMigration("../migrations/0005_community_push.sql"); fake.applyMigration("../migrations/0006_account_emails_language_sync.sql"); fake.applyMigration("../migrations/0007_community_sponsor_badges.sql");
    return { fake, db: createDb(asD1(fake)) };
}

async function count(fake: FakeD1, table: string): Promise<number> {
    const row = fake._raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
    return Number(row.n);
}

const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const emailRow = (id: string, email: string) => ({
    emailKey: id,
    deliveryEmail: email,
    accountId: ACCOUNT,
    verifiedAt: new Date("2026-12-24T00:00:00.000Z")
});
const userRow = {
    username: "alice", usernameKey: "alice", accountId: ACCOUNT,
    passwordSalt: "salt", passwordHash: "hash"
};
async function seed(fake: FakeD1, db: ReturnType<typeof createDb>) {
    await db.insert(loginUsers).values(userRow);
    void fake;
}

test("guard passes when the write changed the expected rows and the postcondition holds", async () => {
    const { fake, db } = setup();
    await seed(fake, db);
    const results = await runBatch(db, [
        db.insert(verifiedEmails).values(emailRow("e1", "a@example.com")),
        guard(db, 1, sql`EXISTS (SELECT 1 FROM ${verifiedEmails} WHERE ${verifiedEmails.deliveryEmail} = ${"a@example.com"})`)
    ]);
    assert.equal(changesOf(results[0]), 1);
    assert.equal(await count(fake, "verified_emails"), 1);
});

test("guard aborts and rolls back the batch when a postcondition is false", async () => {
    const { fake, db } = setup();
    await seed(fake, db);
    await assert.rejects(runBatch(db, [
        db.insert(verifiedEmails).values(emailRow("e1", "a@example.com")),
        guard(db, 1, sql`EXISTS (SELECT 1 FROM ${verifiedEmails} WHERE ${verifiedEmails.deliveryEmail} = ${"missing@example.com"})`)
    ]));
    assert.equal(await count(fake, "verified_emails"), 0);
});

test("guard aborts when the preceding write changed no rows (expected 1, got 0)", async () => {
    const { fake, db } = setup();
    await seed(fake, db);
    await db.insert(verifiedEmails).values(emailRow("e1", "a@example.com"));
    // Duplicate id -> INSERT OR IGNORE style conditional insert misses.
    await assert.rejects(runBatch(db, [
        db.insert(verifiedEmails).values(emailRow("e1", "b@example.com")).onConflictDoNothing(),
        guard(db, 1)
    ]));
    assert.equal(await count(fake, "verified_emails"), 1);
});

test("guard(expected = 0) passes for a conditional write that matched nothing", async () => {
    const { fake, db } = setup();
    await seed(fake, db);
    const results = await runBatch(db, [
        db.update(verifiedEmails).set({ isPrimary: true }).where(eq(verifiedEmails.emailKey, "nope")),
        guard(db, 0)
    ]);
    assert.equal(changesOf(results[0]), 0);
    assert.equal(await count(fake, "verified_emails"), 0);
});

test("every guard in a batch must hold: a later passing guard cannot mask an earlier failure", async () => {
    const { fake, db } = setup();
    await seed(fake, db);
    await assert.rejects(runBatch(db, [
        db.insert(verifiedEmails).values(emailRow("e1", "a@example.com")).onConflictDoNothing(),
        db.insert(verifiedEmails).values(emailRow("e1", "a@example.com")).onConflictDoNothing(),
        guard(db, 1),
        guard(db, 1, sql`EXISTS (SELECT 1 FROM ${verifiedEmails})`)
    ]));
    assert.equal(await count(fake, "verified_emails"), 0);
});

test("a later guard's postconditions can see earlier writes of the same batch, and survive re-running", async () => {
    const { fake, db } = setup();
    await seed(fake, db);
    for (let round = 0; round < 2; round++) {
        const id = `e${round}`;
        const results = await runBatch(db, [
            db.insert(verifiedEmails).values(emailRow(id, `${id}@example.com`)),
            guard(db, 1, sql`EXISTS (SELECT 1 FROM ${verifiedEmails} WHERE ${verifiedEmails.emailKey} = ${id})`),
            db.insert(verifiedEmails).values(emailRow(`${id}x`, `${id}x@example.com`)),
            guard(db, 1, sql`NOT EXISTS (SELECT 1 FROM ${verifiedEmails} WHERE ${verifiedEmails.emailKey} = ${`${id}@other`})`)
        ]);
        assert.deepEqual(results.map(changesOf), [1, 1, 1, 1]);
    }
    assert.equal(await count(fake, "verified_emails"), 4);
});

test("changesOf/changedOne distinguish matched and unmatched conditional writes", async () => {
    const { fake, db } = setup();
    await seed(fake, db);
    await db.insert(verifiedEmails).values(emailRow("e1", "a@example.com"));
    const hit = await db.update(verifiedEmails).set({ isPrimary: true })
        .where(and(eq(verifiedEmails.emailKey, "e1"), eq(verifiedEmails.deliveryEmail, "a@example.com"))).run();
    const miss = await db.update(verifiedEmails).set({ isPrimary: true }).where(eq(verifiedEmails.emailKey, "nope")).run();
    assert.equal(changedOne(hit), true);
    assert.equal(changedOne(miss), false);
    assert.equal(changesOf(null), 0);
    assert.equal(changesOf({ meta: {} }), 0);
});

test("delete + guard(EXISTS ...) is a one-time claim: the second attempt fails", async () => {
    const { fake, db } = setup();
    await seed(fake, db);
    const ticket = db.delete(verifiedEmails).where(eq(verifiedEmails.emailKey, "t1"));
    await db.insert(verifiedEmails).values(emailRow("t1", "t@example.com"));
    await runBatch(db, [ticket, guard(db, 1, sql`NOT EXISTS (SELECT 1 FROM ${verifiedEmails} WHERE ${verifiedEmails.emailKey} = ${"t1"})`)]);
    await assert.rejects(runBatch(db, [
        db.delete(verifiedEmails).where(eq(verifiedEmails.emailKey, "t1")),
        guard(db, 1, sql`NOT EXISTS (SELECT 1 FROM ${verifiedEmails} WHERE ${verifiedEmails.emailKey} = ${"t1"})`)
    ]));
});

test("typed rows round-trip through drizzle reads", async () => {
    const { fake, db } = setup();
    await seed(fake, db);
    await db.insert(verifiedEmails).values(emailRow("e1", "a@example.com"));
    const row = await db.select().from(verifiedEmails).where(eq(verifiedEmails.deliveryEmail, "a@example.com")).get();
    assert.ok(row);
    assert.ok(row.verifiedAt instanceof Date);
    assert.equal(row.verifiedAt.toISOString(), "2026-12-24T00:00:00.000Z");
    const users = await db.select().from(loginUsers).all();
    assert.equal(users.length, 1);
    assert.equal(users[0].sessionEpoch, 1);
    assert.equal(users[0].status, "active");
});
