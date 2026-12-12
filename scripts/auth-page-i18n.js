(function (window, document) {
  'use strict';

  const syncReady = window.WkjasdkaLanguageSync
    ? window.WkjasdkaLanguageSync.ready
    : Promise.resolve(null);

  window.siteI18nReady = Promise.resolve(syncReady)
    .catch(() => null)
    .then(sync => {
      if (!window.SiteI18n || typeof window.SiteI18n.init !== 'function') {
        throw new Error('The shared site translation engine is unavailable.');
      }
      return window.SiteI18n.init({
        namespace: 'auth',
        defaultLocale: 'en',
        autoText: true,
        ...(sync && sync.connected && sync.primaryLocale
          ? { initialLocale: sync.primaryLocale, persistInitialLocale: true }
          : {})
      });
    })
    .catch(error => {
      console.error('[auth i18n] Could not initialize translations.', error);
      if (document.documentElement) document.documentElement.removeAttribute('data-i18n-pending');
      return null;
    });
})(window, document);
