(function (window, document) {
  'use strict';

  // The internal `en` key maps to the en-GB document locale and dictionary.
  const STORAGE_KEY = 'wkjasdka-language-v2';
  const SESSION_STORAGE_KEY = `${STORAGE_KEY}-session`;
  const FULL_RELOAD_QUERY_PARAM = '_wkjasdka_full_reload';
  const DEFAULT_LOCALE = 'en';
  const DICTIONARY_TIMEOUT_MS = 45000;
  const SUPPORTED_LOCALES = ['en', 'zh-CN', 'ru', 'de', 'fr', 'zh-HK', 'zh-TW', 'zh-MO'];
  const LOCALE_TAGS = { en: 'en-GB', 'zh-CN': 'zh-CN', ru: 'ru', de: 'de', fr: 'fr', 'zh-HK': 'zh-HK', 'zh-TW': 'zh-TW', 'zh-MO': 'zh-MO' };
  const fullReloadToken = new URL(window.location.href).searchParams.get(FULL_RELOAD_QUERY_PARAM);
  const scriptElement = document.currentScript;
  const scriptSource = scriptElement && scriptElement.dataset.i18nSource
    ? new URL(scriptElement.dataset.i18nSource, document.baseURI)
    : scriptElement && scriptElement.src ? new URL(scriptElement.src) : null;
  const dictionaryVersion = scriptSource
    ? scriptSource.searchParams.get('v')
    : null;
  const localeDirectory = scriptSource
    ? new URL('../resource/language/', scriptSource)
    : new URL('./resource/language/', document.baseURI);
  const dictionaryPromises = new Map();
  const automaticDictionaryPromises = new Map();
  const translatedAttributes = {
    'data-i18n-aria-label': 'aria-label',
    'data-i18n-title': 'title',
    'data-i18n-tooltip': 'data-tooltip',
    'data-i18n-placeholder': 'placeholder',
    'data-i18n-alt': 'alt'
  };

  let currentLocale = DEFAULT_LOCALE;
  let currentNamespace = '';
  let currentDictionary = {};
  let fallbackDictionary = {};
  let currentAutomaticDictionary = {};
  let fallbackAutomaticDictionary = {};
  let languageSelect = null;
  let selectChangeHandler = null;
  let storageListenerBound = false;
  let reloadMarkerCleanupScheduled = false;
  let requestId = 0;
  let optimisticLocaleWrite = null;
  let automaticTextEnabled = false;
  let automaticTextObserver = null;
  const automaticTextSources = new WeakMap();
  const automaticAttributeSources = new WeakMap();
  const automaticAttributes = ['aria-label', 'aria-description', 'aria-placeholder', 'aria-valuetext', 'title', 'placeholder', 'alt', 'content', 'value'];

  function matchSupportedLocale(locale) {
    const tag = String(locale || '').trim().replace(/_/g, '-').toLowerCase();
    const parts = tag.split('-');
    if (parts[0] === 'zh') {
      // An explicit simplified script takes precedence over the region.
      if (parts.includes('hans')) return 'zh-CN';
      for (const region of ['hk', 'tw', 'mo']) {
        if (parts.includes(region)) return `zh-${region.toUpperCase()}`;
      }
      return parts.includes('hant') ? 'zh-TW' : 'zh-CN';
    }
    return ['en', 'ru', 'de', 'fr'].includes(parts[0]) ? parts[0] : null;
  }

  function normalizeLocale(locale) {
    return matchSupportedLocale(locale) || DEFAULT_LOCALE;
  }

  function readStoredLocale() {
    try {
      const locale = localStorage.getItem(STORAGE_KEY);
      return SUPPORTED_LOCALES.includes(locale) ? locale : null;
    } catch (_) {
      return null;
    }
  }

  function saveLocale(locale) {
    try {
      localStorage.setItem(STORAGE_KEY, locale);
      return true;
    } catch (_) {
      return false;
    }
  }

  function saveAccountPrimaryLocale(locale) {
    const hostname = String(window.location.hostname || '').toLowerCase();
    if (!['specialgo.net', 'account.specialgo.net'].includes(hostname)) return;
    try {
      fetch('https://specialgo.net/api/account/language-preferences/primary', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        cache: 'no-store',
        keepalive: true,
        body: JSON.stringify({ locale })
      }).catch(() => {});
    } catch (_) {}
  }

  function readSessionLocale() {
    try {
      const locale = sessionStorage.getItem(SESSION_STORAGE_KEY);
      return SUPPORTED_LOCALES.includes(locale) ? locale : null;
    } catch (_) {
      return null;
    }
  }

  function saveSessionLocale(locale) {
    try {
      sessionStorage.setItem(SESSION_STORAGE_KEY, locale);
      return true;
    } catch (_) {
      return false;
    }
  }

  function cleanFullReloadMarkerAfterLoad() {
    if (reloadMarkerCleanupScheduled) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has(FULL_RELOAD_QUERY_PARAM)) return;

    reloadMarkerCleanupScheduled = true;
    const cleanUrl = () => {
      const currentUrl = new URL(window.location.href);
      currentUrl.searchParams.delete(FULL_RELOAD_QUERY_PARAM);
      window.history.replaceState(window.history.state, '', `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`);
    };

    if (document.readyState === 'complete') window.setTimeout(cleanUrl, 0);
    else window.addEventListener('load', cleanUrl, { once: true });
  }

  async function parseDictionaryResponse(response, locale) {
    const reportProgress = window.__communityProgressObserver;
    if (typeof reportProgress !== 'function' || !response.body || !response.body.getReader || typeof TextDecoder !== 'function') {
      const dictionary = await response.json();
      if (typeof reportProgress === 'function') reportProgress(locale, 1);
      return dictionary;
    }

    const encoding = response.headers.get('content-encoding');
    const length = Number(response.headers.get('content-length'));
    const measurable = length > 0 && (!encoding || encoding.toLowerCase() === 'identity');
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let text = '';
    let received = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      text += decoder.decode(part.value, { stream: true });
      received += part.value.byteLength;
      if (measurable) reportProgress(locale, Math.min(0.99, received / length));
    }
    text += decoder.decode();
    const dictionary = JSON.parse(text);
    reportProgress(locale, 1);
    return dictionary;
  }

  function loadDictionary(locale) {
    if (!dictionaryPromises.has(locale)) {
      // Keep locale IDs stable for stored preferences and article translations.
      const filenameLocale = locale === 'en' ? 'en-gb' : locale.toLowerCase();
      const url = new URL(`${encodeURIComponent(filenameLocale)}.json`, localeDirectory);
      if (dictionaryVersion) url.searchParams.set('v', dictionaryVersion);
      if (fullReloadToken) url.searchParams.set(FULL_RELOAD_QUERY_PARAM, fullReloadToken);
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      let timeoutId;
      const deadline = new Promise((_, reject) => {
        timeoutId = window.setTimeout(() => {
          if (controller) controller.abort();
          reject(new Error(`Locale dictionary request timed out: ${url.pathname}`));
        }, DICTIONARY_TIMEOUT_MS);
      });
      const fetchOptions = { credentials: 'same-origin', cache: fullReloadToken ? 'reload' : 'default' };
      if (controller) fetchOptions.signal = controller.signal;
      const responsePromise = fetch(url, fetchOptions).then(response => {
        if (!response.ok) throw new Error(`Could not load locale dictionary: ${url.pathname} (${response.status})`);
        return parseDictionaryResponse(response, locale);
      });
      const request = Promise.race([responsePromise, deadline]).finally(() => window.clearTimeout(timeoutId));
      dictionaryPromises.set(locale, request);
      request.catch(() => dictionaryPromises.delete(locale));
    }
    return dictionaryPromises.get(locale);
  }

  function loadAutomaticDictionary(locale) {
    if (!automaticDictionaryPromises.has(locale)) {
      const filenameLocale = locale === 'en' ? 'en-gb' : locale.toLowerCase();
      const url = new URL(`user-pages/${encodeURIComponent(filenameLocale)}.json`, localeDirectory);
      if (dictionaryVersion) url.searchParams.set('v', dictionaryVersion);
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      let timeoutId;
      const deadline = new Promise((_, reject) => {
        timeoutId = window.setTimeout(() => {
          if (controller) controller.abort();
          reject(new Error(`User-page locale dictionary request timed out: ${url.pathname}`));
        }, DICTIONARY_TIMEOUT_MS);
      });
      const fetchOptions = { credentials: 'same-origin', cache: 'default' };
      if (controller) fetchOptions.signal = controller.signal;
      const responsePromise = fetch(url, fetchOptions).then(response => {
        if (!response.ok) throw new Error(`Could not load user-page locale dictionary: ${url.pathname} (${response.status})`);
        return response.json();
      });
      const request = Promise.race([responsePromise, deadline]).finally(() => window.clearTimeout(timeoutId));
      automaticDictionaryPromises.set(locale, request);
      request.catch(() => automaticDictionaryPromises.delete(locale));
    }
    return automaticDictionaryPromises.get(locale);
  }

  // Load a locale for a scoped preview without changing or persisting the site locale.
  async function loadLocale(locale, options) {
    const selectedLocale = normalizeLocale(locale);
    const dictionary = await loadDictionary(selectedLocale);
    let defaultDictionary = dictionary;
    if (selectedLocale !== DEFAULT_LOCALE) {
      try {
        defaultDictionary = await loadDictionary(DEFAULT_LOCALE);
      } catch (_) {
        defaultDictionary = {};
      }
    }
    const result = {
      locale: selectedLocale,
      dictionaries: { [DEFAULT_LOCALE]: defaultDictionary, [selectedLocale]: dictionary }
    };
    if (options && options.autoText === true && automaticTextEnabled) {
      const automaticDictionary = await loadAutomaticDictionary(selectedLocale);
      let defaultAutomaticDictionary = automaticDictionary;
      if (selectedLocale !== DEFAULT_LOCALE) {
        try {
          defaultAutomaticDictionary = await loadAutomaticDictionary(DEFAULT_LOCALE);
        } catch (_) {
          defaultAutomaticDictionary = {};
        }
      }
      result.automaticDictionaries = {
        [DEFAULT_LOCALE]: defaultAutomaticDictionary,
        [selectedLocale]: automaticDictionary
      };
    }
    return result;
  }

  function getValue(dictionary, key) {
    return String(key).split('.').reduce((value, part) => {
      if (value == null || typeof value !== 'object') return undefined;
      return value[part];
    }, dictionary);
  }

  function resolveKey(key, namespace) {
    if (!key) return '';
    if (key.includes('.')) return key;
    return namespace ? `${namespace}.${key}` : key;
  }

  function translatedValue(key, namespace) {
    const fullKey = resolveKey(key, namespace);
    const value = getValue(currentDictionary, fullKey);
    if (value !== undefined && value !== null) return value;
    return getValue(fallbackDictionary, fullKey);
  }

  function apply(root, options) {
    const scope = typeof root === 'string' ? document.querySelector(root) : (root || document);
    if (!scope) return 0;

    const settings = options || {};
    const namespace = settings.namespace === undefined ? currentNamespace : settings.namespace;
    const dictionaries = settings.dictionaries;
    const locale = settings.locale === undefined ? currentLocale : normalizeLocale(settings.locale);
    const getTranslation = key => {
      if (!dictionaries) return translatedValue(key, namespace);
      const fullKey = resolveKey(key, namespace);
      const value = getValue(dictionaries[locale] || {}, fullKey);
      return value !== undefined && value !== null
        ? value
        : getValue(dictionaries[DEFAULT_LOCALE] || {}, fullKey);
    };
    const selector = '[data-i18n], [data-i18n-aria-label], [data-i18n-title], [data-i18n-tooltip], [data-i18n-placeholder], [data-i18n-alt]';
    const elements = [];
    if (scope.nodeType === 1 && scope.matches(selector)) elements.push(scope);
    if (typeof scope.querySelectorAll === 'function') elements.push(...scope.querySelectorAll(selector));

    let applied = 0;
    for (const element of elements) {
      if (isTranslationExcluded(element)) continue;
      const textKey = element.dataset.i18n;
      if (textKey) {
        const value = getTranslation(textKey);
        if (value !== undefined && value !== null) {
          element.textContent = String(value);
          applied += 1;
        }
      }

      for (const [dataAttribute, htmlAttribute] of Object.entries(translatedAttributes)) {
        const key = element.getAttribute(dataAttribute);
        if (!key) continue;
        const value = getTranslation(key);
        if (value !== undefined && value !== null) {
          element.setAttribute(htmlAttribute, String(value));
          applied += 1;
        }
      }
    }
    if (automaticTextEnabled) applied += applyAutomaticText(scope);
    return applied;
  }

  function isTranslationExcluded(element) {
    if (!element || typeof element.getAttribute !== 'function') return false;
    if (String(element.getAttribute('translate') || '').trim().toLowerCase() === 'no') return true;
    return typeof element.closest === 'function' && Boolean(element.closest('[translate="no"]'));
  }

  function normalizeAutomaticText(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  function automaticTextMap(dictionary) {
    const namespaceDictionary = getValue(dictionary, currentNamespace);
    return namespaceDictionary && namespaceDictionary.__autoText && typeof namespaceDictionary.__autoText === 'object'
      ? namespaceDictionary.__autoText
      : {};
  }

  function escapeRegularExpression(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function translateAutomaticTemplate(source, map) {
    const normalizedSource = normalizeAutomaticText(source);
    let bestMatch = null;
    for (const [template, translation] of Object.entries(map)) {
      const tokens = template.match(/\{value\d+\}/g);
      if (!tokens || !tokens.length) continue;
      const parts = template.split(/(\{value\d+\})/g);
      const literalLength = parts.filter(part => !/^\{value\d+\}$/.test(part)).join('').replace(/\s/g, '').length;
      if (literalLength < 5 || literalLength / Math.max(normalizedSource.length, 1) < 0.25) continue;
      const pattern = new RegExp(`^${parts.map(part => /^\{value\d+\}$/.test(part) ? '([\\s\\S]*?)' : escapeRegularExpression(part)).join('')}$`);
      const match = normalizedSource.match(pattern);
      if (!match) continue;
      if (!bestMatch || literalLength > bestMatch.literalLength) {
        bestMatch = { literalLength, tokens, match, translation };
      }
    }
    if (!bestMatch) return undefined;
    let result = String(bestMatch.translation);
    bestMatch.tokens.forEach((token, index) => {
      result = result.split(token).join(bestMatch.match[index + 1] || '');
    });
    return result;
  }

  function translateAutomaticValue(source) {
    const normalized = normalizeAutomaticText(source);
    if (!normalized) return undefined;
    const activeMap = automaticTextMap(currentAutomaticDictionary);
    if (Object.prototype.hasOwnProperty.call(activeMap, normalized)) return String(activeMap[normalized]);
    const activeTemplate = translateAutomaticTemplate(normalized, activeMap);
    if (activeTemplate !== undefined) return activeTemplate;
    const fallbackMap = automaticTextMap(fallbackAutomaticDictionary);
    if (Object.prototype.hasOwnProperty.call(fallbackMap, normalized)) return String(fallbackMap[normalized]);
    return translateAutomaticTemplate(normalized, fallbackMap);
  }

  function shouldAutoTranslateTextNode(node) {
    const parent = node && node.parentElement;
    if (!parent) return true;
    const tagName = String(parent.tagName || '').toUpperCase();
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA'].includes(tagName)) return false;
    if (parent.isContentEditable || isTranslationExcluded(parent) ||
        (typeof parent.closest === 'function' && parent.closest('[data-i18n]'))) return false;
    return true;
  }

  function applyAutomaticTextNode(node) {
    if (!automaticTextEnabled || !node || node.nodeType !== 3 || !shouldAutoTranslateTextNode(node)) return 0;
    const raw = String(node.nodeValue == null ? '' : node.nodeValue);
    const current = normalizeAutomaticText(raw);
    if (!current) return 0;
    let record = automaticTextSources.get(node);
    if (!record) {
      record = { source: raw, normalizedSource: current, translated: null };
      automaticTextSources.set(node, record);
    } else if (current !== record.translated && current !== record.normalizedSource) {
      record.source = raw;
      record.normalizedSource = current;
    }
    const translation = translateAutomaticValue(record.normalizedSource);
    if (translation === undefined) return 0;
    const leading = (raw.match(/^\s*/) || [''])[0];
    const trailing = (raw.match(/\s*$/) || [''])[0];
    const nextValue = `${leading}${translation}${trailing}`;
    if (raw !== nextValue) node.nodeValue = nextValue;
    record.translated = normalizeAutomaticText(nextValue);
    return 1;
  }

  function applyAutomaticAttributes(scope) {
    if (!scope || typeof scope.querySelectorAll !== 'function') return 0;
    const selector = '[aria-label], [aria-description], [aria-placeholder], [aria-valuetext], [title], [placeholder], [alt], [value], meta[name="description"][content]';
    const elements = [];
    if (scope.nodeType === 1 && typeof scope.matches === 'function' && scope.matches(selector)) elements.push(scope);
    elements.push(...scope.querySelectorAll(selector));
    let translated = 0;
    for (const element of elements) {
      if (isTranslationExcluded(element)) continue;
      let records = automaticAttributeSources.get(element);
      if (!records) {
        records = Object.create(null);
        automaticAttributeSources.set(element, records);
      }
      for (const attribute of automaticAttributes) {
        if (!element.hasAttribute(attribute)) continue;
        if (attribute === 'content' && !(String(element.tagName).toUpperCase() === 'META' && element.getAttribute('name') === 'description')) continue;
        if (attribute === 'value' && !(String(element.tagName).toUpperCase() === 'INPUT' && ['button', 'submit', 'reset'].includes(String(element.type).toLowerCase()))) continue;
        if (element.hasAttribute(`data-i18n-${attribute}`)) continue;
        const current = element.getAttribute(attribute);
        if (current == null || !normalizeAutomaticText(current)) continue;
        const translatedKey = `${attribute}:translated`;
        if (!Object.prototype.hasOwnProperty.call(records, attribute)) records[attribute] = current;
        else if (current !== records[translatedKey] && current !== records[attribute]) records[attribute] = current;
        const value = translateAutomaticValue(records[attribute]);
        if (value === undefined) continue;
        if (current !== value) element.setAttribute(attribute, value);
        records[translatedKey] = value;
        translated += 1;
      }
    }
    return translated;
  }

  function applyAutomaticText(scope) {
    if (!automaticTextEnabled || !scope) return 0;
    let translated = applyAutomaticAttributes(scope);
    if (scope.nodeType === 3) return translated + applyAutomaticTextNode(scope);
    if (typeof document.createTreeWalker !== 'function') return translated;
    const walker = document.createTreeWalker(scope, 4);
    let node;
    while ((node = walker.nextNode())) translated += applyAutomaticTextNode(node);
    return translated;
  }

  function observeAutomaticText() {
    if (!automaticTextEnabled || automaticTextObserver || !document.documentElement) return;
    const Observer = window.MutationObserver;
    if (typeof Observer !== 'function') return;
    automaticTextObserver = new Observer(records => {
      for (const record of records) {
        if (record.type === 'attributes') {
          applyAutomaticAttributes(record.target);
          continue;
        }
        if (record.type === 'characterData') {
          applyAutomaticTextNode(record.target);
          continue;
        }
        for (const node of record.addedNodes || []) applyAutomaticText(node);
      }
    });
    automaticTextObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: automaticAttributes,
      characterData: true
    });
  }

  function releaseInitialLanguageGate() {
    if (document.documentElement && document.documentElement.hasAttribute('data-i18n-pending')) {
      document.documentElement.removeAttribute('data-i18n-pending');
    }
  }

  function translate(key, replacements, namespace) {
    const value = translatedValue(key, namespace || currentNamespace);
    if (value === undefined || value === null) return String(key || '');
    return String(value).replace(/\{([A-Za-z0-9_]+)\}/g, (_match, name) => {
      const replacement = replacements && Object.prototype.hasOwnProperty.call(replacements, name)
        ? replacements[name]
        : '';
      return String(replacement);
    });
  }

  async function setLocale(locale, options) {
    const settings = options || {};
    if (settings.namespace !== undefined) currentNamespace = settings.namespace;
    const selectedLocale = normalizeLocale(locale);
    const persistBeforeLoad = settings.persistBeforeLoad && settings.persist !== false;
    const previousStoredLocale = persistBeforeLoad ? readStoredLocale() : null;
    const previousSessionLocale = persistBeforeLoad ? readSessionLocale() : null;
    const optimisticWrite = persistBeforeLoad
      ? { locale: selectedLocale, previousStoredLocale, previousSessionLocale, previousCurrentLocale: currentLocale }
      : null;
    if (persistBeforeLoad) {
      optimisticLocaleWrite = optimisticWrite;
      saveLocale(selectedLocale);
      saveSessionLocale(selectedLocale);
    }
    // Initializations started during this save may observe its provisional value.
    // Keep the transaction they saw even if the save later rolls back.
    const observedWrite = optimisticLocaleWrite && optimisticLocaleWrite.locale === selectedLocale
      ? optimisticLocaleWrite : null;
    const thisRequest = ++requestId;
    document.documentElement.lang = LOCALE_TAGS[selectedLocale] || selectedLocale;
    let activeDictionary;
    let defaultDictionary;
    let activeAutomaticDictionary = {};
    let defaultAutomaticDictionary = {};
    let resolvedLocale = selectedLocale;

    try {
      try {
        activeDictionary = await loadDictionary(selectedLocale);
        activeAutomaticDictionary = automaticTextEnabled ? await loadAutomaticDictionary(selectedLocale) : {};
      } catch (error) {
        if (selectedLocale === DEFAULT_LOCALE || settings.strictLocale) throw error;
        const previousLocale = observedWrite && [observedWrite.previousCurrentLocale, observedWrite.previousStoredLocale, observedWrite.previousSessionLocale]
          .find(candidate => candidate && candidate !== selectedLocale);
        resolvedLocale = previousLocale || DEFAULT_LOCALE;
        console.warn('[i18n] Falling back after a language load failure.', error);
        try {
          activeDictionary = await loadDictionary(resolvedLocale);
          activeAutomaticDictionary = automaticTextEnabled ? await loadAutomaticDictionary(resolvedLocale) : {};
        } catch (fallbackError) {
          if (resolvedLocale === DEFAULT_LOCALE) throw fallbackError;
          resolvedLocale = DEFAULT_LOCALE;
          activeDictionary = await loadDictionary(DEFAULT_LOCALE);
          activeAutomaticDictionary = automaticTextEnabled ? await loadAutomaticDictionary(DEFAULT_LOCALE) : {};
        }
      }

      if (resolvedLocale === DEFAULT_LOCALE) {
        defaultDictionary = activeDictionary;
        defaultAutomaticDictionary = activeAutomaticDictionary;
      } else {
        try {
          defaultDictionary = await loadDictionary(DEFAULT_LOCALE);
          defaultAutomaticDictionary = automaticTextEnabled ? await loadAutomaticDictionary(DEFAULT_LOCALE) : {};
        } catch (error) {
          console.warn('[i18n] Default fallback dictionary could not be loaded.', error);
          defaultDictionary = {};
          defaultAutomaticDictionary = {};
        }
      }
    } catch (error) {
      if (optimisticWrite && optimisticLocaleWrite === optimisticWrite) {
        try {
          if (readStoredLocale() === selectedLocale) {
            if (previousStoredLocale) localStorage.setItem(STORAGE_KEY, previousStoredLocale);
            else localStorage.removeItem(STORAGE_KEY);
          }
        } catch (_) {}
        try {
          if (readSessionLocale() === selectedLocale) {
            if (previousSessionLocale) sessionStorage.setItem(SESSION_STORAGE_KEY, previousSessionLocale);
            else sessionStorage.removeItem(SESSION_STORAGE_KEY);
          }
        } catch (_) {}
        optimisticLocaleWrite = null;
      }
      if (thisRequest === requestId) document.documentElement.lang = LOCALE_TAGS[currentLocale] || currentLocale;
      throw error;
    }

    if (thisRequest !== requestId) return currentLocale;

    currentLocale = resolvedLocale;
    currentDictionary = activeDictionary;
    fallbackDictionary = defaultDictionary;
    currentAutomaticDictionary = activeAutomaticDictionary;
    fallbackAutomaticDictionary = defaultAutomaticDictionary;
    document.documentElement.lang = LOCALE_TAGS[currentLocale] || currentLocale;
    if (languageSelect) languageSelect.value = currentLocale;
    apply(document);

    if (settings.persist !== false) {
      saveLocale(currentLocale);
      saveSessionLocale(currentLocale);
      saveAccountPrimaryLocale(currentLocale);
    }
    if (optimisticLocaleWrite && (optimisticLocaleWrite === optimisticWrite || optimisticLocaleWrite.locale === currentLocale)) optimisticLocaleWrite = null;
    window.dispatchEvent(new CustomEvent('site:languagechange', { detail: { locale: currentLocale } }));
    return currentLocale;
  }

  function bindLanguageSelect(select) {
    const nextSelect = typeof select === 'string' ? document.querySelector(select) : select;
    if (languageSelect && selectChangeHandler) {
      languageSelect.removeEventListener('change', selectChangeHandler);
    }
    languageSelect = nextSelect || null;
    selectChangeHandler = null;
    if (languageSelect) {
      selectChangeHandler = () => {
        const selectedLocale = normalizeLocale(languageSelect.value);
        saveLocale(selectedLocale);
        saveSessionLocale(selectedLocale);
        setLocale(selectedLocale).catch(error => console.error('[i18n] Could not change language.', error));
      };
      languageSelect.addEventListener('change', selectChangeHandler);
    }
  }

  async function init(options) {
    const settings = options || {};
    cleanFullReloadMarkerAfterLoad();
    if (settings.namespace !== undefined) currentNamespace = settings.namespace;
    automaticTextEnabled = settings.autoText === true;
    if (automaticTextEnabled) observeAutomaticText();
    if (Object.prototype.hasOwnProperty.call(settings, 'select')) bindLanguageSelect(settings.select);

    if (!storageListenerBound) {
      window.addEventListener('storage', event => {
        if (event.key === STORAGE_KEY || event.key === null) {
          setLocale(readStoredLocale() || settings.defaultLocale || DEFAULT_LOCALE, { persist: false });
        }
      });
      storageListenerBound = true;
    }

    const storedLocale = readStoredLocale();
    const sessionLocale = readSessionLocale();
    const accountLocale = SUPPORTED_LOCALES.includes(settings.initialLocale) ? settings.initialLocale : null;
    const initialLocale = accountLocale || storedLocale || sessionLocale || settings.defaultLocale || DEFAULT_LOCALE;
    try {
      return await setLocale(initialLocale, { persist: Boolean(accountLocale && settings.persistInitialLocale === true) });
    } finally {
      if (automaticTextEnabled) {
        applyAutomaticText(document);
        observeAutomaticText();
      }
      releaseInitialLanguageGate();
    }
  }

  window.SiteI18n = Object.freeze({
    init,
    setLocale,
    apply,
    loadLocale,
    translate,
    get locale() { return currentLocale; },
    get storageKey() { return STORAGE_KEY; }
  });
})(window, document);
