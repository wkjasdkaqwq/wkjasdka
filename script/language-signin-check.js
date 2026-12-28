/*
 * Early account sign-in check for the liuyanlin pages.
 *
 * The account language lives on specialgo.net; Safari/iOS and other browsers
 * that block third-party cookies cannot read the `specialgo_signed_in` hint,
 * so the async language-sync.js auto-connect never runs there. This script
 * runs synchronously in <head>, before anything is painted, and performs one
 * top-level round trip through the first-party language-sync SSO:
 *   /language/sync/start?check=1&return=...
 *     -> specialgo.net /api/sso/wkjasdka-language/authorize
 *     -> back to this page (code in the hash when signed in, "skipped" when not).
 * Signed-out visitors are sent straight back, so the check is invisible; it is
 * throttled (10 minutes per browser) so normal browsing never pays for it.
 * A visit coming from a specialgo.net page (just signed in) skips the throttle.
 */
(function (window, document, location) {
  'use strict';

  const STORAGE_KEY = 'wkjasdka-language-signin-check-v1';
  const CHECK_INTERVAL_MS = 10 * 60 * 1000;
  const SPECIALGO_ORIGIN_PATTERN = /^https:\/\/(?:[a-z0-9-]+\.)*specialgo\.net(?::\d+)?\//i;
  const BOT_PATTERN = /bot\b|crawl|spider|slurp|preview|facebookexternalhit|embedly|headless|monitor|uptime|curl\/|wget\//i;
  const CHECKABLE_PATHS = new Set(['/', '/index.html', '/community', '/community.html', '/about.html']);

  function readHash() {
    if (!location.hash || location.hash.length < 2) return null;
    try {
      return new URLSearchParams(location.hash.slice(1));
    } catch (_) {
      return null;
    }
  }

  function returnsFromSpecialgo() {
    try {
      return SPECIALGO_ORIGIN_PATTERN.test(document.referrer || '');
    } catch (_) {
      return false;
    }
  }

  function storage() {
    try {
      return window.localStorage || null;
    } catch (_) {
      return null;
    }
  }

  try {
    // The SSO endpoint and callback only exist on the main origin. Other
    // subdomains may still read existing preferences via language-sync.js.
    if (location.origin !== 'https://liuyanlin.wkjasdka.net') return;
    if (!CHECKABLE_PATHS.has(location.pathname)) return;

    // Never re-check on our own redirect results (sign-in code or signed-out marker).
    const hash = readHash();
    if (hash && (hash.has('wkjasdka_language_code') || hash.get('wkjasdka_language_sync') === 'skipped')) return;
    try {
      if (new URLSearchParams(location.search).get('wkjasdka_language_sync') === 'skipped') return;
    } catch (_) {
      return;
    }

    if (navigator.cookieEnabled === false) return;
    if (navigator.webdriver || BOT_PATTERN.test(navigator.userAgent || '')) return;

    const store = storage();
    const now = Date.now();
    let lastCheck = 0;
    if (store) {
      try {
        lastCheck = Number(store.getItem(STORAGE_KEY)) || 0;
      } catch (_) {
        lastCheck = 0;
      }
    }
    if (!returnsFromSpecialgo() && lastCheck > 0 && now - lastCheck >= 0 && now - lastCheck < CHECK_INTERVAL_MS) return;
    if (store) {
      try {
        store.setItem(STORAGE_KEY, String(now));
      } catch (_) {}
    }

    location.replace(`/language/sync/start?check=1&return=${encodeURIComponent(location.pathname + location.search)}`);
  } catch (_) {
    // Never break the page because of the sign-in check.
  }
})(window, document, window.location);
