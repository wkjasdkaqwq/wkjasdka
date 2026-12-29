(function (window, document) {
  'use strict';

  const MAIN_SITE_ORIGIN = 'https://liuyanlin.wkjasdka.net';
  const API_ROOT = `${MAIN_SITE_ORIGIN}/api/wkjasdka-language-sync`;
  const API_CREDENTIALS = 'include';
  const SIGNED_OUT_RETURN_PARAM = 'wkjasdka_language_sync';
  const RETURN_TARGET_PARAM = 'wkjasdka_language_return';
  const RETURN_TARGET_PATHS = new Set(['/', '/community', '/community.html', '/about.html']);
  const RETURN_TARGET_TABS = new Set(['feed', 'friend', 'group', 'notification', 'search']);
  const LANGUAGE_STORAGE_KEY = 'wkjasdka-language-v2';
  const PRIMARY_LOCALE_POLL_INTERVAL_MS = 15000;
  const ACCOUNT_LOCALES = new Set(['en', 'zh-CN', 'ru', 'de', 'fr', 'zh-HK', 'zh-TW', 'zh-MO']);
  const scriptElement = document.currentScript;
  const autoConnect = !(scriptElement && scriptElement.dataset && scriptElement.dataset.autoConnect === 'false');
  const manualOnly = Boolean(scriptElement && scriptElement.dataset && scriptElement.dataset.manualOnly === 'true');
  let connected = false;
  let signedIn = false;
  let primaryLocale = null;
  let appliedLocale = null;
  let appearancePreference = null;
  let appliedAppearancePreference = null;
  let localeMonitorStarted = false;
  let localeCheckPending = false;
  let reloadStarted = false;

  function clearSignedOutReturnMarker() {
    const currentUrl = new URL(window.location.href);
    if (currentUrl.searchParams.get(SIGNED_OUT_RETURN_PARAM) !== 'skipped') return false;

    currentUrl.searchParams.delete(SIGNED_OUT_RETURN_PARAM);
    const cleanUrl = `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`;
    window.history.replaceState(window.history.state, '', cleanUrl);
    return true;
  }

  function normalizeSitePath(pathname) {
    return pathname === '' || pathname === '/index.html' ? '/' : pathname;
  }

  // Mirrors normalizeLanguageSyncReturn on the server: same-site page paths only.
  function safeReturnTarget(value) {
    if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.length > 64
      || /[\u0000-\u0020\\]/.test(value)) return null;
    let url;
    try {
      url = new URL(value, MAIN_SITE_ORIGIN);
    } catch (_) {
      return null;
    }
    if (url.origin !== MAIN_SITE_ORIGIN || url.hash || !RETURN_TARGET_PATHS.has(url.pathname)) return null;
    for (const key of url.searchParams.keys()) {
      if (key !== 'tab') return null;
    }
    const tab = url.searchParams.get('tab');
    if (tab !== null && !RETURN_TARGET_TABS.has(tab)) return null;
    return `${url.pathname}${url.search}`;
  }

  function currentSitePath() {
    return `${normalizeSitePath(window.location.pathname)}${window.location.search}`;
  }

  // Reads (and removes) ?return target from the authorization fragment or the
  // signed-out redirect. Authorization code/state stay in the hash for exchange.
  function takeReturnTarget() {
    const currentHash = window.location.hash;
    if (!currentHash) return null;
    const params = new URLSearchParams(currentHash.slice(1));
    const target = safeReturnTarget(params.get(RETURN_TARGET_PARAM));
    if (!target) return null;
    if (!params.has('wkjasdka_language_code') && !params.has(SIGNED_OUT_RETURN_PARAM)) return null;
    params.delete(RETURN_TARGET_PARAM);
    params.delete(SIGNED_OUT_RETURN_PARAM);
    const remainingHash = params.toString();
    const cleanUrl = `${window.location.pathname}${window.location.search}${remainingHash ? `#${remainingHash}` : ''}`;
    window.history.replaceState(window.history.state, '', cleanUrl);
    return target;
  }

  function hasAuthorizationCode() {
    const currentHash = window.location.hash;
    return Boolean(currentHash) && new URLSearchParams(currentHash.slice(1)).has('wkjasdka_language_code');
  }

  function continueToReturnTarget(target) {
    if (!target || currentSitePath() === target) return false;
    window.location.replace(target);
    return true;
  }

  function clearAuthorizationFragment() {
    const currentHash = window.location.hash;
    if (!currentHash) return null;
    const params = new URLSearchParams(currentHash.slice(1));
    // A plain `state` field may belong to another page's callback (for example,
    // the sponsor badge flow); only consume fragments carrying our OAuth code.
    if (!params.has('wkjasdka_language_code')) return null;

    const code = params.get('wkjasdka_language_code') || '';
    const state = params.get('state') || '';
    params.delete('wkjasdka_language_code');
    params.delete('state');
    const remainingHash = params.toString();
    const cleanUrl = `${window.location.pathname}${window.location.search}${remainingHash ? `#${remainingHash}` : ''}`;
    window.history.replaceState(window.history.state, '', cleanUrl);
    return { code, state };
  }

  async function exchangeAuthorization() {
    const callback = clearAuthorizationFragment();
    if (!callback) return false;
    if (!/^[a-f0-9]{64}$/i.test(callback.code) || !/^[A-Za-z0-9_-]{43}$/.test(callback.state)) {
      return true;
    }

    try {
      await fetch(`${API_ROOT}/exchange`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(callback),
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
          ? AbortSignal.timeout(8000)
          : undefined
      });
    } catch (_) {}
    return true;
  }

  async function loadAccountLanguage() {
    const response = await fetch(`${API_ROOT}/preferences`, {
      credentials: API_CREDENTIALS,
      cache: 'no-store',
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
        ? AbortSignal.timeout(5000)
        : undefined
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.success !== true) {
      throw new Error(result.message || 'Unable to load account language.');
    }
    connected = result.connected === true;
    signedIn = result.signedIn === true;
    primaryLocale = connected && typeof result.primaryLocale === 'string' && ACCOUNT_LOCALES.has(result.primaryLocale)
      ? result.primaryLocale
      : null;
    appearancePreference = connected && ['dark', 'light', 'system'].includes(result.appearancePreference)
      ? result.appearancePreference
      : null;
    if (appearancePreference && appearancePreference !== appliedAppearancePreference) {
      appliedAppearancePreference = appearancePreference;
      window.dispatchEvent(new window.CustomEvent('wkjasdka:theme-preference-change', {
        detail: { preference: appearancePreference }
      }));
    }
  }

  function persistPrimaryLocale(locale) {
    try {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, locale);
      window.sessionStorage.setItem(`${LANGUAGE_STORAGE_KEY}-session`, locale);
    } catch (_) {}
  }

  // The language this page is showing: the applied UI language, else the stored
  // choice, else <html lang>.
  function currentLocale() {
    if (appliedLocale) return appliedLocale;
    try {
      const stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
      if (stored) return stored;
    } catch (_) {}
    const htmlLang = document.documentElement && document.documentElement.lang;
    return typeof htmlLang === 'string' ? htmlLang : '';
  }

  // Stores a liuyanlin-side language choice on the account (access cookie).
  async function saveAccountPrimaryLocale(locale) {
    if (!connected || !ACCOUNT_LOCALES.has(locale)) return false;
    try {
      const response = await fetch(`${API_ROOT}/primary`, {
        method: 'PUT',
        credentials: API_CREDENTIALS,
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locale }),
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
          ? AbortSignal.timeout(5000)
          : undefined
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok && result.success === true && typeof result.primaryLocale === 'string') {
        primaryLocale = result.primaryLocale;
        return true;
      }
    } catch (_) {}
    return false;
  }

  // First connect without an account language: keep the language this visitor
  // already picked on the site and record it as the account language.
  async function initializeAccountLocale() {
    if (manualOnly || !connected || primaryLocale) return;
    const locale = currentLocale();
    if (ACCOUNT_LOCALES.has(locale)) await saveAccountPrimaryLocale(locale);
  }

  async function checkForPrimaryLocaleChange() {
    if (!connected || localeCheckPending || reloadStarted) return;
    localeCheckPending = true;
    try {
      await loadAccountLanguage();
      if (!connected || !primaryLocale) return;
      const shown = currentLocale();
      if (!shown || primaryLocale === shown) return;
      persistPrimaryLocale(primaryLocale);
      reloadStarted = true;
      window.location.reload();
    } catch (_) {
      // Keep the current page usable; the next visibility or interval check retries.
    } finally {
      localeCheckPending = false;
    }
  }

  function startPrimaryLocaleMonitor() {
    if (manualOnly || localeMonitorStarted || !connected || typeof window.setInterval !== 'function') return;
    localeMonitorStarted = true;
    const checkWhenVisible = () => document.hidden
      ? Promise.resolve()
      : checkForPrimaryLocaleChange();
    window.setInterval(checkWhenVisible, PRIMARY_LOCALE_POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', checkWhenVisible);
    window.addEventListener('focus', checkWhenVisible);
  }

  window.addEventListener('site:languagechange', event => {
    const locale = event.detail && event.detail.locale;
    if (typeof locale !== 'string' || !locale) return;
    appliedLocale = locale;
    // A language the user picks while connected becomes the account language,
    // so the other sites (Community, the account centre) follow it.
    const userInitiated = Boolean(event.detail && event.detail.userInitiated);
    if (userInitiated && connected && locale !== primaryLocale) void saveAccountPrimaryLocale(locale);
    startPrimaryLocaleMonitor();
  });

  const ready = (async () => {
    const returnTarget = takeReturnTarget();
    if (returnTarget && !hasAuthorizationCode()) {
      // Signed out on the way back: continue where the visitor was headed.
      window.location.replace(returnTarget);
      connected = false;
      signedIn = false;
      primaryLocale = null;
      appearancePreference = null;
      return { connected, signedIn, primaryLocale, appearancePreference };
    }
    const signedOutReturn = clearSignedOutReturnMarker();
    const callbackReceived = await exchangeAuthorization();
    if (callbackReceived && continueToReturnTarget(returnTarget)) {
      return { connected, signedIn, primaryLocale, appearancePreference };
    }
    if (manualOnly && !callbackReceived) {
      connected = false;
      signedIn = false;
      primaryLocale = null;
      appearancePreference = null;
      return { connected, signedIn, primaryLocale, appearancePreference };
    }
    let preferencesLoaded = false;
    try {
      await loadAccountLanguage();
      preferencesLoaded = true;
    } catch (_) {
      connected = false;
      signedIn = false;
      primaryLocale = null;
    }

    // Only the main origin hosts the language-sync endpoint and OAuth callback.
    // Other subdomains may read an existing connection but must not navigate to
    // a non-existent same-origin endpoint, including on future subdomains.
    if (window.location.origin === MAIN_SITE_ORIGIN && preferencesLoaded && autoConnect && !connected && signedIn && !callbackReceived && !signedOutReturn) {
      window.location.assign('/language/sync/start');
    }
    await initializeAccountLocale();
    if (connected) startPrimaryLocaleMonitor();
    return { connected, signedIn, primaryLocale, appearancePreference };
  })();

  window.WkjasdkaLanguageSync = Object.freeze({ ready });
})(window, document);
