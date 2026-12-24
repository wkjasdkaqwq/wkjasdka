// Ported from script/community-display-format.js (normalize / DEFAULT only; the
// formatting helpers stay client-side).
export const DEFAULT_DISPLAY_FORMAT: Readonly<Record<DisplayFormatField, string>> = Object.freeze({
    dateOrder: "YMD",
    monthDisplay: "numeric",
    dateSeparator: "period",
    timeFormat: "12-hour",
    midnightHour: "zero",
    amPmMarker: "shown"
});

type DisplayFormatField = "dateOrder" | "monthDisplay" | "dateSeparator" | "timeFormat" | "midnightHour" | "amPmMarker";

const ALLOWED: Readonly<Record<DisplayFormatField, ReadonlySet<string>>> = Object.freeze({
    dateOrder: new Set(["DMY", "MDY", "YMD"]),
    monthDisplay: new Set(["numeric", "2-digit", "short", "long"]),
    dateSeparator: new Set(["bullet", "hyphen", "period", "slash"]),
    timeFormat: new Set(["12-hour", "24-hour"]),
    midnightHour: new Set(["zero", "zero-padded"]),
    amPmMarker: new Set(["shown", "invisible", "only-am", "only-pm"])
});

/** Render normalizeDisplayFormat: null for anything that is not a complete, valid object. */
export function normalizeDisplayFormat(value: unknown): Record<DisplayFormatField, string> | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const source = value as Record<string, unknown>;
    const normalized = {} as Record<DisplayFormatField, string>;
    for (const field of Object.keys(ALLOWED) as DisplayFormatField[]) {
        const candidate = source[field];
        if (typeof candidate !== "string" || !ALLOWED[field].has(candidate)) return null;
        normalized[field] = candidate;
    }
    return normalized;
}
