// Minimal D1-shaped binding over node:sqlite for unit tests outside workerd.
// Implements the subset drizzle-orm/d1 uses: prepare().bind().all()/run()/raw()
// and batch() (one transaction). Real integration tests run against workerd and
// remote D1.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readFileSync } from "node:fs";

type Row = Record<string, unknown>;

export interface FakeD1Result {
    success: boolean;
    meta: { changes: number; duration: number; rows_read: number; rows_written: number };
    results: Row[];
    error?: string;
}

function toSqliteValue(value: unknown): SQLInputValue {
    if (value === undefined || value === null) return null;
    if (typeof value === "boolean") return value ? 1 : 0;
    // Real D1 only accepts primitives, ArrayBuffer and ArrayBufferView here;
    // a Date reaching bind() means a query bypassed the schema column type.
    if (value instanceof Date) throw new TypeError("Type 'object' not supported for value '" + value.toString() + "'");
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (value instanceof Uint8Array) return value;
    if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") return value;
    throw new TypeError(`fake-d1: unsupported bound value ${Object.prototype.toString.call(value)}`);
}

function isRead(sql: string): boolean {
    return /^\s*(SELECT|PRAGMA|EXPLAIN|WITH)\b/i.test(sql) && !/\bRETURNING\b/i.test(sql);
}

export function createFakeD1({ memory = true, file = null }: { memory?: boolean; file?: string | null } = {}) {
    const db = new DatabaseSync(file || ":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    // Test hook: runs (synchronously) right before a statement executes, e.g.
    // to interleave a competing write between a read and its conditional write.
    const hooks: { beforeExecute?: ((sql: string, params: unknown[]) => void) | null } = { beforeExecute: null };

    function statement(sql: string) {
        const execute = (mode: "all" | "raw"): FakeD1Result & { rawRows?: unknown[][] } => {
            let bound: SQLInputValue[];
            try { bound = params.map(toSqliteValue); } catch (error) { throw new Error(`${(error as Error).message} [sql: ${sql}]`); }
            hooks.beforeExecute?.(sql, bound);
            const stmt = db.prepare(sql);
            try {
                if (mode === "raw") {
                    const rawRows = stmt.all(...bound).map(row => Object.values(row));
                    return { success: true, meta: { changes: 0, duration: 0, rows_read: rawRows.length, rows_written: 0 }, results: [], rawRows };
                }
                const results = stmt.all(...bound) as Row[];
                const changes = isRead(sql) ? 0 : Number(db.prepare("SELECT changes() AS c").get()?.c ?? 0);
                return { success: true, meta: { changes, duration: 0, rows_read: results.length, rows_written: changes }, results };
            } catch (error) {
                return { success: false, error: String((error as Error).message || error), meta: { changes: 0, duration: 0, rows_read: 0, rows_written: 0 }, results: [] };
            }
        };
        let params: unknown[] = [];
        return {
            bind(...values: unknown[]) {
                params = values;
                return {
                    async all() { return execute("all"); },
                    async raw() {
                        const r = execute("raw");
                        if (!r.success) throw new Error(r.error);
                        return r.rawRows!;
                    },
                    async first(col?: string) {
                        const r = execute("all");
                        if (!r.success) return null;
                        const row = r.results[0];
                        return row ? (col ? row[col] : row) : null;
                    },
                    async run() {
                        const r = execute("all");
                        if (!r.success) throw new Error(r.error);
                        return { success: true, meta: r.meta };
                    },
                    _sql: sql,
                    _params: params
                };
            },
            async all() { return execute("all"); },
            async raw() { return execute("raw").rawRows!; },
            async run() {
                const r = execute("all");
                if (!r.success) throw new Error(r.error);
                return { success: true, meta: r.meta };
            }
        };
    }

    const binding = {
        prepare: statement,
        async batch(statements: Array<{ all(): Promise<FakeD1Result> }>) {
            db.exec("BEGIN");
            const out: FakeD1Result[] = [];
            try {
                for (const s of statements) {
                    const r = await s.all();
                    if (!r.success) throw new Error(r.error);
                    out.push(r);
                }
                db.exec("COMMIT");
                return out;
            } catch (error) {
                db.exec("ROLLBACK");
                throw error;
            }
        },
        async exec(sql: string) {
            const changes = (db.exec(sql) as unknown as { changes: number }).changes;
            return { count: changes, duration: 0 };
        },
        _raw: db,
        hooks,
        applyMigration(relPath: string) {
            db.exec(readFileSync(new URL(relPath, import.meta.url), "utf8"));
        }
    };
    return binding;
}

export type FakeD1 = ReturnType<typeof createFakeD1>;
export const asD1 = (fake: FakeD1): D1Database => fake as unknown as D1Database;
