import { identityName } from "./identity-keys.ts";

export interface CommunityHandleRow {
    account_id: string;
    community_username: string;
    community_username_key: string | null;
}

export interface HandleKeyRepair {
    accountId: string;
    display: string;
    key: string;
    previousKey: string | null;
}

/** Compute an all-or-nothing repair plan using the exact runtime identity policy. */
export function planCommunityHandleKeyRepair(rows: CommunityHandleRow[]): HandleKeyRepair[] {
    const byKey = new Map<string, string>();
    const plan: HandleKeyRepair[] = [];
    for (const row of rows) {
        const identity = identityName(row.community_username);
        if (!identity) throw new Error(`Invalid community handle for account ${row.account_id}; no changes planned.`);
        const owner = byKey.get(identity.key);
        if (owner && owner !== row.account_id) {
            throw new Error(`Canonical handle collision between accounts ${owner} and ${row.account_id}; no changes planned.`);
        }
        byKey.set(identity.key, row.account_id);
        if (row.community_username_key !== identity.key) {
            plan.push({ accountId: row.account_id, display: identity.display, key: identity.key, previousKey: row.community_username_key });
        }
    }
    return plan;
}
