(function (window, document) {
  'use strict';

  const API_ROOT = '/api/wkjasdka-language-sync';
  const AUTO_ATTEMPT_KEY = 'wkjasdka-language-sync-auto-attempt-v1';
  const AUTO_DISABLED_KEY = 'wkjasdka-language-sync-auto-disabled-v1';
  const button = document.getElementById('accountLanguageSyncButton');
  const label = document.getElementById('accountLanguageSyncLabel');
  const help = document.getElementById('accountLanguageSyncHelp');
  const status = document.getElementById('accountLanguageSyncStatus');
  let connected = false;
  let primaryLocale = null;
  let pendingStatusKey = '';
  let actionPending = true;

  function storageGet(storage, key) {
    try {
      return storage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function storageSet(storage, key, value) {
    try {
      storage.setItem(key, value);
      return true;
    } catch (_) {
      return false;
    }
  }

  function storageRemove(storage, key) {
    try {
      storage.removeItem(key);
    } catch (_) {}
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
      pendingStatusKey = 'accountLanguageSyncFailed';
      return true;
    }

    try {
      const response = await fetch(`${API_ROOT}/exchange`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(callback),
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
          ? AbortSignal.timeout(8000)
          : undefined
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.success !== true) {
        pendingStatusKey = 'accountLanguageSyncFailed';
      }
    } catch (_) {
      pendingStatusKey = 'accountLanguageSyncFailed';
    }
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
    if (connected) storageRemove(window.localStorage, AUTO_ATTEMPT_KEY);
  }

  function applyTranslatedText(element, key) {
    if (!element || !window.SiteI18n) return;
    element.dataset.i18n = key;
    window.SiteI18n.apply(element, { namespace: 'home' });
  }

  function applyUi() {
    if (!button || !label || !help || !status) return;
    button.disabled = actionPending;
    applyTranslatedText(label, connected ? 'accountLanguageDisconnectButton' : 'accountLanguageSyncButton');
    help.hidden = connected;
    if (pendingStatusKey) {
      status.hidden = false;
      applyTranslatedText(status, pendingStatusKey);
    } else if (connected) {
      status.hidden = false;
      applyTranslatedText(status, 'accountLanguageSyncConnected');
    } else {
      status.hidden = true;
      status.textContent = '';
      delete status.dataset.i18n;
    }
  }

  function startAccountLanguageSync(isAutomatic) {
    storageRemove(window.localStorage, AUTO_DISABLED_KEY);
    storageRemove(window.localStorage, AUTO_ATTEMPT_KEY);
    if (isAutomatic && !storageSet(window.localStorage, AUTO_ATTEMPT_KEY, '1')) return false;
    if (!isAutomatic) storageSet(window.localStorage, AUTO_ATTEMPT_KEY, '1');
    window.location.assign('/language/sync/start');
    return true;
  }

  async function disconnectAccountLanguage() {
    actionPending = true;
    applyUi();
    try {
      const response = await fetch(API_ROOT, {
        method: 'DELETE',
        credentials: 'same-origin',
        cache: 'no-store',
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
          ? AbortSignal.timeout(8000)
          : undefined
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.success !== true) throw new Error(result.message || 'Unable to disconnect language sync.');
      connected = false;
      primaryLocale = null;
      storageSet(window.localStorage, AUTO_DISABLED_KEY, '1');
      storageRemove(window.localStorage, AUTO_ATTEMPT_KEY);
      pendingStatusKey = 'accountLanguageSyncDisconnected';
      if (window.SiteI18n) {
        await window.SiteI18n.setLocale('en', { persist: true });
      }
    } catch (_) {
      pendingStatusKey = 'accountLanguageSyncFailed';
    } finally {
      actionPending = false;
      applyUi();
    }
  }

  if (button) {
    button.addEventListener('click', event => {
      event.preventDefault();
      if (actionPending) return;
      if (connected) {
        disconnectAccountLanguage();
      } else {
        startAccountLanguageSync(false);
      }
    });
  }

  applyUi();

  const ready = (async () => {
    const callbackReceived = await exchangeAuthorization();
    let preferencesLoaded = false;
    try {
      await loadAccountLanguage();
      preferencesLoaded = true;
    } catch (_) {
      connected = false;
      primaryLocale = null;
      if (!pendingStatusKey) pendingStatusKey = 'accountLanguageSyncFailed';
    } finally {
      actionPending = false;
      applyUi();
    }

    if (preferencesLoaded && !connected && !callbackReceived
      && storageGet(window.localStorage, AUTO_DISABLED_KEY) !== '1'
      && storageGet(window.localStorage, AUTO_ATTEMPT_KEY) !== '1') {
      startAccountLanguageSync(true);
    }
    return { connected, primaryLocale };
  })();

  window.WkjasdkaLanguageSync = Object.freeze({
    ready,
    applyUi
  });
})(window, document);
