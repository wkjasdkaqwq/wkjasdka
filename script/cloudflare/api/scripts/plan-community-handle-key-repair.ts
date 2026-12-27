// Usage: node --import tsx scripts/plan-community-handle-key-repair.ts < rows.json
// Input: JSON array from SELECT account_id, community_username, community_username_key.
// Emits SQL only after every row validates and canonical collisions are ruled out.
import { readFileSync } from "node:fs";
import { planCommunityHandleKeyRepair, type CommunityHandleRow } from "../src/identity/community-handle-repair.ts";

const rows = JSON.parse(readFileSync(0, "utf8")) as CommunityHandleRow[];
const plan = planCommunityHandleKeyRepair(rows);
console.error(`Preflight passed: ${rows.length} rows checked; ${plan.length} keys require repair.`);
for (const row of plan) {
    const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
    process.stdout.write(`UPDATE community_profiles SET community_username_key = ${quote(row.key)} WHERE account_id = ${quote(row.accountId)} AND community_username_key IS ${row.previousKey === null ? "NULL" : quote(row.previousKey)};\n`);
}
