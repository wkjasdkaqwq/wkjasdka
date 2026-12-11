(function (window, document) {
  'use strict';

  const API_ROOT = '/api/wkjasdka-language-sync';
  const SIGNED_OUT_RETURN_PARAM = 'wkjasdka_language_sync';
  let connected = false;
  let primaryLocale = null;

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
      credentials: 'same-origin',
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
    primaryLocale = connected && typeof result.primaryLocale === 'string'
      ? result.primaryLocale
      : null;
  }

  const ready = (async () => {
    const signedOutReturn = clearSignedOutReturnMarker();
    const callbackReceived = await exchangeAuthorization();
    let preferencesLoaded = false;
    try {
      await loadAccountLanguage();
      preferencesLoaded = true;
    } catch (_) {
      connected = false;
      primaryLocale = null;
    }

    if (preferencesLoaded && !connected && !callbackReceived && !signedOutReturn) {
      window.location.assign('/language/sync/start');
    }
    return { connected, primaryLocale };
  })();

  window.WkjasdkaLanguageSync = Object.freeze({ ready });
})(window, document);
