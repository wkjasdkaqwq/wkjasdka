import test from "node:test";
import assert from "node:assert/strict";
import { planCommunityHandleKeyRepair } from "../src/identity/community-handle-repair.ts";

test("Community handle repair uses runtime canonicalization rather than SQLite lower()", () => {
    const plan = planCommunityHandleKeyRepair([
        { account_id: "a", community_username: "Ａlice", community_username_key: "ａlice" },
        { account_id: "b", community_username: "Σigma", community_username_key: "Σigma" }
    ]);
    assert.deepEqual(plan.map(row => [row.accountId, row.key]), [["a", "alice"], ["b", "σigma"]]);
});

test("Community handle repair fails closed before emitting a plan on Unicode key collisions", () => {
    assert.throws(() => planCommunityHandleKeyRepair([
        { account_id: "a", community_username: "Σ", community_username_key: "Σ" },
        { account_id: "b", community_username: "ς", community_username_key: "ς" }
    ]), /Canonical handle collision/);
});

test("Community handle repair rejects invalid pre-existing names without partial output", () => {
    assert.throws(() => planCommunityHandleKeyRepair([
        { account_id: "a", community_username: "good", community_username_key: "good" },
        { account_id: "b", community_username: "bad handle", community_username_key: "bad handle" }
    ]), /Invalid community handle/);
});
