/* Account-centre language preferences and shared theme synchronization. */
(function (window, document) {
  'use strict';

  function init(page = document) {
    const root = document.documentElement;
    const languageSelect = page.querySelector('#languageSelect');
    const appearanceInputs = [...page.querySelectorAll('input[name="appearancePreference"]')];
    const languageSelectCard = page.querySelector('#languageSelectCard');
    const languagePicker = page.querySelector('#languagePicker');
    const languageDropdown = page.querySelector('#languageDropdown');
    const languageOptions = page.querySelector('#languageOptions');
    const languageNoResults = page.querySelector('#languageNoResults');
    const languageChoices = [...languageOptions.querySelectorAll('[role="option"]')];
    const languageOpen = page.querySelector('#languageOpen');
    let languageCurrent = page.querySelector('#languageCurrent');
    const languageSelectedList = page.querySelector('#languageSelectedList');
    const languageDragClipContainer = languageSelectedList?.closest('.language-drag-viewport');
    const languageModal = page.querySelector('#languageModal');
    const languageDialog = languageModal.querySelector('.language-dialog');
    const languageClose = page.querySelector('#languageClose');
    const languageForm = page.querySelector('#languageForm');
    const languageConfirm = page.querySelector('#languageConfirm');
    const languageActions = page.querySelector('.language-actions');
    const languageError = page.querySelector('#languageError');
    let languageReturnFocus = null;
    let languagePreviousBodyOverflow = '';
    let languageDialogVersion = 0;
    let languagePreviewRequest = 0;
    let languagePreviewTranslations = null;
    let languageSaving = false;
    let languageSelectedListInitialized = false;
    let accountLanguagePreferences = null;
    let accountLanguagePreferencesLoaded = false;
    let accountI18nReady = Promise.resolve();
    let accountLanguageAuthHeaders = {};
    let accountLanguageMutationPending = false;
    let accountLanguageSaveQueue = Promise.resolve();
    let appearanceMutationPending = false;
    let displayFormatLoaded = false;
    let applyingDisplayFormat = false;
    let displayFormatSaveQueue = Promise.resolve();
    const communityPreferenceSaves = Object.fromEntries(
      ['language', 'appearance', 'displayFormat'].map(field => [field, { pending: 0, version: 0, failed: false }])
    );

    function beginCommunityPreferenceSave(field) {
      const state = communityPreferenceSaves[field];
      const version = ++state.version;
      state.pending += 1;
      window.dispatchEvent(new Event('account:community-sync-state'));
      return success => {
        state.pending -= 1;
        if (version === state.version) state.failed = !success;
        window.dispatchEvent(new Event('account:community-sync-state'));
      };
    }

    function getCommunitySyncState(fields) {
      const states = fields.map(field => communityPreferenceSaves[field]).filter(Boolean);
      return { pending: states.some(state => state.pending > 0), failed: states.some(state => state.failed) };
    }

    function markCommunityPreferenceUnavailable(field) {
      communityPreferenceSaves[field].failed = true;
      window.dispatchEvent(new Event('account:community-sync-state'));
    }
    let languageDragState = null;
    let languageDragClickGuard = null;
    let languageDragClipGeneration = 0;
    const languageReorderAnimations = new WeakMap();
    const LANGUAGE_DRAG_HOLD_DELAY_MS = 200;
    const LANGUAGE_REORDER_ANIMATION_MS = 180;
    let languageDraft = 'en';
    let activeLanguageChoice = null;
    let languageInputIsPreview = false;
    let languageComposing = false;
    let suppressCompositionSubmit = false;
    let suppressLanguageFocusOpen = false;
    let languagePointerFocusPending = false;
    let languageDialogLift = 0;
    let languageViewportBaseline = null;
    let languageViewportKeyboardVisible = false;
    let languageOptionPointer = null;
    const languageOptionPresses = new Map();
    function clearLanguageOptionPresses() {
      languageOptionPresses.forEach(choice => choice.classList.remove('is-gray-pressed'));
      languageOptionPresses.clear();
    }
    let languageLoading = null;
    let languageWaitUi = null;
    const fadingLanguageWaits = new Set();
    const LANGUAGE_WAIT_DELAY_MS = 2000;
    const LANGUAGE_PREFERENCES_API_URL = 'https://specialgo.net/api/account/language-preferences';
    const APPEARANCE_PREFERENCES_API_URL = 'https://specialgo.net/api/account/appearance-preference';
    const DISPLAY_FORMAT_PREFERENCES_API_URL = 'https://specialgo.net/api/account/display-format-preference';
    const THEME_STORAGE_KEY = 'specialgo-theme-preference';
    const darkPreference = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    function readSavedThemePreference() {
      let saved;
      try {
        saved = localStorage.getItem(THEME_STORAGE_KEY);
      } catch (_) { return null; }
      if (saved === 'dark' || saved === 'true') return 'dark';
      if (saved === 'light' || saved === 'false') return 'light';
      return saved === 'system' ? 'system' : null;
    }

    function resolveThemePreference() {
      return readSavedThemePreference() || 'system';
    }

    function setThemePreference(preference, persist = false) {
      const selectedPreference = ['system', 'light', 'dark'].includes(preference) ? preference : 'system';
      const enabled = selectedPreference === 'dark' || (selectedPreference === 'system' && Boolean(darkPreference && darkPreference.matches));
      root.classList.toggle('dark-mode', enabled);
      root.classList.toggle('light-mode', !enabled);
      root.style.colorScheme = enabled ? 'dark' : 'light';
      appearanceInputs.forEach(input => { input.checked = input.value === selectedPreference; });
      if (persist) {
        try {
          localStorage.setItem(THEME_STORAGE_KEY, selectedPreference);
        } catch (_) { /* Keep the current theme if browser storage is unavailable. */ }
      }
      return selectedPreference;
    }

    async function loadAppearancePreference(headers = accountLanguageAuthHeaders) {
      if (!appearanceInputs.length) return null;
      const response = await fetch(APPEARANCE_PREFERENCES_API_URL, {
        method: 'GET', headers, credentials: 'include', cache: 'no-store'
      });
      const result = await response.json().catch(() => ({}));
      if (response.status === 401) {
        const error = new Error(result.message || 'Your account session has expired.');
        error.status = 401;
        throw error;
      }
      if (!response.ok || result.success !== true || !['dark', 'light', 'system'].includes(result.appearancePreference)) {
        throw new Error(result.message || 'Unable to load your appearance preference.');
      }
      const savedLocalPreference = readSavedThemePreference();
      if (result.preferenceSaved === false && savedLocalPreference) {
        await saveAppearancePreference(savedLocalPreference, savedLocalPreference);
        return savedLocalPreference;
      }
      return setThemePreference(result.appearancePreference, true);
    }

    async function saveAppearancePreference(preference, previous) {
      if (appearanceMutationPending || !['dark', 'light', 'system'].includes(preference)) return;
      appearanceMutationPending = true;
      appearanceInputs.forEach(input => { input.disabled = true; });
      const selected = setThemePreference(preference, true);
      const finishSave = beginCommunityPreferenceSave('appearance');
      let saved = false;
      try {
        const response = await fetch(APPEARANCE_PREFERENCES_API_URL, {
          method: 'PUT',
          headers: { ...accountLanguageAuthHeaders, 'Content-Type': 'application/json' },
          credentials: 'include', cache: 'no-store',
          body: JSON.stringify({ appearancePreference: selected })
        });
        const result = await response.json().catch(() => ({}));
        if (response.status === 401) {
          const error = new Error(result.message || 'Your account session has expired.');
          error.status = 401;
          throw error;
        }
        if (!response.ok || result.success !== true || result.appearancePreference !== selected) {
          throw new Error(result.message || 'Unable to save your appearance preference.');
        }
        setThemePreference(result.appearancePreference, true);
        saved = true;
      } catch (error) {
        setThemePreference(previous, true);
        console.warn('[account appearance preferences] Could not save the appearance preference.', error);
      } finally {
        appearanceMutationPending = false;
        appearanceInputs.forEach(input => { input.disabled = false; });
        finishSave(saved);
      }
    }

    function currentDisplayFormat() {
      const selectedValue = id => page.querySelector(`#${id}Options [role="option"][aria-selected="true"]`)?.dataset.value || '';
      const displayFormat = {
        dateOrder: { 'DD MM YYYY': 'DMY', 'MM DD YYYY': 'MDY', 'YYYY MM DD': 'YMD' }[selectedValue('regionalDateOrder')],
        monthDisplay: { '2021 7 31': 'numeric', '2021 07 31': '2-digit', '2021 Jul 31': 'short', '2021 July 31': 'long' }[selectedValue('regionalMonthDisplay')],
        dateSeparator: { '• Bullet': 'bullet', '- Hyphen': 'hyphen', '. Period': 'period', '/ Slash': 'slash' }[selectedValue('regionalDateSeparator')],
        timeFormat: page.querySelector('input[name="regionalClockFormat"]:checked')?.value,
        midnightHour: selectedValue('regionalMidnightHour').includes('00:00') ? 'zero-padded' : 'zero',
        amPmMarker: { Shown: 'shown', Invisible: 'invisible', 'Only AM': 'only-am', 'Only PM': 'only-pm' }[selectedValue('regionalAmPmDisplay')]
      };
      return window.CommunityDisplayFormat?.normalize(displayFormat) || null;
    }

    function applyDisplayFormat(displayFormat) {
      const normalized = window.CommunityDisplayFormat?.normalize(displayFormat);
      if (!normalized) return false;
      const choicesById = {
        regionalDateOrder: { DMY: 'DD MM YYYY', MDY: 'MM DD YYYY', YMD: 'YYYY MM DD' }[normalized.dateOrder],
        regionalMonthDisplay: { numeric: '2021 7 31', '2-digit': '2021 07 31', short: '2021 Jul 31', long: '2021 July 31' }[normalized.monthDisplay],
        regionalDateSeparator: { bullet: '• Bullet', hyphen: '- Hyphen', period: '. Period', slash: '/ Slash' }[normalized.dateSeparator],
        regionalMidnightHour: normalized.timeFormat === '24-hour'
          ? (normalized.midnightHour === 'zero-padded' ? '23:59 - 00:00' : '23:59 - 0:00')
          : (normalized.midnightHour === 'zero-padded' ? '11:59 PM - 00:00 AM' : '11:59 PM - 0:00 AM'),
        regionalAmPmDisplay: { shown: 'Shown', invisible: 'Invisible', 'only-am': 'Only AM', 'only-pm': 'Only PM' }[normalized.amPmMarker]
      };
      applyingDisplayFormat = true;
      try {
        for (const [id, value] of Object.entries(choicesById)) {
          const picker = page.querySelector(`#${id}`)?.closest('[data-regional-format-picker]');
          if (!picker) continue;
          const choices = [...picker.querySelectorAll('[role="option"]')];
          const selected = choices.find(choice => choice.dataset.value === value);
          if (!selected) continue;
          picker.querySelector('.regional-format-value').textContent = value;
          choices.forEach(choice => choice.setAttribute('aria-selected', String(choice === selected)));
        }
        page.querySelectorAll('input[name="regionalClockFormat"]').forEach(input => {
          input.checked = input.value === normalized.timeFormat;
        });
        return true;
      } finally {
        applyingDisplayFormat = false;
      }
    }

    async function loadDisplayFormatPreference(headers = accountLanguageAuthHeaders) {
      if (!window.CommunityDisplayFormat || !page.querySelector('#regionalDateOrder')) return null;
      const response = await fetch(DISPLAY_FORMAT_PREFERENCES_API_URL, {
        method: 'GET', headers, credentials: 'include', cache: 'no-store'
      });
      const result = await response.json().catch(() => ({}));
      if (response.status === 401) {
        const error = new Error(result.message || 'Your account session has expired.');
        error.status = 401;
        throw error;
      }
      if (!response.ok || result.success !== true || !applyDisplayFormat(result.displayFormat)) {
        throw new Error(result.message || 'Unable to load your Display Format preference.');
      }
      displayFormatLoaded = true;
      return result.displayFormat;
    }

    function saveDisplayFormatPreference() {
      if (!displayFormatLoaded || applyingDisplayFormat) return;
      const displayFormat = currentDisplayFormat();
      if (!displayFormat) return;
      const finishSave = beginCommunityPreferenceSave('displayFormat');
      displayFormatSaveQueue = displayFormatSaveQueue.catch(() => {}).then(async () => {
        let saved = false;
        try {
          const response = await fetch(DISPLAY_FORMAT_PREFERENCES_API_URL, {
            method: 'PUT',
            headers: { ...accountLanguageAuthHeaders, 'Content-Type': 'application/json' },
            credentials: 'include', cache: 'no-store',
            body: JSON.stringify({ displayFormat })
          });
          const result = await response.json().catch(() => ({}));
          if (!response.ok || result.success !== true) throw new Error(result.message || 'Unable to save Display Format preference.');
          saved = true;
        } finally {
          finishSave(saved);
        }
      }).catch(error => console.warn('[account display format preferences] Could not save Display Format.', error));
    }

    function blockLanguageWaitEvent(event) {
      if (!languageWaitUi) return;
      if (event.type === 'focusin') {
        if (!languageWaitUi.overlay.contains(event.target)) languageWaitUi.overlay.focus({ preventScroll: true });
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    ['keydown', 'keyup', 'keypress', 'beforeinput', 'submit', 'click', 'pointerdown', 'pointerup', 'touchstart', 'wheel', 'focusin']
      .forEach(type => document.addEventListener(type, blockLanguageWaitEvent, { capture: true, passive: false }));

    function showLanguageWait(operation) {
      if (operation !== languageLoading || operation.suspended || !operation.pending.size || (page !== document && !page.isConnected)) return;
      fadingLanguageWaits.forEach(ui => disposeLanguageWait(ui));
      const overlay = document.createElement('div');
      overlay.className = 'language-wait-overlay';
      overlay.setAttribute('role', 'status');
      overlay.setAttribute('aria-live', 'polite');
      overlay.tabIndex = -1;
      const status = document.createElement('span');
      status.className = 'language-wait-status';
      status.dataset.i18n = 'languageLoading';
      overlay.appendChild(status);

      const focus = document.activeElement;
      const wasInputEditing = focus === languageSelect && languageKeyboardVisible();
      const inertElements = [...document.body.children].map(element => [element, element.getAttribute('inert')]);
      const busyElement = page === document ? page.querySelector('main') : page;
      const previousBusy = busyElement.getAttribute('aria-busy');
      inertElements.forEach(([element]) => element.setAttribute('inert', ''));
      busyElement.setAttribute('aria-busy', 'true');
      document.body.appendChild(overlay);
      const motion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
      const ui = { overlay, focus, wasInputEditing, inertElements, busyElement, previousBusy, animation: null, fadeTimer: null, fadeHandler: null, motion, motionHandler: null };
      languageWaitUi = ui;
      overlay.focus({ preventScroll: true });
      function showIndicator() {
        if (fadingLanguageWaits.has(ui)) {
          if (motion && motion.matches) disposeLanguageWait(ui);
          return;
        }
        if (languageWaitUi !== ui) return;
        if (ui.animation) ui.animation.stop();
        ui.animation = null;
        const previous = overlay.querySelector('.language-wait-static');
        if (previous) previous.remove();
        try {
          if (!(motion && motion.matches) && window.SiteLoadingAnimation) {
            ui.animation = window.SiteLoadingAnimation.start(overlay, { loop: true });
            return;
          }
        } catch (error) {
          console.warn('[account language preferences] Could not start the loading animation.', error);
        }
        if (!overlay.querySelector('.language-wait-static')) {
          const indicator = document.createElement('div');
          indicator.className = 'language-wait-static';
          indicator.setAttribute('aria-hidden', 'true');
          overlay.appendChild(indicator);
        }
      }
      ui.motionHandler = showIndicator;
      if (motion && motion.addEventListener) motion.addEventListener('change', ui.motionHandler);
      else if (motion && motion.addListener) motion.addListener(ui.motionHandler);
      showIndicator();
      requestAnimationFrame(() => {
        if (languageWaitUi !== ui && !fadingLanguageWaits.has(ui)) return;
        try { SiteI18n.apply(status, { namespace: 'settings' }); } catch (_) {}
        if (!status.textContent) status.textContent = 'Loading language…';
        overlay.classList.add('is-visible');
      });

    }

    function disposeLanguageWait(ui) {
      if (ui.fadeTimer !== null) window.clearTimeout(ui.fadeTimer);
      if (ui.fadeHandler) ui.overlay.removeEventListener('transitionend', ui.fadeHandler);
      if (ui.animation) ui.animation.stop();
      if (ui.motion && ui.motion.removeEventListener) ui.motion.removeEventListener('change', ui.motionHandler);
      else if (ui.motion && ui.motion.removeListener) ui.motion.removeListener(ui.motionHandler);
      ui.overlay.remove();
      fadingLanguageWaits.delete(ui);
    }

    function scheduleLanguageWaitDisposal(ui) {
      ui.fadeHandler = event => {
        if (event.target === ui.overlay && event.propertyName === 'opacity') disposeLanguageWait(ui);
      };
      ui.overlay.addEventListener('transitionend', ui.fadeHandler);
      // Covers an interrupted or unstarted transition, including a hidden tab.
      ui.fadeTimer = window.setTimeout(() => disposeLanguageWait(ui), 700);
    }

    function hideLanguageWait(immediate = false, restoreFocus = true) {
      const ui = languageWaitUi;
      if (!ui) return;
      languageWaitUi = null;
      ui.inertElements.forEach(([element, previous]) => {
        if (previous === null) element.removeAttribute('inert');
        else element.setAttribute('inert', previous);
      });
      if (ui.previousBusy === null) ui.busyElement.removeAttribute('aria-busy');
      else ui.busyElement.setAttribute('aria-busy', ui.previousBusy);
      // Restore interaction as soon as loading ends, even if the indicator is fading.
      ui.overlay.style.pointerEvents = 'none';
      if (restoreFocus) {
        let target = ui.focus;
        const fallback = languageModal.classList.contains('open') ? languageClose : languageOpen;
        if (!target || !target.isConnected || target === document.body || target === document.documentElement ||
            target.disabled || target.closest('[inert]') || (languageModal.contains(target) && !languageModal.classList.contains('open'))) target = fallback;
        if (target === languageSelect && !ui.wasInputEditing && languageModal.classList.contains('open') && window.matchMedia &&
            window.matchMedia('(hover: none), (pointer: coarse)').matches) target = languageClose;
        if (target && target.isConnected && typeof target.focus === 'function') target.focus({ preventScroll: true });
        if (ui.overlay.contains(document.activeElement) && fallback.isConnected && !fallback.disabled) fallback.focus({ preventScroll: true });
      }
      ui.overlay.setAttribute('aria-hidden', 'true');
      if (immediate) disposeLanguageWait(ui);
      else {
        // Fade the veil and its indicator together, while controls unlock now.
        fadingLanguageWaits.add(ui);
        if (ui.motion && ui.motion.matches) {
          disposeLanguageWait(ui);
          return;
        }
        scheduleLanguageWaitDisposal(ui);
        ui.overlay.classList.add('is-finishing');
        if (ui.animation && typeof ui.animation.finish === 'function') ui.animation.finish();
        requestAnimationFrame(() => {
          if (fadingLanguageWaits.has(ui) && parseFloat(getComputedStyle(ui.overlay).opacity) === 0) disposeLanguageWait(ui);
        });
      }
    }

    function stopLanguageLoading(immediate = false, restoreFocus = true) {
      if (languageLoading && languageLoading.timer !== null) window.clearTimeout(languageLoading.timer);
      languageLoading = null;
      hideLanguageWait(immediate, restoreFocus);
    }

    function scheduleLanguageWait(operation) {
      const delay = Math.max(0, LANGUAGE_WAIT_DELAY_MS - (performance.now() - operation.startedAt));
      operation.timer = window.setTimeout(() => {
        operation.timer = null;
        showLanguageWait(operation);
      }, delay);
    }

    function suspendLanguageLoading(preservePreview = false) {
      fadingLanguageWaits.forEach(ui => disposeLanguageWait(ui));
      fadingLanguageWaits.clear();
      if (!languageLoading) return;
      if (!preservePreview) languageLoading.pending.delete('preview');
      if (!languageLoading.pending.size) {
        stopLanguageLoading(true, false);
        return;
      }
      if (languageLoading.timer !== null) window.clearTimeout(languageLoading.timer);
      languageLoading.timer = null;
      languageLoading.suspended = true;
      hideLanguageWait(true, false);
    }

    function resumeLanguageLoading() {
      if (!languageLoading || !languageLoading.suspended) return;
      if (page !== document && !page.isConnected) return;
      languageLoading.suspended = false;
      scheduleLanguageWait(languageLoading);
    }

    function beginLanguageLoading(kind, locale) {
      if (!languageLoading || languageLoading.locale !== locale) {
        stopLanguageLoading();
        const operation = { locale, pending: new Map(), timer: null, startedAt: performance.now(), suspended: false };
        languageLoading = operation;
        scheduleLanguageWait(operation);
      }
      const operation = languageLoading;
      const token = {};
      operation.pending.set(kind, token);
      return { operation, kind, token };
    }

    function endLanguageLoading(handle) {
      if (!handle || handle.operation !== languageLoading || handle.operation.pending.get(handle.kind) !== handle.token) return;
      // A busy page or throttled timer can delay its callback until after the
      // response. Still show the indicator for an operation that exceeded the
      // threshold, without doing this for cancelled or superseded operations.
      if (handle.operation.pending.size === 1 && !handle.operation.suspended && !languageWaitUi &&
          performance.now() - handle.operation.startedAt >= LANGUAGE_WAIT_DELAY_MS) {
        try { showLanguageWait(handle.operation); }
        catch (error) { console.warn('[account language preferences] Could not display the language loading indicator.', error); }
      }
      handle.operation.pending.delete(handle.kind);
      if (!handle.operation.pending.size) stopLanguageLoading();
    }

    function cancelLanguagePreviewLoading() {
      if (!languageLoading) return;
      languageLoading.pending.delete('preview');
      if (!languageLoading.pending.size) stopLanguageLoading();
    }

    function languageChoice(locale) {
      return languageChoices.find(choice => choice.dataset.value === locale);
    }

    function orderedLanguageChoices() {
      return [...languageOptions.querySelectorAll('[role="option"]')];
    }

    function setLanguageDraft(locale) {
      const choice = languageChoice(locale) || languageChoice('en') || languageChoices[0];
      if (!choice) return;
      languageDraft = choice.dataset.value;
      const label = choice.querySelector('.language-choice-text').textContent;
      if (languageDropdown.hidden) languageSelect.value = label;
      else languageSelect.placeholder = label;
      languageChoices.forEach(item => item.setAttribute('aria-selected', String(item === choice)));
    }

    function updateLanguageNames(locale) {
      languageChoices.forEach(item => {
        const localName = item.querySelector('.language-choice-local-name');
        if (localName) localName.hidden = item.dataset.value === locale;
      });
    }

    function setLanguageError(key) {
      languageError.hidden = !key;
      languageError.dataset.i18n = key || 'languageSaveError';
      if (key) {
        const translations = languagePreviewTranslations || {};
        SiteI18n.apply(languageError, { ...translations, namespace: 'settings' });
      }
      fitLanguageDropdown();
    }

    function resetLanguagePreview() {
      languagePreviewRequest += 1;
      cancelLanguagePreviewLoading();
      languagePreviewTranslations = null;
      SiteI18n.apply(languageModal, { namespace: 'settings' });
      languageModal.lang = SiteI18n.locale;
      updateLanguageNames(SiteI18n.locale);
    }

    async function previewLanguage(locale) {
      const request = ++languagePreviewRequest;
      const dialogVersion = languageDialogVersion;
      languagePreviewTranslations = null;
      const loading = beginLanguageLoading('preview', locale);
      try {
        const translations = await SiteI18n.loadLocale(locale);
        if (request !== languagePreviewRequest || dialogVersion !== languageDialogVersion ||
            !languageModal.classList.contains('open') || languageDraft !== locale) return;
        languagePreviewTranslations = translations;
        SiteI18n.apply(languageModal, { ...translations, namespace: 'settings' });
        languageModal.lang = translations.locale;
        updateLanguageNames(translations.locale);
        if (!languageDropdown.hidden && !languageComposing) filterLanguageChoices();
      } catch (error) {
        if (request !== languagePreviewRequest || dialogVersion !== languageDialogVersion ||
            !languageModal.classList.contains('open') || languageDraft !== locale) return;
        console.warn('[account language preferences] Could not load the language preview.', error);
        // Finish the valid request before resetting the preview, so a delayed
        // wait timer cannot be mistaken for a user cancellation.
        endLanguageLoading(loading);
        resetLanguagePreview();
        setLanguageError('languagePreviewError');
        if (!languageDropdown.hidden && !languageComposing) filterLanguageChoices();
      } finally {
        endLanguageLoading(loading);
      }
    }

    function syncLanguageDisplay(locale = SiteI18n.locale) {
      const choice = languageChoice(locale);
      if (choice) {
        if (languageSelectedList && !languageSelectedListInitialized) {
          const firstRow = languageSelectedList.querySelector('.language-selected-row');
          const firstLabel = firstRow && firstRow.querySelector('.language-current');
          if (firstLabel) firstLabel.textContent = choice.querySelector('.language-choice-text').textContent;
          if (firstRow) firstRow.dataset.locale = choice.dataset.value;
          languageSelectedListInitialized = true;
        } else if (!languageSelectedList && languageCurrent && !languageCurrent.hasAttribute('data-fixed-label')) {
          languageCurrent.textContent = choice.querySelector('.language-choice-text').textContent;
        }
        // Keep the applied language first, with the remaining choices in the
        // original Latin / Cyrillic / Han order, not the order of past selections.
        const choices = [choice, ...languageChoices.filter(item => item !== choice)];
        choices.forEach((item, index) => {
          const current = languageOptions.children[index];
          if (current !== item) languageOptions.insertBefore(item, current || null);
        });
      }
      updateLanguageNames(locale);
      languageModal.lang = locale;
      if (!languageModal.classList.contains('open')) setLanguageDraft(locale);
      else if (!languageSaving) previewLanguage(languageDraft);
      else {
        languagePreviewRequest += 1;
        languagePreviewTranslations = null;
      }
      if (!languageDropdown.hidden && !languageComposing) filterLanguageChoices();
    }

    function normalizedAccountLanguagePreferences(preferences) {
      const primaryChoice = languageChoice(preferences && preferences.primaryLocale)
        || languageChoice(SiteI18n.locale)
        || languageChoice('en');
      const primaryLocale = primaryChoice.dataset.value;
      const additionalLocales = [];
      (Array.isArray(preferences && preferences.additionalLocales) ? preferences.additionalLocales : []).forEach(locale => {
        const choice = languageChoice(locale);
        if (choice && choice.dataset.value !== primaryLocale && !additionalLocales.includes(choice.dataset.value)) {
          additionalLocales.push(choice.dataset.value);
        }
      });
      return { primaryLocale, additionalLocales };
    }

    function createLanguageListRow(locale, isPrimary = false, canDelete = true) {
      const choice = languageChoice(locale);
      if (!choice) return null;
      const row = document.createElement('div');
      row.className = 'language-selected-row';
      row.dataset.locale = choice.dataset.value;

      const divider = document.createElement('span');
      divider.className = 'language-divider-line';
      divider.setAttribute('aria-hidden', 'true');

      const content = document.createElement('span');
      content.className = 'language-current-content';
      const icons = document.createElement('span');
      icons.className = 'language-current-icons';
      const languageLabel = choice.querySelector('.language-choice-text').textContent;
      const dragHandle = document.createElement('button');
      dragHandle.className = 'language-current-icon-button language-current-icon-button--drag';
      dragHandle.type = 'button';
      dragHandle.disabled = accountLanguageMutationPending;
      dragHandle.setAttribute('aria-label', `Hold for 0.2 seconds to reorder ${languageLabel}`);
      dragHandle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
      dragHandle.title = 'Hold for 0.2 seconds to drag; use arrow keys to reorder';
      const dragIcon = document.createElement('span');
      dragIcon.className = 'language-current-icon language-current-icon--list';
      dragIcon.setAttribute('aria-hidden', 'true');
      dragHandle.append(dragIcon);

      const removeButton = document.createElement('button');
      removeButton.className = 'language-current-icon-button language-current-icon-button--remove';
      removeButton.type = 'button';
      removeButton.disabled = !canDelete || accountLanguageMutationPending;
      removeButton.setAttribute('aria-label', canDelete
        ? `Remove ${languageLabel} from language preferences`
        : `Keep at least one language preference; ${languageLabel} cannot be removed`);
      removeButton.title = canDelete ? 'Remove language preference' : 'At least one language must remain';
      const removeIcon = document.createElement('span');
      removeIcon.className = 'language-current-icon language-current-icon--trash3';
      removeIcon.setAttribute('aria-hidden', 'true');
      removeButton.append(removeIcon);
      icons.append(dragHandle, removeButton);

      const label = document.createElement('span');
      label.className = 'language-current';
      label.setAttribute('translate', 'no');
      if (isPrimary) label.id = 'languageCurrent';
      label.textContent = languageLabel;
      content.append(icons, label);
      row.append(divider, content);
      return row;
    }

    function renderAccountLanguagePreferences(preferences) {
      if (!languageSelectedList) return null;
      const normalized = normalizedAccountLanguagePreferences(preferences);
      const locales = [normalized.primaryLocale, ...normalized.additionalLocales];
      const rows = locales
        .map((locale, index) => createLanguageListRow(locale, index === 0, locales.length > 1))
        .filter(Boolean);
      const bottomDivider = document.createElement('span');
      bottomDivider.className = 'language-divider-line language-divider-bottom';
      bottomDivider.setAttribute('aria-hidden', 'true');
      languageSelectedList.replaceChildren(...rows, bottomDivider);
      languageCurrent = rows[0] && rows[0].querySelector('.language-current');
      accountLanguagePreferences = normalized;
      languageSelectedListInitialized = true;
      return normalized;
    }

    function updateLanguageActionAvailability() {
      if (!languageSelectedList) return;
      const rows = [...languageSelectedList.querySelectorAll('.language-selected-row')];
      rows.forEach(row => {
        const dragHandle = row.querySelector('.language-current-icon-button--drag');
        const removeButton = row.querySelector('.language-current-icon-button--remove');
        if (dragHandle) dragHandle.disabled = accountLanguageMutationPending;
        if (removeButton) removeButton.disabled = accountLanguageMutationPending || rows.length < 2;
      });
    }

    async function requestAccountLanguagePreferences(path, options = {}, fallbackMessage = 'Unable to save your language preferences.') {
      const finishSave = options.method && options.method !== 'GET' ? beginCommunityPreferenceSave('language') : null;
      let saved = false;
      try {
        const request = async () => {
          const response = await fetch(`${LANGUAGE_PREFERENCES_API_URL}${path}`, {
            credentials: 'include',
            cache: 'no-store',
            ...options
          });
          const result = await response.json().catch(() => ({}));
          if (!response.ok || result.success !== true) {
            const error = new Error(result.message || fallbackMessage);
            error.status = response.status;
            throw error;
          }
          return result;
        };
        const result = finishSave
          ? await (accountLanguageSaveQueue = accountLanguageSaveQueue.catch(() => {}).then(request))
          : await request();
        saved = true;
        return result;
      } finally {
        if (finishSave) finishSave(saved);
        else if (!saved) markCommunityPreferenceUnavailable('language');
      }
    }

    async function loadAccountLanguagePreferences(headers = {}) {
      if (!languageSelectedList) return null;
      accountLanguageAuthHeaders = headers && typeof headers === 'object' ? { ...headers } : {};
      await accountI18nReady;
      let preferences;
      try {
        preferences = await requestAccountLanguagePreferences('', { method: 'GET', headers: accountLanguageAuthHeaders }, 'Unable to load your language preferences.');
      } catch (error) {
        // These loads normally happen after the language request, so they did not run.
        markCommunityPreferenceUnavailable('appearance');
        markCommunityPreferenceUnavailable('displayFormat');
        throw error;
      }
      // Missing preferences use the local en-GB default and stay unpersisted until an explicit user choice.
      const normalized = await applyAccountLanguagePreferences(preferences);
      try {
        await loadAppearancePreference(accountLanguageAuthHeaders);
      } catch (error) {
        if (error.status === 401) throw error;
        markCommunityPreferenceUnavailable('appearance');
        console.warn('[account appearance preferences] Could not load the saved appearance preference.', error);
      }
      try {
        await loadDisplayFormatPreference(accountLanguageAuthHeaders);
      } catch (error) {
        if (error.status === 401) throw error;
        markCommunityPreferenceUnavailable('displayFormat');
        console.warn('[account display format preferences] Could not load the saved Display Format preference.', error);
      }
      accountLanguagePreferencesLoaded = true;
      return normalized;
    }

    async function applyAccountLanguagePreferences(preferences, focusLocale = '') {
      const normalized = renderAccountLanguagePreferences(preferences);
      const hasSavedPrimaryLocale = Boolean(preferences && preferences.primaryLocale);
      if (normalized && normalized.primaryLocale !== SiteI18n.locale) {
        try {
          await SiteI18n.setLocale(normalized.primaryLocale, { strictLocale: true, persist: hasSavedPrimaryLocale });
        } catch (error) {
          console.warn('[account language preferences] Could not apply the account primary language.', error);
        }
      }
      if (focusLocale && languageSelectedList) {
        const row = [...languageSelectedList.querySelectorAll('.language-selected-row')]
          .find(item => item.dataset.locale === focusLocale);
        row?.querySelector('.language-current-icon-button--drag')?.focus({ preventScroll: true });
      }
      return normalized;
    }

    async function addLanguageListEntry(locale) {
      const choice = languageChoice(locale);
      if (!languageSelectedList || !choice || accountLanguageMutationPending) return false;
      accountLanguageMutationPending = true;
      updateLanguageActionAvailability();
      try {
        const preferences = await requestAccountLanguagePreferences('/languages', {
          method: 'POST',
          headers: { ...accountLanguageAuthHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            locale: choice.dataset.value,
            primaryLocale: accountLanguagePreferences?.primaryLocale || SiteI18n.locale
          })
        }, 'Unable to save this language right now.');
        await applyAccountLanguagePreferences(preferences, choice.dataset.value);
        accountLanguagePreferencesLoaded = true;
        return true;
      } finally {
        accountLanguageMutationPending = false;
        updateLanguageActionAvailability();
      }
    }

    async function removeLanguagePreference(locale) {
      if (!languageSelectedList || accountLanguageMutationPending || !accountLanguagePreferences) return false;
      if (accountLanguagePreferences.additionalLocales.length === 0 && accountLanguagePreferences.primaryLocale === locale) return false;
      accountLanguageMutationPending = true;
      updateLanguageActionAvailability();
      try {
        const preferences = await requestAccountLanguagePreferences('/languages', {
          method: 'DELETE',
          headers: { ...accountLanguageAuthHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ locale })
        }, 'Unable to remove this language right now.');
        await applyAccountLanguagePreferences(preferences);
        return preferences.removed === true;
      } catch (error) {
        console.error('[account language preferences] Could not remove the language preference.', error);
        return false;
      } finally {
        accountLanguageMutationPending = false;
        updateLanguageActionAvailability();
      }
    }

    async function saveLanguagePreferenceOrder(focusLocale = '') {
      if (!languageSelectedList || accountLanguageMutationPending || !accountLanguagePreferencesLoaded) return false;
      const locales = [...languageSelectedList.querySelectorAll('.language-selected-row')]
        .map(row => row.dataset.locale);
      accountLanguageMutationPending = true;
      updateLanguageActionAvailability();
      try {
        const preferences = await requestAccountLanguagePreferences('/order', {
          method: 'PUT',
          headers: { ...accountLanguageAuthHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ locales })
        }, 'Unable to reorder your languages right now.');
        await waitForLanguageReorderAnimations();
        await applyAccountLanguagePreferences(preferences, focusLocale);
        return true;
      } catch (error) {
        if (accountLanguagePreferences) renderAccountLanguagePreferences(accountLanguagePreferences);
        console.error('[account language preferences] Could not save the language order.', error);
        return false;
      } finally {
        accountLanguageMutationPending = false;
        updateLanguageActionAvailability();
      }
    }

    function setActiveLanguageChoice(choice) {
      activeLanguageChoice = choice || null;
      languageChoices.forEach(item => item.classList.toggle('is-active', item === activeLanguageChoice));
      if (activeLanguageChoice) {
        languageSelect.setAttribute('aria-activedescendant', activeLanguageChoice.id);
        const item = activeLanguageChoice.getBoundingClientRect();
        const list = languageOptions.getBoundingClientRect();
        const styles = window.getComputedStyle(languageOptions);
        const top = list.top + parseFloat(styles.paddingTop);
        const bottom = list.bottom - parseFloat(styles.paddingBottom);
        if (item.top < top) languageOptions.scrollTop += item.top - top;
        else if (item.bottom > bottom) languageOptions.scrollTop += item.bottom - bottom;
      } else {
        languageSelect.removeAttribute('aria-activedescendant');
      }
    }

    function languageViewportSize() {
      const viewport = window.visualViewport;
      return { width: viewport ? viewport.width : window.innerWidth, height: viewport ? viewport.height : window.innerHeight, scale: viewport ? viewport.scale : 1 };
    }

    function updateLanguageViewportBaseline() {
      if (!languageModal.classList.contains('open')) return;
      const viewport = languageViewportSize();
      const keyboardWasVisible = languageViewportKeyboardVisible;
      if (document.activeElement === languageSelect && languageViewportBaseline && Math.abs(viewport.scale - languageViewportBaseline.scale) > .05) return;
      const widthChanged = languageViewportBaseline && Math.abs(viewport.width - languageViewportBaseline.width) > 24;
      if (widthChanged && document.activeElement === languageSelect && languageViewportKeyboardVisible) {
        // Keep the keyboard-open state across rotation even if the layout viewport also shrinks.
        languageViewportBaseline = { ...viewport, height: Math.max(viewport.height + 121, window.innerHeight) };
      } else if (!languageViewportBaseline || widthChanged || viewport.height > languageViewportBaseline.height) {
        languageViewportBaseline = viewport;
      }
      if (document.activeElement !== languageSelect || !languageViewportBaseline) languageViewportKeyboardVisible = false;
      else if (widthChanged && languageViewportKeyboardVisible && window.innerHeight - viewport.height <= 120) languageViewportKeyboardVisible = true;
      else languageViewportKeyboardVisible = languageViewportBaseline.height - viewport.height > 120;
      if (document.activeElement === languageSelect && !widthChanged && window.matchMedia && window.matchMedia('(hover: none), (pointer: coarse)').matches) {
        if (languageViewportKeyboardVisible) languageSelect.classList.remove('is-mobile-focus-hidden');
        else if (keyboardWasVisible) languageSelect.blur();
      }
    }

    function languageKeyboardVisible() {
      if (!languageViewportBaseline) return false;
      return languageViewportKeyboardVisible || languageViewportBaseline.height - languageViewportSize().height > 120;
    }

    function fitLanguageDropdown(event) {
      if (event && event.type === 'resize') updateLanguageViewportBaseline();
      if (languageDropdown.hidden || !languageModal.classList.contains('open')) return;
      const viewport = window.visualViewport;
      const topLimit = (viewport ? viewport.offsetTop : 0) + 12;
      const bottomLimit = (viewport ? viewport.offsetTop + viewport.height : window.innerHeight) - 12;
      languageOptions.style.maxHeight = '204px';
      const viewportChanged = event && (event.type === 'resize' || event.type === 'scroll');
      for (let pass = 0; pass < 3; pass += 1) {
        const dialog = languageDialog.getBoundingClientRect();
        const list = languageOptions.getBoundingClientRect();
        const dropdown = languageDropdown.getBoundingClientRect();
        const transform = window.getComputedStyle(languageDialog).transform;
        const actualY = transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42;
        const baseY = window.matchMedia('(max-height: 420px)').matches ? -8 : -30;
        const currentLift = baseY - actualY;
        const naturalTop = dialog.top + currentLift;
        const naturalBottom = Math.max(dialog.bottom, dropdown.bottom) + currentLift;
        const maxLift = Math.max(0, naturalTop - topLimit);
        const needed = Math.max(0, naturalBottom - bottomLimit);
        // Move the entire popup; only constrain the list if it still will not fit.
        const overflow = Math.max(0, needed - maxLift);
        const nextHeight = Math.max(1, list.height - overflow);
        if (overflow) languageOptions.style.maxHeight = `${nextHeight}px`;
        languageDialogLift = Math.min(maxLift, viewportChanged ? needed : Math.max(languageDialogLift, needed));
        languageDialog.style.setProperty('--language-dialog-lift', `${languageDialogLift}px`);
        if (!overflow || nextHeight >= list.height || list.height <= 1) break;
      }
    }

    function filterLanguageChoices() {
      const query = languageInputIsPreview ? '' : languageSelect.value.trim().toLocaleLowerCase();
      languageChoices.forEach(choice => {
        const name = choice.querySelector('.language-choice-text').textContent.toLocaleLowerCase();
        const localName = choice.querySelector('.language-choice-local-name');
        const translatedName = localName ? localName.textContent.toLocaleLowerCase() : '';
        choice.hidden = Boolean(query) && !name.includes(query) && !translatedName.includes(query) && !choice.dataset.value.toLocaleLowerCase().includes(query);
      });
      const visible = orderedLanguageChoices().filter(choice => !choice.hidden);
      languageNoResults.hidden = visible.length > 0;
      fitLanguageDropdown();
      if (!visible.includes(activeLanguageChoice)) {
        setActiveLanguageChoice(visible.find(choice => choice.dataset.value === languageDraft) || visible[0] || null);
      }
    }

    function openLanguageOptions() {
      if (languageSelect.disabled || !languageChoices.length || !languageDropdown.hidden) return;
      const choice = languageChoice(languageDraft) || languageChoice('en') || languageChoices[0];
      languageSelect.readOnly = false;
      languageSelect.placeholder = choice.querySelector('.language-choice-text').textContent;
      languageSelect.value = '';
      languageInputIsPreview = false;
      languageDropdown.hidden = false;
      languagePicker.classList.add('is-open');
      languageDropdown.append(languageError);
      languageSelect.setAttribute('aria-expanded', 'true');
      activeLanguageChoice = choice;
      filterLanguageChoices();
      setActiveLanguageChoice(activeLanguageChoice);
      window.setTimeout(fitLanguageDropdown, 240);
    }

    function closeLanguageOptions(restoreFocus = false) {
      clearLanguageOptionPresses();
      if (languageDropdown.hidden) return;
      languageForm.insertBefore(languageError, languageActions);
      languageDropdown.hidden = true;
      languageOptions.style.removeProperty('max-height');
      languagePicker.classList.remove('is-open');
      languageSelect.setAttribute('aria-expanded', 'false');
      languageSelect.removeAttribute('aria-activedescendant');
      languageSelect.readOnly = true;
      languageOptionPointer = null;
      languageSelect.placeholder = '';
      languageInputIsPreview = false;
      languageComposing = false;
      setLanguageDraft(languageDraft);
      languageChoices.forEach(choice => {
        choice.hidden = false;
        choice.classList.remove('is-active');
      });
      languageNoResults.hidden = true;
      activeLanguageChoice = null;
      if (restoreFocus && !languageSelect.disabled && languageModal.classList.contains('open')) {
        suppressLanguageFocusOpen = true;
        languageSelect.focus({ preventScroll: true });
        suppressLanguageFocusOpen = false;
      }
    }

    function chooseLanguage(choice, restoreSearchFocus = true) {
      if (!choice || choice.hidden || languageSelect.disabled) return;
      setLanguageDraft(choice.dataset.value);
      setLanguageError(null);
      languageSelect.value = choice.querySelector('.language-choice-text').textContent;
      languageInputIsPreview = true;
      activeLanguageChoice = choice;
      filterLanguageChoices();
      setActiveLanguageChoice(choice);
      // Keyboard and mouse selection keep their existing search navigation.
      // Touch selection must not reopen a keyboard the user already dismissed.
      if (restoreSearchFocus && document.activeElement !== languageSelect) languageSelect.focus({ preventScroll: true });
      previewLanguage(languageDraft);
    }

    function openLanguage() {
      if (languageModal.classList.contains('open')) return;
      languageDialogVersion += 1;
      languageReturnFocus = document.activeElement;
      languagePreviousBodyOverflow = document.body.style.overflow;
      setLanguageDraft(SiteI18n.locale);
      closeLanguageOptions();
      setLanguageError(null);
      resetLanguagePreview();
      languageModal.classList.add('open');
      languageViewportBaseline = languageViewportSize();
      languageViewportKeyboardVisible = false;
      languageModal.setAttribute('aria-hidden', 'false');
      languageOpen.setAttribute('aria-expanded', 'true');
      document.body.style.overflow = 'hidden';
      const dialogVersion = languageDialogVersion;
      const focusLanguageClose = () => {
        if (dialogVersion === languageDialogVersion && languageModal.classList.contains('open') && !languageModal.contains(document.activeElement)) {
          languageClose.focus({ preventScroll: true });
        }
      };
      requestAnimationFrame(() => requestAnimationFrame(focusLanguageClose));
      window.setTimeout(focusLanguageClose, 220);
    }

    function closeLanguage(restoreFocus = true) {
      if (!languageModal.classList.contains('open')) return;
      languageDialogVersion += 1;
      closeLanguageOptions();
      languageModal.classList.remove('open');
      languageDialog.style.removeProperty('--language-dialog-lift');
      languageDialogLift = 0;
      languageModal.setAttribute('aria-hidden', 'true');
      languageOpen.setAttribute('aria-expanded', 'false');
      document.body.style.overflow = languagePreviousBodyOverflow;
      setLanguageError(null);
      resetLanguagePreview();
      syncLanguageDisplay();
      if (restoreFocus && languageReturnFocus && languageReturnFocus.isConnected) {
        languageReturnFocus.focus({ preventScroll: true });
      }
      languageReturnFocus = null;
    }

    async function confirmLanguage(event) {
      event.preventDefault();
      if (languageSaving || languageComposing || suppressCompositionSubmit) return;
      // Some mobile keyboards submit the form directly without a normal
      // keydown. A search must select an option before it can be applied.
      if (!languageDropdown.hidden && document.activeElement === languageSelect &&
          (!languageInputIsPreview || !activeLanguageChoice || activeLanguageChoice.hidden ||
           activeLanguageChoice.dataset.value !== languageDraft)) {
        chooseLanguage(activeLanguageChoice);
        return;
      }
      const selectedLocale = languageDraft;
      const dialogVersion = languageDialogVersion;
      languagePreviewRequest += 1;
      closeLanguageOptions();
      languageSaving = true;
      languageConfirm.disabled = true;
      languageSelect.disabled = true;
      languageModal.setAttribute('aria-busy', 'true');
      setLanguageError(null);
      const loading = beginLanguageLoading('apply', selectedLocale);
      try {
        const appliedLocale = languageSelectedList
          ? await addLanguageListEntry(selectedLocale)
          : await SiteI18n.setLocale(selectedLocale, { persistBeforeLoad: true, strictLocale: true });
        if (dialogVersion !== languageDialogVersion || !languageModal.classList.contains('open')) return;
        if (languageSelectedList ? appliedLocale === true : appliedLocale === selectedLocale) closeLanguage();
        else setLanguageError('languageSaveError');
      } catch (error) {
        console.error('[account language preferences] Could not apply the selected language.', error);
        if (dialogVersion === languageDialogVersion && languageModal.classList.contains('open')) setLanguageError('languageSaveError');
      } finally {
        endLanguageLoading(loading);
        // A reopened dialog could not be edited while this save was pending.
        if (dialogVersion !== languageDialogVersion && languageModal.classList.contains('open')) setLanguageDraft(SiteI18n.locale);
        languageSaving = false;
        languageConfirm.disabled = false;
        languageSelect.disabled = false;
        languageModal.removeAttribute('aria-busy');
      }
    }

    function animateAppearanceSelection(input) {
      const icon = input.closest('.appearance-choice')?.querySelector('.appearance-choice-icon');
      if (!icon || typeof icon.animate !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      icon.getAnimations?.().forEach(animation => animation.cancel());
      icon.animate([
        { transform: 'translateY(3px) scale(.97)', offset: 0, easing: 'cubic-bezier(.2, .8, .2, 1)' },
        { transform: 'translateY(-36px) scale(1)', offset: .55, easing: 'cubic-bezier(.2, .7, .3, 1)' },
        { transform: 'translateY(2px) scale(.98)', offset: .78, easing: 'cubic-bezier(.2, .7, .3, 1)' },
        { transform: 'translateY(0) scale(1)', offset: 1 }
      ], { duration: 560, easing: 'linear' });
    }

    function activate() {
      setThemePreference(resolveThemePreference(), false);
      appearanceInputs.forEach(input => input.addEventListener('change', () => {
        if (!input.checked) return;
        animateAppearanceSelection(input);
        const previous = resolveThemePreference();
        saveAppearancePreference(input.value, previous);
      }));
      resumeLanguageLoading();
      accountI18nReady = SiteI18n.init({ namespace: 'settings', select: null, defaultLocale: 'en', autoText: true, manageAccountLocale: !languageSelectedList })
        .then(() => syncLanguageDisplay())
        .catch(error => console.error('[account language preferences] Could not initialize translations.', error));
      return accountI18nReady;
    }
    languageOpen.setAttribute('aria-expanded', 'false');
    languageModal.addEventListener('pointerdown', () => {
      languagePicker.classList.add('is-pointer-interaction');
    }, true);
    document.addEventListener('keydown', () => {
      languagePicker.classList.remove('is-pointer-interaction');
    }, true);
    languageOpen.addEventListener('click', openLanguage);
    languageClose.addEventListener('click', () => closeLanguage());
    languageSelectCard.addEventListener('pointerdown', event => {
      languageSelect.classList.remove('is-mobile-focus-hidden');
      if (event.target !== languageSelect || !languageDropdown.hidden || languageSelect.disabled) return;
      languagePointerFocusPending = true;
      // Mouse users should not enter edit mode until the click is confirmed;
      // touch and pen retain the existing early unlock for reliable input.
      if (event.pointerType !== 'mouse') languageSelect.readOnly = false;
    });
    languageSelectCard.addEventListener('pointercancel', () => {
      languagePointerFocusPending = false;
      if (languageDropdown.hidden) languageSelect.readOnly = true;
    });
    languageSelect.addEventListener('focus', () => {
      languageSelect.classList.remove('is-mobile-focus-hidden');
      if (!languagePointerFocusPending && !suppressLanguageFocusOpen && languageModal.classList.contains('open')) openLanguageOptions();
    });
    languageSelect.addEventListener('blur', () => { languageViewportKeyboardVisible = false; });
    languageSelectCard.addEventListener('click', () => {
      languagePointerFocusPending = false;
      if (languageSelect.disabled) return;
      openLanguageOptions();
      languageSelect.focus({ preventScroll: true });
    });
    languageSelect.addEventListener('keydown', event => {
      languageSelect.classList.remove('is-mobile-focus-hidden');
      if (event.isComposing || languageComposing || event.keyCode === 229) {
        // Do not cancel the IME's key event; only block a same-event implicit submit.
        suppressCompositionSubmit = true;
        window.setTimeout(() => { suppressCompositionSubmit = false; }, 0);
        return;
      }
      if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        const wasClosed = languageDropdown.hidden;
        if (wasClosed) openLanguageOptions();
        const visible = orderedLanguageChoices().filter(choice => !choice.hidden);
        if (!wasClosed && visible.length) {
          const currentIndex = visible.indexOf(activeLanguageChoice);
          const nextIndex = Math.max(0, Math.min(visible.length - 1, currentIndex + (event.key === 'ArrowDown' ? 1 : -1)));
          setActiveLanguageChoice(visible[nextIndex]);
        }
      } else if (event.key === 'Enter' || event.keyCode === 13) {
        event.preventDefault();
        if (event.repeat) return;
        if (languageDropdown.hidden) openLanguageOptions();
        else if (languageInputIsPreview && activeLanguageChoice && !activeLanguageChoice.hidden && activeLanguageChoice.dataset.value === languageDraft) {
          if (languageForm.requestSubmit) languageForm.requestSubmit(languageConfirm);
          else languageConfirm.click();
        } else chooseLanguage(activeLanguageChoice);
      } else if (languageDropdown.hidden && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key.length === 1 || event.key === 'Backspace' || event.key === 'Delete')) {
        openLanguageOptions();
      }
    });
    const prepareLanguageSearch = () => {
      if (!languageInputIsPreview) return;
      languageInputIsPreview = false;
      languageSelect.value = '';
    };
    languageSelect.addEventListener('pointerdown', () => {
      if (!languageDropdown.hidden) prepareLanguageSearch();
    });
    languageSelect.addEventListener('beforeinput', prepareLanguageSearch);
    languageSelect.addEventListener('compositionstart', () => {
      prepareLanguageSearch();
      languageComposing = true;
    });
    languageSelect.addEventListener('compositionend', () => {
      languageComposing = false;
      if (!languageDropdown.hidden) filterLanguageChoices();
    });
    languageSelect.addEventListener('input', event => {
      languageInputIsPreview = false;
      if (!languageDropdown.hidden && !languageComposing && !event.isComposing) filterLanguageChoices();
    });
    languageOptions.addEventListener('pointerdown', event => {
      const choice = event.target instanceof Element ? event.target.closest('[role="option"]') : null;
      if (!choice || !languageOptions.contains(choice)) return;
      if (event.button === 0) {
        languageOptionPresses.set(event.pointerId, choice);
        choice.classList.add('is-gray-pressed');
      }
      const touch = event.pointerType === 'touch' || event.pointerType === 'pen';
      languageOptionPointer = { touch, keepInputFocus: touch && document.activeElement === languageSelect && languageKeyboardVisible() };
    });
    ['pointerup', 'pointercancel'].forEach(type => {
      document.addEventListener(type, event => {
        const choice = languageOptionPresses.get(event.pointerId);
        if (!choice) return;
        languageOptionPresses.delete(event.pointerId);
        if (![...languageOptionPresses.values()].includes(choice)) choice.classList.remove('is-gray-pressed');
      }, { passive: true });
    });
    window.addEventListener('blur', clearLanguageOptionPresses);
    languageOptions.addEventListener('touchstart', event => {
      if (languageOptionPointer || !(event.target instanceof Element) || !event.target.closest('[role="option"]')) return;
      languageOptionPointer = { touch: true, keepInputFocus: document.activeElement === languageSelect && languageKeyboardVisible() };
    }, { passive: true });
    languageOptions.addEventListener('pointercancel', () => { languageOptionPointer = null; });
    languageOptions.addEventListener('touchcancel', () => { languageOptionPointer = null; });
    languageOptions.addEventListener('mousedown', event => {
      // This runs after a tap, not during touch movement, so scrolling remains native.
      if (languageOptionPointer && languageOptionPointer.keepInputFocus) event.preventDefault();
    });
    languageOptions.addEventListener('click', event => {
      const choice = event.target instanceof Element ? event.target.closest('[role="option"]') : null;
      if (!choice || !languageOptions.contains(choice)) return;
      const touch = languageOptionPointer ? languageOptionPointer.touch : event.pointerType === 'touch' || event.pointerType === 'pen';
      const virtualClick = !languageOptionPointer && event.pointerType !== 'mouse' && !touch;
      const keepInputFocus = languageOptionPointer && languageOptionPointer.keepInputFocus;
      languageOptionPointer = null;
      chooseLanguage(choice, !touch && !virtualClick);
      if (touch && !keepInputFocus && document.activeElement === languageSelect) languageSelect.blur();
    });
    languageDropdown.addEventListener('click', event => {
      if (event.target instanceof Element && event.target.closest('[role="option"]')) return;
      languageSelect.blur();
      closeLanguageOptions();
    });
    ['pointerdown', 'touchstart'].forEach(type => {
      document.addEventListener(type, event => {
        const isTouch = type === 'touchstart' || event.pointerType === 'touch' || event.pointerType === 'pen';
        if (isTouch && languageModal.classList.contains('open') && document.activeElement === languageSelect && !languageKeyboardVisible() && !languageSelectCard.contains(event.target)) {
          languageSelect.classList.add('is-mobile-focus-hidden');
        }
      }, { capture: true, passive: true });
    });
    document.addEventListener('click', event => {
      const inputSubmit = event.detail === 0 && document.activeElement === languageSelect && languageConfirm.contains(event.target);
      const composingSubmit = event.detail === 0 && (languageComposing || suppressCompositionSubmit);
      if (!inputSubmit && !composingSubmit && !languageDropdown.hidden && !languagePicker.contains(event.target)) {
        languageSelect.blur();
        closeLanguageOptions();
      }
    });
    languageForm.addEventListener('submit', confirmLanguage);
    languageModal.addEventListener('click', event => {
      if (event.target !== languageModal) return;
      if (!languageDropdown.hidden) {
        languageSelect.blur();
        closeLanguageOptions();
      } else closeLanguage();
    });
    languageDialog.addEventListener('transitionend', event => {
      if (event.target === languageDialog && event.propertyName === 'transform') fitLanguageDropdown();
    });
    window.addEventListener('resize', fitLanguageDropdown);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', fitLanguageDropdown);
      window.visualViewport.addEventListener('scroll', fitLanguageDropdown);
    }
    function clearLanguageDragClickGuard() {
      if (!languageDragClickGuard) return;
      window.clearTimeout(languageDragClickGuard.timer);
      languageDragClickGuard = null;
    }

    function guardLanguageDragClick(pointerId, event) {
      clearLanguageDragClickGuard();
      const guard = {
        pointerId,
        clientX: event ? event.clientX : NaN,
        clientY: event ? event.clientY : NaN,
        timer: 0
      };
      guard.timer = window.setTimeout(() => {
        if (languageDragClickGuard === guard) languageDragClickGuard = null;
      }, 700);
      languageDragClickGuard = guard;
    }

    function suppressPostLanguageDragClick(event) {
      const guard = languageDragClickGuard;
      if (!guard || event.detail === 0) return;
      const samePointer = Number.isFinite(event.pointerId) && event.pointerId === guard.pointerId;
      const samePoint = Number.isFinite(event.clientX) && Number.isFinite(event.clientY) &&
        Math.hypot(event.clientX - guard.clientX, event.clientY - guard.clientY) <= 3;
      if (!samePointer && !samePoint) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      clearLanguageDragClickGuard();
    }
    document.addEventListener('click', suppressPostLanguageDragClick, true);
    document.addEventListener('selectstart', event => {
      if (languageDragState) event.preventDefault();
    }, true);

    function startLanguageDragClipping() {
      languageDragClipGeneration += 1;
      languageDragClipContainer?.classList.add('is-language-drag-clipped');
    }

    function finishLanguageDragClipping(animation, content = null) {
      const generation = ++languageDragClipGeneration;
      const release = () => {
        if (generation === languageDragClipGeneration) languageDragClipContainer?.classList.remove('is-language-drag-clipped');
      };
      // The independent scale transition can outlast the position animation.
      const animations = content && typeof content.getAnimations === 'function' ? content.getAnimations() : [];
      if (animation && !animations.includes(animation)) animations.push(animation);
      const finished = animations.map(item => item.finished).filter(item => item && typeof item.then === 'function');
      if (finished.length) Promise.allSettled(finished).then(release);
      else release();
    }

    function finishLanguageDrag(pointerId, saveOrder, event = null) {
      const state = languageDragState;
      if (!state || state.pointerId !== pointerId) return;
      window.clearTimeout(state.holdTimer);
      languageDragState = null;
      const content = state.active ? state.row.querySelector('.language-current-content') : null;
      const dragStyle = saveOrder && content ? window.getComputedStyle(content) : null;
      const dragTransform = dragStyle ? dragStyle.transform : '';
      const dragTranslate = dragStyle ? dragStyle.translate : '';
      const dragOrigin = dragStyle ? dragStyle.transformOrigin : '';
      state.row.classList.remove('is-language-dragging');
      languageSelectedList.classList.remove('is-language-reordering');
      state.row.style.removeProperty('--language-drag-x');
      state.row.style.removeProperty('--language-drag-y');
      state.row.style.removeProperty('--language-drag-origin-x');
      state.row.style.removeProperty('--language-drag-origin-y');
      state.handle.classList.remove('is-long-press-ready');
      state.handle.removeAttribute('aria-grabbed');
      if (!state.active) {
        if (saveOrder && state.cancelledByMovement) guardLanguageDragClick(pointerId, event);
        return;
      }
      if (saveOrder) {
        let returnAnimation = null;
        if (content && dragTransform && dragTransform !== 'none') {
          const from = { transform: dragTransform, transformOrigin: dragOrigin };
          const to = { transform: 'translateY(-50%)', transformOrigin: dragOrigin };
          if (dragTranslate && dragTranslate !== 'none') {
            from.translate = dragTranslate;
            to.translate = '0px 0px';
          }
          returnAnimation = animateLanguageRowContent(content, [from, to]);
        }
        finishLanguageDragClipping(returnAnimation, content);
        guardLanguageDragClick(pointerId, event);
        void saveLanguagePreferenceOrder(state.row.dataset.locale);
      }
      else {
        if (accountLanguagePreferences) renderAccountLanguagePreferences(accountLanguagePreferences);
        finishLanguageDragClipping(null, content?.isConnected ? content : null);
      }
    }

    function cancelLanguageDrag() {
      languagePointerFocusPending = false;
      if (languageDragState) finishLanguageDrag(languageDragState.pointerId, false);
    }

    languageSelectedList?.addEventListener('lostpointercapture', event => {
      if (!languageDragState || event.target !== languageDragState.captureTarget) return;
      finishLanguageDrag(event.pointerId, false, event);
    });

    languageSelectedList?.addEventListener('pointerdown', event => {
      const handle = event.target instanceof Element
        ? event.target.closest('.language-current-icon-button')
        : null;
      if (!handle || !languageSelectedList.contains(handle) || event.button !== 0 || event.isPrimary === false || accountLanguageMutationPending) return;
      const row = handle.closest('.language-selected-row');
      if (!row) return;
      const canReorder = handle.classList.contains('language-current-icon-button--drag');
      const state = {
        handle,
        row,
        canReorder,
        captureTarget: canReorder ? languageSelectedList : handle,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        active: false,
        cancelledByMovement: false,
        holdTimer: 0
      };
      languageDragState = state;
      // Reordering moves the row in the DOM. Capturing on its handle would
      // release capture during that move and wrongly cancel an active drag.
      try { state.captureTarget.setPointerCapture(event.pointerId); } catch (_) {}
      if (!canReorder) return;
      state.holdTimer = window.setTimeout(() => {
        if (languageDragState !== state) return;
        const rect = state.row.getBoundingClientRect();
        state.originX = rect.left;
        state.originY = rect.top;
        const content = state.row.querySelector('.language-current-content');
        if (content) {
          languageReorderAnimations.get(content)?.cancel();
          const contentRect = content.getBoundingClientRect();
          state.row.style.setProperty('--language-drag-origin-x', `${state.startX - contentRect.left}px`);
          state.row.style.setProperty('--language-drag-origin-y', `${state.startY - contentRect.top}px`);
        }
        state.active = true;
        startLanguageDragClipping();
        state.row.classList.add('is-language-dragging');
        languageSelectedList.classList.add('is-language-reordering');
        state.handle.classList.add('is-long-press-ready');
        state.handle.setAttribute('aria-grabbed', 'true');
        positionLanguageDrag(state, state.lastX, state.lastY);
      }, LANGUAGE_DRAG_HOLD_DELAY_MS);
    });

    function positionLanguageDrag(state, clientX, clientY) {
      const rect = state.row.getBoundingClientRect();
      const x = clientX - state.startX + state.originX - rect.left;
      const y = clientY - state.startY + state.originY - rect.top;
      state.row.style.setProperty('--language-drag-x', `${x}px`);
      state.row.style.setProperty('--language-drag-y', `${y}px`);
    }

    function moveLanguageRow(row, reference, followingRow = null) {
      if (row.nextElementSibling === reference) return;
      const contents = [...languageSelectedList.querySelectorAll('.language-selected-row')]
        .filter(item => item !== followingRow)
        .map(item => item.querySelector('.language-current-content'))
        .filter(Boolean);
      // Measure the current visual positions before stopping any ongoing swap,
      // so a quick reversal continues smoothly from the current frame.
      const positions = contents.map(content => [content, content.getBoundingClientRect().top]);
      contents.forEach(content => languageReorderAnimations.get(content)?.cancel());
      languageSelectedList.insertBefore(row, reference);
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      positions.forEach(([content, before]) => {
        const offset = before - content.getBoundingClientRect().top;
        if (Math.abs(offset) < 0.5) return;
        animateLanguageRowContent(content, [
          { transform: `translateY(calc(-50% + ${offset}px))` },
          { transform: 'translateY(-50%)' }
        ]);
      });
    }

    function animateLanguageRowContent(content, keyframes) {
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || typeof content.animate !== 'function') return;
      try {
        const animation = content.animate(keyframes, {
          duration: LANGUAGE_REORDER_ANIMATION_MS, easing: 'cubic-bezier(.22, 1, .36, 1)'
        });
        if (!animation.finished || typeof animation.finished.then !== 'function') {
          animation.cancel();
          return;
        }
        languageReorderAnimations.set(content, animation);
        animation.finished.then(() => {
          if (languageReorderAnimations.get(content) === animation) languageReorderAnimations.delete(content);
        }, () => {
          if (languageReorderAnimations.get(content) === animation) languageReorderAnimations.delete(content);
        });
        return animation;
      } catch (_) { /* Reordering still works when animation is unavailable. */ }
    }

    async function waitForLanguageReorderAnimations() {
      if (document.hidden) return;
      const animations = [...languageSelectedList.querySelectorAll('.language-current-content')]
        .map(content => languageReorderAnimations.get(content))
        .filter(Boolean);
      if (!animations.length) return;
      await new Promise(resolve => {
        let finished = false;
        const complete = () => {
          if (finished) return;
          finished = true;
          window.clearTimeout(timer);
          window.removeEventListener('pagehide', complete);
          document.removeEventListener('visibilitychange', onVisibilityChange);
          resolve();
        };
        const onVisibilityChange = () => { if (document.hidden) complete(); };
        const timer = window.setTimeout(complete, LANGUAGE_REORDER_ANIMATION_MS + 100);
        window.addEventListener('pagehide', complete);
        document.addEventListener('visibilitychange', onVisibilityChange);
        Promise.all(animations.map(animation => animation.finished.catch(() => {}))).then(complete);
      });
    }

    function moveLanguageDrag(event) {
      const state = languageDragState;
      if (!state || state.pointerId !== event.pointerId) return;
      state.lastX = event.clientX;
      state.lastY = event.clientY;
      if (!state.active) {
        if (!state.cancelledByMovement && Math.hypot(event.clientX - state.startX, event.clientY - state.startY) > 10) {
          window.clearTimeout(state.holdTimer);
          state.cancelledByMovement = true;
        }
        return;
      }
      event.preventDefault();
      const remainingRows = [...languageSelectedList.querySelectorAll('.language-selected-row')]
        .filter(row => row !== state.row);
      const target = remainingRows.find(row => event.clientY < row.getBoundingClientRect().top + row.getBoundingClientRect().height / 2);
      const bottomDivider = languageSelectedList.querySelector('.language-divider-bottom');
      moveLanguageRow(state.row, target || bottomDivider, state.row);
      positionLanguageDrag(state, event.clientX, event.clientY);
    }
    document.addEventListener('pointermove', moveLanguageDrag, true);

    languageSelectedList?.addEventListener('contextmenu', event => {
      if (event.target instanceof Element && event.target.closest('.language-current-icon-button')) event.preventDefault();
    });
    languageSelectedList?.addEventListener('click', event => {
      const removeButton = event.target instanceof Element
        ? event.target.closest('.language-current-icon-button--remove')
        : null;
      if (!removeButton || !languageSelectedList.contains(removeButton)) return;
      event.preventDefault();
      const locale = removeButton.closest('.language-selected-row')?.dataset.locale;
      if (locale) void removeLanguagePreference(locale);
    });
    languageSelectedList?.addEventListener('keydown', event => {
      const handle = event.target instanceof Element
        ? event.target.closest('.language-current-icon-button--drag')
        : null;
      if (!handle || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      const row = handle.closest('.language-selected-row');
      const rows = [...languageSelectedList.querySelectorAll('.language-selected-row')];
      const index = rows.indexOf(row);
      const offset = event.key === 'ArrowUp' ? -1 : 1;
      const target = rows[index + offset];
      if (!row || !target) return;
      event.preventDefault();
      moveLanguageRow(row, offset < 0 ? target : target.nextElementSibling);
      void saveLanguagePreferenceOrder(row.dataset.locale);
    });

    window.addEventListener('site:languagechange', async event => {
      const locale = event.detail.locale;
      syncLanguageDisplay(locale);
      if (!languageSelectedList || !accountLanguagePreferencesLoaded || !accountLanguagePreferences ||
          !languageChoice(locale) || locale === accountLanguagePreferences.primaryLocale) return;
      try {
        const preferences = await requestAccountLanguagePreferences('/primary', {
          method: 'PUT',
          headers: { ...accountLanguageAuthHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ locale })
        }, 'Unable to save your primary language right now.');
        await applyAccountLanguagePreferences(preferences);
      } catch (error) {
        console.warn('[account language preferences] Could not save the account primary language.', error);
      }
    });
    const regionalFormatPickerStates = [...page.querySelectorAll('[data-regional-format-picker]')].map(picker => {
      const trigger = picker.querySelector('.regional-format-trigger');
      const value = picker.querySelector('.regional-format-value');
      const card = picker.querySelector('.language-select-card');
      const dropdown = picker.querySelector('.language-dropdown');
      const choices = [...picker.querySelectorAll('[role="option"]')];
      if (!trigger || !value || !card || !dropdown || !choices.length) return null;
      picker.addEventListener('pointerdown', () => picker.classList.add('is-pointer-interaction'));
      let activeIndex = -1;

      function setActive(index) {
        activeIndex = Math.max(0, Math.min(choices.length - 1, index));
        choices.forEach((choice, choiceIndex) => choice.classList.toggle('is-active', choiceIndex === activeIndex));
        const activeChoice = choices[activeIndex];
        if (activeChoice.id) trigger.setAttribute('aria-activedescendant', activeChoice.id);
        else trigger.removeAttribute('aria-activedescendant');
        activeChoice.scrollIntoView?.({ block: 'nearest' });
      }

      function close(restoreFocus = false) {
        dropdown.hidden = true;
        picker.classList.remove('is-open');
        trigger.setAttribute('aria-expanded', 'false');
        trigger.removeAttribute('aria-activedescendant');
        choices.forEach(choice => choice.classList.remove('is-active'));
        activeIndex = -1;
        if (restoreFocus) trigger.focus({ preventScroll: true });
      }

      function open(initialIndex = choices.findIndex(choice => choice.getAttribute('aria-selected') === 'true')) {
        if (trigger.disabled) return;
        regionalFormatPickerStates.forEach(state => {
          if (state && state.picker !== picker) state.close();
        });
        dropdown.hidden = false;
        picker.classList.add('is-open');
        trigger.setAttribute('aria-expanded', 'true');
        setActive(initialIndex >= 0 ? initialIndex : 0);
      }

      function choose(choice) {
        if (trigger.disabled || !choices.includes(choice)) return;
        value.textContent = choice.dataset.value ?? choice.querySelector('.language-choice-text')?.textContent ?? '';
        const linkedSelect = picker.querySelector('select.preferences-frequency-select');
        if (linkedSelect && choice.dataset.frequencyValue) {
          linkedSelect.value = choice.dataset.frequencyValue;
          linkedSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
        choices.forEach(option => option.setAttribute('aria-selected', option === choice ? 'true' : 'false'));
        close(true);
        if (picker.closest('.regional-format-field')) saveDisplayFormatPreference();
      }

      card.addEventListener('click', () => {
        if (trigger.disabled) return;
        if (dropdown.hidden) open();
        else close();
        trigger.focus({ preventScroll: true });
      });
      dropdown.addEventListener('click', event => {
        const choice = event.target instanceof Element ? event.target.closest('[role="option"]') : null;
        if (choice) choose(choice);
      });
      trigger.addEventListener('keydown', event => {
        if (trigger.disabled) return;
        if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
          event.preventDefault();
          if (dropdown.hidden) open(event.key === 'ArrowDown' ? 0 : choices.length - 1);
          else setActive((activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length);
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          if (dropdown.hidden) open();
          else if (activeIndex >= 0) choose(choices[activeIndex]);
        } else if (event.key === 'Home' && !dropdown.hidden) {
          event.preventDefault();
          setActive(0);
        } else if (event.key === 'End' && !dropdown.hidden) {
          event.preventDefault();
          setActive(choices.length - 1);
        } else if (event.key === 'Escape' && !dropdown.hidden) {
          event.preventDefault();
          close(true);
        } else if (event.key === 'Tab' && !dropdown.hidden) {
          close();
        }
      });

      return { picker, close, trigger };
    });
    const preferencesFrequencyFields = [...page.querySelectorAll('.preferences-frequency-field')];
    preferencesFrequencyFields.forEach(field => {
      const activity = field.closest('.preferences-activity');
      const picker = field.querySelector('.preferences-frequency-picker');
      const trigger = picker?.querySelector('.regional-format-trigger');
      const linkedSelect = picker?.querySelector('select.preferences-frequency-select');
      const channelInputs = [...(activity?.querySelectorAll('.preferences-checkbox-list input[type="checkbox"]') || [])];
      if (!picker || !trigger || !channelInputs.length) return;
      const pickerState = regionalFormatPickerStates.find(state => state?.picker === picker);
      function updateFrequencyAvailability() {
        const enabled = channelInputs.some(input => input.checked);
        trigger.disabled = !enabled;
        trigger.setAttribute('aria-disabled', String(!enabled));
        linkedSelect?.toggleAttribute('disabled', !enabled);
        field.classList.toggle('is-disabled', !enabled);
        if (!enabled) pickerState?.close();
      }
      channelInputs.forEach(input => input.addEventListener('change', updateFrequencyAvailability));
      updateFrequencyAvailability();
    });
    const regionalClockFormatInputs = [...page.querySelectorAll('input[name="regionalClockFormat"]')];
    const regionalAmPmTrigger = page.querySelector('#regionalAmPmDisplay');
    const regionalAmPmField = regionalAmPmTrigger?.closest('.regional-format-field');
    const regionalAmPmPickerState = regionalFormatPickerStates.find(state => state && state.trigger === regionalAmPmTrigger);
    function updateRegionalAmPmAvailability() {
      if (!regionalAmPmTrigger || !regionalAmPmField) return;
      const enabled = regionalClockFormatInputs.some(input => input.checked && input.value === '12-hour');
      regionalAmPmTrigger.disabled = !enabled;
      regionalAmPmTrigger.setAttribute('aria-disabled', String(!enabled));
      regionalAmPmField.classList.toggle('is-disabled', !enabled);
      regionalAmPmField.setAttribute('aria-disabled', String(!enabled));
      if (!enabled) regionalAmPmPickerState?.close();
    }
    regionalClockFormatInputs.forEach(input => input.addEventListener('change', () => {
      updateRegionalAmPmAvailability();
      saveDisplayFormatPreference();
    }));
    updateRegionalAmPmAvailability();
    document.addEventListener('keydown', () => {
      regionalFormatPickerStates.forEach(state => state && state.picker.classList.remove('is-pointer-interaction'));
    }, true);
    document.addEventListener('pointerdown', event => {
      regionalFormatPickerStates.forEach(state => {
        if (state && !state.picker.contains(event.target)) state.close();
      });
    });
    activate();
    window.addEventListener('storage', event => {
      if (event.key === THEME_STORAGE_KEY || event.key === null) {
        setThemePreference(resolveThemePreference(), false);
      }
    });
    if (darkPreference) {
      const syncSystemTheme = () => {
        if (resolveThemePreference() === 'system') setThemePreference('system', false);
      };
      if (darkPreference.addEventListener) darkPreference.addEventListener('change', syncSystemTheme);
      else if (darkPreference.addListener) darkPreference.addListener(syncSystemTheme);
    }
    ['pointerup', 'pointercancel'].forEach(type => {
      document.addEventListener(type, event => {
        languagePointerFocusPending = false;
        finishLanguageDrag(event.pointerId, type === 'pointerup', event);
      }, true);
    });
    window.addEventListener('blur', cancelLanguageDrag);
    window.addEventListener('pagehide', cancelLanguageDrag);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) cancelLanguageDrag();
    });
    document.addEventListener('keydown', event => {
      if (languageModal.classList.contains('open')) {
        if (event.isComposing || languageComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          if (!languageDropdown.hidden) closeLanguageOptions(true);
          else closeLanguage();
          return;
        }
        if (event.key === 'Tab') {
          if (!languageDropdown.hidden) closeLanguageOptions();
          const focusable = [...languageModal.querySelectorAll('button:not([disabled]), input:not([disabled])')];
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (first && event.shiftKey && (document.activeElement === first || !focusable.includes(document.activeElement))) {
            event.preventDefault();
            last.focus();
          } else if (first && !event.shiftKey && (document.activeElement === last || !focusable.includes(document.activeElement))) {
            event.preventDefault();
            first.focus();
          }
        }
        return;
      }
    });
    window.addEventListener('pagehide', event => {
      // A BFCache restore preserves the open dialog and its pending preview.
      suspendLanguageLoading(event.persisted);
    });
    window.addEventListener('pageshow', event => {
      if (event.persisted) {
        resumeLanguageLoading();
      }
    });

    return {
      activate,
      loadLanguagePreferences: loadAccountLanguagePreferences,
      getDisplayFormat() {
        return currentDisplayFormat() || window.CommunityDisplayFormat?.DEFAULT_DISPLAY_FORMAT || null;
      },
      getCommunitySyncState,
      deactivate() {
        suspendLanguageLoading();
        clearLanguageOptionPresses();
        closeLanguage(false);
      }
    };
  }

  window.AccountCentreLanguagePreferences = Object.freeze({ init });
})(window, document);
