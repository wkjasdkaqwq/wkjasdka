// Copied from script/cloudflare/api-migration-test (rehearsal prototype). Unicode data are pinned to 15.1.0.
// The host's NFKC implementation must be validated against the 15.1 corpus;
// see identity-design.md. This is not Unicode NFKC_Casefold.
import { assignedRanges, letterNumberRanges, fullFold } from './identity-unicode-data.ts';

export const IDENTITY_KEY_VERSION = 'u15.1-nfkc-fullfold-nfkc-v1';

function inRanges(codepoint: number, ranges: number[]): boolean {
    let low = 0, high = ranges.length / 2 - 1;
    while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        if (codepoint < ranges[mid * 2]) high = mid - 1;
        else if (codepoint > ranges[mid * 2 + 1]) low = mid + 1;
        else return true;
    }
    return false;
}

// Fixed ECMAScript trim character set; do not rely on changing locale or regex
// Unicode-property versions. Note the intentional exclusion of U+0085.
const trimPattern = /^[\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+|[\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+$/g;

function assigned(text: string): boolean {
    for (const symbol of text) {
        const cp = symbol.codePointAt(0)!;
        if (cp >= 0xd800 && cp <= 0xdfff || !inRanges(cp, assignedRanges)) return false;
    }
    return true;
}

/** Return {display, key, version} or null. Same policy for username and handle. */
export function identityName(value: unknown): { display: string; key: string; version: string } | null {
    // Bound raw UTF-16 input before normalization, to cap pathological input.
    if (typeof value !== 'string' || value.length > 2048) return null;
    const raw = value.replace(trimPattern, '');
    if (!raw || !assigned(raw)) return null;
    const display = raw.normalize('NFKC');
    if (!assigned(display)) return null;
    const symbols = Array.from(display);
    if (symbols.length < 1 || symbols.length > 128) return null;
    if (!inRanges(symbols[0].codePointAt(0)!, letterNumberRanges)) return null;
    for (const symbol of symbols.slice(1)) {
        if (!inRanges(symbol.codePointAt(0)!, letterNumberRanges) && symbol !== '.' && symbol !== '_' && symbol !== '-') return null;
    }
    let folded = '';
    for (const symbol of display) folded += fullFold.get(symbol.codePointAt(0)!) ?? symbol;
    const key = folded.normalize('NFKC');
    if (!key || !assigned(key)) return null;
    return { display, key, version: IDENTITY_KEY_VERSION };
}
