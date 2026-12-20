(function (window, document) {
    'use strict';

    // This endpoint reads only Community's own previously authorized snapshot.
    // It never copies or asks SpecialGo for live account information.
    const preferencesUrl = '/community-api/posts/profile-preferences';
    const intervalMs = 15000;
    // Server avatar URLs expire after 15 minutes; renew before they expire.
    const profileRenewalMs = 10 * 60 * 1000;
    const supportedLocales = new Set(['en', 'zh-CN', 'ru', 'de', 'fr', 'zh-HK', 'zh-TW', 'zh-MO']);
    const supportedThemes = new Set(['dark', 'light', 'system']);
    let started = false;
    let pending = false;
    let rerun = false;
    let lastProfileVersion = null;
    let lastProfileFetchAt = 0;
    let lastTheme;

    async function getJson(url) {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? window.setTimeout(() => controller.abort(), 8000) : null;
        try {
            const response = await fetch(url, {
                credentials: 'same-origin',
                cache: 'no-store',
                headers: { Accept: 'application/json' },
                ...(controller ? { signal: controller.signal } : {})
            });
            if (!response.ok) throw new Error('Community snapshot request failed');
            const data = await response.json();
            if (!data || data.success !== true) throw new Error('Invalid Community snapshot');
            return data;
        } finally {
            if (timer !== null) window.clearTimeout(timer);
        }
    }

    function dispatch(name, detail) {
        window.dispatchEvent(new window.CustomEvent(name, { detail }));
    }

    async function applyPreferences(snapshot) {
        const theme = supportedThemes.has(snapshot.appearancePreference) ? snapshot.appearancePreference : 'system';
        if (theme !== lastTheme) {
            lastTheme = theme;
            dispatch('wkjasdka:theme-preference-change', { preference: theme });
        }

        const format = window.CommunityDisplayFormat?.normalize(snapshot.displayFormat) || null;
        if (JSON.stringify(format) !== JSON.stringify(window.communityDisplayFormatSnapshot || null)) {
            window.communityDisplayFormatSnapshot = format;
            dispatch('community:display-format-change', { displayFormat: format });
        }

        const locale = supportedLocales.has(snapshot.preferredLocale) ? snapshot.preferredLocale : 'en';
        if (window.SiteI18n && window.SiteI18n.locale !== locale) {
            // Do not modify the shared site locale or push a preference to SpecialGo.
            try {
                await window.SiteI18n.setLocale(locale, { persist: false, strictLocale: true });
            } catch (_) {
                // The language will be retried without blocking profile refresh.
            }
        }
    }

    async function refresh() {
        if (!started || document.hidden) return;
        if (pending) {
            rerun = true;
            return;
        }
        pending = true;
        try {
            const snapshot = await getJson(preferencesUrl);
            await applyPreferences(snapshot);
            if (typeof snapshot.profileVersion === 'string' && snapshot.profileVersion
                && typeof snapshot.profileHandle === 'string' && snapshot.profileHandle
                && (snapshot.profileVersion !== lastProfileVersion || Date.now() - lastProfileFetchAt >= profileRenewalMs)) {
                const profile = await getJson(`/community-api/posts/profile/${encodeURIComponent(snapshot.profileHandle)}`);
                // A temporary avatar signing error must not look like a cleared avatar.
                if (profile.isOwnProfile !== true || (profile.avatarPresent === true && !profile.avatarUrl)) {
                    throw new Error('Community profile is not ready');
                }
                dispatch('community:profile-snapshot-change', profile);
                lastProfileVersion = snapshot.profileVersion;
                lastProfileFetchAt = Date.now();
            }
        } catch (_) {
            // Preserve the existing UI. The next focus, visibility change, or
            // interval retries both transient network and signing failures.
        } finally {
            pending = false;
            if (rerun) {
                rerun = false;
                if (!document.hidden) refresh();
            }
        }
    }

    function start() {
        if (started) return;
        started = true;
        refresh();
        window.setInterval(refresh, intervalMs);
    }

    window.addEventListener('site:languagechange', start);
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', refresh);
})(window, document);
