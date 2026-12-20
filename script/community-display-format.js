(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.CommunityDisplayFormat = api;
})(typeof window !== 'undefined' ? window : null, function () {
    'use strict';

    const DEFAULT_DISPLAY_FORMAT = Object.freeze({
        dateOrder: 'YMD',
        monthDisplay: 'numeric',
        dateSeparator: 'period',
        timeFormat: '12-hour',
        midnightHour: 'zero',
        amPmMarker: 'shown'
    });
    const ALLOWED = Object.freeze({
        dateOrder: new Set(['DMY', 'MDY', 'YMD']),
        monthDisplay: new Set(['numeric', '2-digit', 'short', 'long']),
        dateSeparator: new Set(['bullet', 'hyphen', 'period', 'slash']),
        timeFormat: new Set(['12-hour', '24-hour']),
        midnightHour: new Set(['zero', 'zero-padded']),
        amPmMarker: new Set(['shown', 'invisible', 'only-am', 'only-pm'])
    });
    const SEPARATORS = Object.freeze({ bullet: '•', hyphen: '-', period: '.', slash: '/' });

    function normalize(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
        const normalized = {};
        for (const [field, allowed] of Object.entries(ALLOWED)) {
            if (!allowed.has(value[field])) return null;
            normalized[field] = value[field];
        }
        return normalized;
    }

    function formatDate(date, locale, settings, timeZone) {
        const format = normalize(settings);
        if (!format || !(date instanceof Date) || !Number.isFinite(date.getTime())) return '';
        const monthOption = format.monthDisplay === 'numeric' || format.monthDisplay === '2-digit'
            ? format.monthDisplay
            : format.monthDisplay;
        const parts = new Intl.DateTimeFormat(locale || 'en-GB', {
            year: 'numeric', month: monthOption, day: 'numeric', ...(timeZone ? { timeZone } : {})
        }).formatToParts(date);
        const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
        const ordered = format.dateOrder === 'DMY' ? [values.day, values.month, values.year]
            : format.dateOrder === 'MDY' ? [values.month, values.day, values.year]
                : [values.year, values.month, values.day];
        return ordered.join(SEPARATORS[format.dateSeparator]);
    }

    function formatTime(date, locale, settings) {
        const format = normalize(settings);
        if (!format || !(date instanceof Date) || !Number.isFinite(date.getTime())) return '';
        const isTwelveHour = format.timeFormat === '12-hour';
        const parts = new Intl.DateTimeFormat(locale || 'en-GB', {
            hour: isTwelveHour ? 'numeric' : '2-digit',
            minute: '2-digit',
            hourCycle: isTwelveHour ? 'h12' : 'h23'
        }).formatToParts(date);
        const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
        let hour = values.hour || '';
        const minute = values.minute || '';
        const dayPeriod = values.dayPeriod || '';
        const hour24Parts = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23' }).formatToParts(date);
        const hour24 = Number(hour24Parts.find(part => part.type === 'hour')?.value);
        const isMidnight = hour24 === 0;
        if (isMidnight) {
            hour = new Intl.NumberFormat(locale || 'en-GB', {
                minimumIntegerDigits: format.midnightHour === 'zero-padded' ? 2 : 1,
                useGrouping: false
            }).format(0);
        }
        const showDayPeriod = isTwelveHour && (format.amPmMarker === 'shown'
            || (format.amPmMarker === 'only-am' && hour24 < 12)
            || (format.amPmMarker === 'only-pm' && hour24 >= 12));
        const timeText = `${hour}:${minute}`;
        if (!showDayPeriod) return timeText;
        const language = String(locale || 'en-GB').toLowerCase().split('-')[0];
        if (language === 'zh') return `${hour24 < 12 ? '上午' : '下午'}${timeText}`;
        return dayPeriod ? `${timeText} ${dayPeriod}` : timeText;
    }

    function formatDateTime(value, locale, settings) {
        const date = value instanceof Date ? value : new Date(value);
        const format = normalize(settings);
        if (!format || !Number.isFinite(date.getTime())) return '';
        const dateText = formatDate(date, locale, format);
        const timeText = formatTime(date, locale, format);
        return dateText && timeText ? `${dateText} ${timeText}` : dateText || timeText;
    }

    return Object.freeze({
        DEFAULT_DISPLAY_FORMAT,
        formatDate,
        formatDateTime,
        formatTime,
        normalize
    });
});
