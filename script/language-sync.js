(function (window, document) {
  'use strict';

  const MAIN_SITE_ORIGIN = 'https://liuyanlin.wkjasdka.net';
  const API_ROOT = `${MAIN_SITE_ORIGIN}/api/wkjasdka-language-sync`;
  const API_CREDENTIALS = 'include';
  const SIGNED_OUT_RETURN_PARAM = 'wkjasdka_language_sync';
  const LANGUAGE_STORAGE_KEY = 'wkjasdka-language-v2';
  const PRIMARY_LOCALE_POLL_INTERVAL_MS = 15000;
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

  function clearAuthorizationFragment() {
    const currentHash = window.location.hash;
    if (!currentHash) return null;
    const params = new URLSearchParams(currentHash.slice(1));
    if (!params.has('wkjasdka_language_code') && !params.has('state')) return null;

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
    primaryLocale = connected && typeof result.primaryLocale === 'string'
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

  async function checkForPrimaryLocaleChange() {
    if (!connected || localeCheckPending || reloadStarted) return;
    localeCheckPending = true;
    try {
      await loadAccountLanguage();
      if (!connected || !primaryLocale || !appliedLocale || primaryLocale === appliedLocale) return;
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
    startPrimaryLocaleMonitor();
  });

  const ready = (async () => {
    const signedOutReturn = clearSignedOutReturnMarker();
    const callbackReceived = await exchangeAuthorization();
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

    // Only signed-in visitors start the account language sync; signed-out
    // visitors keep the current (stored or default) language without a redirect.
    if (preferencesLoaded && autoConnect && !connected && signedIn && !callbackReceived && !signedOutReturn) {
      window.location.assign('/language/sync/start');
    }
    if (connected) startPrimaryLocaleMonitor();
    return { connected, signedIn, primaryLocale, appearancePreference };
  })();

  window.WkjasdkaLanguageSync = Object.freeze({ ready });
})(window, document);
