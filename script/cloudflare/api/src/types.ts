// Shared types for the Worker: environment bindings, injectable dependencies
// and the authenticated session attached to Express requests.
import type { Request, RequestHandler } from "express";
import type { BatchItem, Db } from "./db/db.ts";
import type { EnsureSchema } from "./db/schema-gate.ts";

/** Worker bindings / secrets. Everything except DB is optional in tests. */
export interface AppEnv {
    DB?: D1Database;
    /** Private R2 bucket for account avatars (migration item 6). */
    AVATARS?: R2Bucket;
    /** Absolute origin used in signed avatar read URLs. */
    PUBLIC_BASE_URL?: string;
    EMAIL_OTP_HMAC_SECRET?: string;
    RESEND_API_KEY?: string;
    RESEND_FULL_API_KEY?: string;
    RESEND_FROM_EMAIL?: string;
    /** Overrides the Resend base URL (local/workerd tests only). */
    RESEND_BASE_URL?: string;
    TEXTBELT_API_KEY?: string;
    /** Overrides the Textbelt base URL (local/workerd tests only). */
    TEXTBELT_BASE_URL?: string;
    /** Local/workerd debugging: log the cause of avatar image rejections. */
    AVATAR_DEBUG?: string;
    /** item 7: Web Push VAPID credentials (Render: COMMUNITY_VAPID_*). */
    COMMUNITY_VAPID_PUBLIC_KEY?: string;
    COMMUNITY_VAPID_PRIVATE_KEY?: string;
    COMMUNITY_VAPID_SUBJECT?: string;
    /** item 7: e2e only — extra "host[:port]" push endpoints (never in production). */
    COMMUNITY_PUSH_TEST_HOSTS?: string;
}

export type HmacFn = (value: string) => string;

export interface EmailMessage {
    to: string;
    subject: string;
    text: string;
    html: string;
}
export type SendEmailResult =
    | { ok: true; id: string | null }
    | { ok: false; status: number; message: string };
export type SendEmail = (message: EmailMessage) => Promise<SendEmailResult>;

export type Logger = Pick<Console, "error" | "warn" | "log" | "info">;

/** Row selected by requireSession; snake_case matches the former node-postgres rows. */
export interface LoginSession {
    username: string;
    account_id: string;
    username_key: string;
    session_id: string;
    expires_at: Date;
    token_hash: string;
    security_verified_at: Date | null;
}

declare global {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Express {
        interface Request {
            loginSession?: LoginSession;
        }
    }
}

export interface NewSessionInsert {
    token: string;
    expiresAtIso: string;
    statement: BatchItem;
}

export interface SessionAuth {
    requireSession: RequestHandler;
    requireRecentSecurityVerification: RequestHandler;
    hasRecentSecurityVerification(session: LoginSession | undefined | null, at?: number): boolean;
    /** INSERT of a new session; add `.statement` to the caller's atomic batch. */
    newSessionInsert(account: { account_id: string; security_revision: number | string; session_epoch: number | string }, req: Request, at: number): NewSessionInsert;
}

/** Everything route registrars receive. */
export interface AppDeps {
    db: Db;
    ensureSchema: EnsureSchema;
    hmac: HmacFn;
    sendEmail: SendEmail;
    env: AppEnv;
    now: () => number;
    logger: Logger;
    fetchImpl: typeof fetch;
    sessionAuth: SessionAuth;
}
