// Single-row schema contract check (schema_meta). D1 migrations are applied by
// Wrangler, not by the Worker; the Worker only verifies that the database it is
// bound to has the expected schema and identity algorithm version, and refuses
// to serve (503) when it does not. The result is cached per isolate.
import { eq } from "drizzle-orm";
import { IDENTITY_KEY_VERSION } from "../identity/identity-keys.ts";
import type { Db } from "./db.ts";
import { schemaMeta } from "./schema.ts";

export const SCHEMA_VERSION = 4;

export class SchemaContractError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SchemaContractError";
    }
}

export interface SchemaGateOptions {
    schemaVersion?: number;
    identityVersion?: string;
}

export type EnsureSchema = () => Promise<void>;

export function createSchemaGate(db: Db, options: SchemaGateOptions = {}): EnsureSchema {
    const schemaVersion = options.schemaVersion ?? SCHEMA_VERSION;
    const identityVersion = options.identityVersion ?? IDENTITY_KEY_VERSION;
    let verified = false;
    let pending: Promise<void> | null = null;
    async function check(): Promise<void> {
        const row = await db
            .select({ schemaVersion: schemaMeta.schemaVersion, identityKeyVersion: schemaMeta.identityKeyVersion })
            .from(schemaMeta)
            .where(eq(schemaMeta.id, 1))
            .get();
        if (!row) throw new SchemaContractError("schema_meta row is missing");
        if (Number(row.schemaVersion) !== schemaVersion) {
            throw new SchemaContractError(`schema_version ${row.schemaVersion} != expected ${schemaVersion}`);
        }
        if (row.identityKeyVersion !== identityVersion) {
            throw new SchemaContractError(`identity_key_version ${row.identityKeyVersion} != expected ${identityVersion}`);
        }
        verified = true;
    }
    return async function ensureSchema(): Promise<void> {
        if (verified) return;
        if (!pending) {
            // Not cached on failure: the next request retries (e.g. migration
            // applied after a cold start).
            pending = check().finally(() => { pending = null; });
        }
        await pending;
    };
}
