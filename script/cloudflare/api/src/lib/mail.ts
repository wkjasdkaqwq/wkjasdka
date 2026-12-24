// Resend sender without the SDK: the Worker calls the same HTTPS endpoint the
// `resend` package uses (https://api.resend.com/emails), which works unchanged
// on Workers. Returns { ok: true, id } or { ok: false, status, message }.
import type { AppEnv, EmailMessage, SendEmail, SendEmailResult } from "../types.ts";

interface ResendResponse {
    id?: string | null;
    message?: string;
    error?: { message?: string } | null;
}

function isErrorPropertyRecord(error: unknown): error is { name?: unknown; message?: unknown } {
    return (typeof error === "object" && error !== null) || typeof error === "function";
}

function errorProperty(error: unknown, key: "name" | "message"): unknown {
    if (isErrorPropertyRecord(error)) {
        return key in error ? error[key] : undefined;
    }
    return undefined;
}

export function createResendSender(env: AppEnv, fetchImpl: typeof fetch = globalThis.fetch): SendEmail {
    const apiKey = (env?.RESEND_API_KEY || "").trim();
    const from = (env?.RESEND_FROM_EMAIL || "").trim();
    // RESEND_BASE_URL exists only so local/workerd tests can point at a mock;
    // production leaves it unset.
    const base = ((env?.RESEND_BASE_URL || "").trim() || "https://api.resend.com").replace(/\/+$/, "");
    return async function sendEmail({ to, subject, text, html }: EmailMessage): Promise<SendEmailResult> {
        if (!apiKey || !from) return { ok: false, status: 0, message: "Email is not configured" };
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10_000);
        try {
            const response = await fetchImpl(`${base}/emails`, {
                method: "POST",
                headers: {
                    "Authorization": `Bearer ${apiKey}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ from, to: [to], subject, text, html }),
                signal: controller.signal
            });
            let body: ResendResponse | null = null;
            try { body = await response.json<ResendResponse>(); } catch { /* non-JSON error page */ }
            if (!response.ok || !body || body.error) {
                return { ok: false, status: response.status, message: body?.error?.message || body?.message || `HTTP ${response.status}` };
            }
            return { ok: true, id: body.id || null };
        } catch (error) {
            return { ok: false, status: 0, message: errorProperty(error, "name") === "AbortError" ? "timeout" : String(errorProperty(error, "message") || error) };
        } finally {
            clearTimeout(timeout);
        }
    };
}

export function registrationCodeEmail(code: string): Omit<EmailMessage, "to"> {
    return {
        subject: "Your SpecialGo verification code",
        text: `Your SpecialGo verification code is ${code}. It expires in 10 minutes. If you did not request this code, you can ignore this email.`,
        html: `<p>Your SpecialGo verification code is:</p><p style="font-size:24px;font-weight:700;letter-spacing:4px">${code}</p><p>This code expires in 10 minutes. If you did not request it, you can ignore this email.</p>`
    };
}

// Render server.js 5562: login MFA code (5 minutes).
export function loginMfaCodeEmail(code: string): Omit<EmailMessage, "to"> {
    return {
        subject: "Your SpecialGo sign-in verification code",
        text: `Your SpecialGo sign-in code is ${code}. It expires in 5 minutes. Do not share it.`,
        html: `<p>Your SpecialGo sign-in code is:</p><p style="font-size:24px;font-weight:700;letter-spacing:4px">${code}</p><p>This code expires in 5 minutes. Do not share it.</p>`
    };
}

// Render server.js 3533 / 5563 (recovery action and two-step codes).
export function securityCodeEmail(code: string, subject: string, intro: string): Omit<EmailMessage, "to"> {
    return {
        subject,
        text: `Your SpecialGo ${intro} is ${code}. It expires in 5 minutes. Do not share it.`,
        html: `<p>Your SpecialGo ${intro} is:</p><p style="font-size:24px;font-weight:700;letter-spacing:4px">${code}</p><p>This code expires in 5 minutes. Do not share it.</p>`
    };
}
