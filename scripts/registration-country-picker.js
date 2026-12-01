/* Country-code picker: mirrors the complete searchable modal interaction used by settings.html. */
(() => {
  'use strict';

  const trigger = document.getElementById('verificationCountryTrigger');
  const select = document.getElementById('verificationCountrySelect');
  const flag = document.getElementById('verificationCountryFlag');
  const callingCode = document.getElementById('verificationCountryName');
  const modal = document.getElementById('verificationCountryModal');
  const dialog = modal && modal.querySelector('.country-dialog');
  const closeButton = document.getElementById('verificationCountryClose');
  const picker = document.getElementById('verificationCountryPicker');
  const selectCard = document.getElementById('verificationCountrySelectCard');
  const searchFlag = document.getElementById('verificationCountrySearchFlag');
  const search = document.getElementById('verificationCountrySearch');
  const dropdown = document.getElementById('verificationCountryDropdown');
  const options = document.getElementById('verificationCountryOptions');
  const noResults = document.getElementById('verificationCountryNoResults');
  const actions = modal && modal.querySelector('.country-actions');
  const confirmButton = document.getElementById('verificationCountryConfirm');

  if (!trigger || !select || !flag || !callingCode || !modal || !dialog || !closeButton || !picker || !selectCard || !searchFlag || !search || !dropdown || !options || !noResults || !actions || !confirmButton) return;

  const choices = [];
  const optionPresses = new Map();
  let draft = select.value || '+86';
  let activeChoice = null;
  let inputIsPreview = true;
  let composing = false;
  let suppressFocusOpen = false;
  let pointerFocusPending = false;
  let optionPointer = null;
  let returnFocus = null;
  let previousBodyOverflow = '';
  let dialogVersion = 0;
  let dialogLift = 0;
  let backgroundState = [];

  function isolateBackground() {
    backgroundState = [...document.body.children]
      .filter(element => element !== modal && element.tagName !== 'SCRIPT')
      .map(element => ({ element, inert: element.inert, ariaHidden: element.getAttribute('aria-hidden') }));
    backgroundState.forEach(({ element }) => {
      element.inert = true;
      element.setAttribute('aria-hidden', 'true');
    });
  }

  function restoreBackground() {
    backgroundState.forEach(({ element, inert, ariaHidden }) => {
      element.inert = inert;
      if (ariaHidden === null) element.removeAttribute('aria-hidden');
      else element.setAttribute('aria-hidden', ariaHidden);
    });
    backgroundState = [];
  }

  function optionForValue(value) {
    return [...select.options].find(option => option.value === value) || select.options[0] || null;
  }

  function labelForValue(value) {
    const option = optionForValue(value);
    return option ? option.textContent.trim() : 'China (+86)';
  }

  function syncSearchFlag(value) {
    const option = optionForValue(value);
    if (option) searchFlag.src = option.dataset.flagSrc || '';
  }

  function syncTrigger() {
    const option = optionForValue(select.value);
    if (!option) return;
    flag.src = option.dataset.flagSrc || '';
    callingCode.textContent = option.value;
    trigger.setAttribute('aria-label', `${option.textContent.trim()}. Open country and region selector.`);
    trigger.title = option.textContent.trim();
  }

  function updateSelectedChoices(value) {
    choices.forEach(choice => choice.setAttribute('aria-selected', String(choice.dataset.value === value)));
  }

  function createChoices() {
    options.replaceChildren();
    [...select.options].forEach((option, index) => {
      const label = option.textContent.trim();
      const parsed = label.match(/^(.*?)\s*\((\+\d+)\)$/);
      const name = parsed ? parsed[1].trim() : label;
      const code = option.value;
      const choice = document.createElement('div');
      choice.id = `verificationCountryOption${index + 1}`;
      choice.className = 'country-choice';
      choice.setAttribute('role', 'option');
      choice.setAttribute('aria-selected', String(option.value === select.value));
      choice.dataset.value = option.value;
      choice.dataset.locale = option.dataset.locale || '';
      choice.dataset.label = label;
      choice.dataset.search = `${name} ${code} ${option.dataset.locale || ''}`.toLocaleLowerCase();

      const nameGroup = document.createElement('span');
      nameGroup.className = 'country-choice-name';
      const countryFlag = document.createElement('img');
      countryFlag.className = 'country-choice-flag';
      countryFlag.src = option.dataset.flagSrc || '';
      countryFlag.alt = '';
      countryFlag.setAttribute('aria-hidden', 'true');
      const countryName = document.createElement('span');
      countryName.className = 'country-choice-text';
      countryName.textContent = name;
      const callingCodeText = document.createElement('span');
      callingCodeText.className = 'country-choice-code';
      callingCodeText.textContent = code;
      nameGroup.append(countryFlag, countryName, callingCodeText);

      const check = document.createElement('span');
      check.className = 'country-choice-check';
      check.setAttribute('aria-hidden', 'true');
      check.textContent = '✓';
      choice.append(nameGroup, check);
      options.append(choice);
      choices.push(choice);
    });
  }

  function setActiveChoice(choice) {
    activeChoice = choice || null;
    choices.forEach(item => item.classList.toggle('is-active', item === activeChoice));
    if (!activeChoice) {
      search.removeAttribute('aria-activedescendant');
      return;
    }
    search.setAttribute('aria-activedescendant', activeChoice.id);
    const item = activeChoice.getBoundingClientRect();
    const list = options.getBoundingClientRect();
    const style = window.getComputedStyle(options);
    const top = list.top + parseFloat(style.paddingTop || '0');
    const bottom = list.bottom - parseFloat(style.paddingBottom || '0');
    if (item.top < top) options.scrollTop += item.top - top;
    else if (item.bottom > bottom) options.scrollTop += item.bottom - bottom;
  }

  function fitDropdown(event) {
    if (event && event.type === 'resize') {
      dialogLift = 0;
      dialog.style.removeProperty('--country-dialog-lift');
    }
    if (dropdown.hidden || !modal.classList.contains('open')) return;
    const viewport = window.visualViewport;
    const topLimit = (viewport ? viewport.offsetTop : 0) + 12;
    const bottomLimit = (viewport ? viewport.offsetTop + viewport.height : window.innerHeight) - 12;
    options.style.maxHeight = '204px';
    const viewportChanged = event && (event.type === 'resize' || event.type === 'scroll');
    for (let pass = 0; pass < 3; pass += 1) {
      const dialogRect = dialog.getBoundingClientRect();
      const listRect = options.getBoundingClientRect();
      const dropdownRect = dropdown.getBoundingClientRect();
      const transform = window.getComputedStyle(dialog).transform;
      const actualY = transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42;
      const baseY = window.matchMedia('(max-height: 420px)').matches ? -8 : -30;
      const currentLift = baseY - actualY;
      const naturalTop = dialogRect.top + currentLift;
      const naturalBottom = Math.max(dialogRect.bottom, dropdownRect.bottom) + currentLift;
      const maxLift = Math.max(0, naturalTop - topLimit);
      const needed = Math.max(0, naturalBottom - bottomLimit);
      const overflow = Math.max(0, needed - maxLift);
      const nextHeight = Math.max(1, listRect.height - overflow);
      if (overflow) options.style.maxHeight = `${nextHeight}px`;
      dialogLift = Math.min(maxLift, viewportChanged ? needed : Math.max(dialogLift, needed));
      dialog.style.setProperty('--country-dialog-lift', `${dialogLift}px`);
      if (!overflow || nextHeight >= listRect.height || listRect.height <= 1) break;
    }
  }

  function filterChoices() {
    const query = inputIsPreview ? '' : search.value.trim().toLocaleLowerCase();
    choices.forEach(choice => {
      const searchable = `${choice.dataset.search} ${choice.textContent}`.toLocaleLowerCase();
      choice.hidden = Boolean(query) && !searchable.includes(query);
    });
    const visible = choices.filter(choice => !choice.hidden);
    noResults.hidden = visible.length > 0;
    fitDropdown();
    if (!visible.includes(activeChoice)) {
      setActiveChoice(visible.find(choice => choice.dataset.value === draft) || visible[0] || null);
    }
  }

  function openOptions() {
    if (!choices.length || !dropdown.hidden) return;
    const choice = choices.find(item => item.dataset.value === draft) || choices[0];
    search.readOnly = false;
    search.placeholder = labelForValue(draft);
    search.value = '';
    inputIsPreview = false;
    dropdown.hidden = false;
    picker.classList.add('is-open');
    search.setAttribute('aria-expanded', 'true');
    activeChoice = choice;
    filterChoices();
    setActiveChoice(activeChoice);
    window.setTimeout(fitDropdown, 240);
  }

  function closeOptions(restoreFocus = false) {
    clearOptionPresses();
    if (dropdown.hidden) return;
    dropdown.hidden = true;
    options.style.removeProperty('max-height');
    dialog.style.removeProperty('--country-dialog-lift');
    dialogLift = 0;
    picker.classList.remove('is-open');
    search.setAttribute('aria-expanded', 'false');
    search.removeAttribute('aria-activedescendant');
    search.readOnly = true;
    search.placeholder = '';
    search.value = labelForValue(draft);
    inputIsPreview = true;
    composing = false;
    optionPointer = null;
    choices.forEach(choice => {
      choice.hidden = false;
      choice.classList.remove('is-active');
    });
    noResults.hidden = true;
    activeChoice = null;
    if (restoreFocus && modal.classList.contains('open')) {
      suppressFocusOpen = true;
      search.focus({ preventScroll: true });
      suppressFocusOpen = false;
    }
  }

  function chooseChoice(choice, restoreSearchFocus = true) {
    if (!choice || choice.hidden) return;
    draft = choice.dataset.value;
    syncSearchFlag(draft);
    updateSelectedChoices(draft);
    search.value = labelForValue(draft);
    inputIsPreview = true;
    activeChoice = choice;
    filterChoices();
    setActiveChoice(choice);
    if (restoreSearchFocus && document.activeElement !== search) search.focus({ preventScroll: true });
  }

  function openModal() {
    if (modal.classList.contains('open')) return;
    dialogVersion += 1;
    returnFocus = document.activeElement;
    previousBodyOverflow = document.body.style.overflow;
    draft = select.value || '+86';
    syncSearchFlag(draft);
    updateSelectedChoices(draft);
    search.readOnly = true;
    search.placeholder = '';
    search.value = labelForValue(draft);
    inputIsPreview = true;
    closeOptions();
    modal.classList.add('open');
    dialogLift = 0;
    dialog.style.removeProperty('--country-dialog-lift');
    modal.setAttribute('aria-hidden', 'false');
    trigger.setAttribute('aria-expanded', 'true');
    document.body.style.overflow = 'hidden';
    isolateBackground();
    const version = dialogVersion;
    const focusClose = () => {
      if (version === dialogVersion && modal.classList.contains('open') && !modal.contains(document.activeElement)) {
        closeButton.focus({ preventScroll: true });
      }
    };
    requestAnimationFrame(() => requestAnimationFrame(focusClose));
    window.setTimeout(focusClose, 220);
  }

  function closeModal(restoreFocus = true) {
    if (!modal.classList.contains('open')) return;
    dialogVersion += 1;
    closeOptions();
    modal.classList.remove('open');
    dialog.style.removeProperty('--country-dialog-lift');
    dialogLift = 0;
    modal.setAttribute('aria-hidden', 'true');
    trigger.setAttribute('aria-expanded', 'false');
    document.body.style.overflow = previousBodyOverflow;
    restoreBackground();
    draft = select.value || '+86';
    syncSearchFlag(draft);
    updateSelectedChoices(draft);
    search.readOnly = true;
    search.placeholder = '';
    search.value = labelForValue(draft);
    inputIsPreview = true;
    if (restoreFocus && returnFocus && returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
  }

  function confirmSelection() {
    if (!dropdown.hidden && (!inputIsPreview || !activeChoice || activeChoice.hidden || activeChoice.dataset.value !== draft)) {
      chooseChoice(activeChoice);
      return;
    }
    if (!optionForValue(draft)) return;
    select.value = draft;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    syncTrigger();
    closeModal();
  }

  function prepareSearch() {
    if (!inputIsPreview) return;
    inputIsPreview = false;
    search.value = '';
  }

  function clearOptionPresses() {
    optionPresses.forEach(choice => choice.classList.remove('is-gray-pressed'));
    optionPresses.clear();
  }

  function keyboardVisible() {
    const viewport = window.visualViewport;
    return Boolean(viewport && window.innerHeight - viewport.height > 120 && document.activeElement === search);
  }

  createChoices();
  syncTrigger();
  syncSearchFlag(draft);
  updateSelectedChoices(draft);
  search.value = labelForValue(draft);
  search.readOnly = true;
  trigger.setAttribute('aria-expanded', 'false');
  modal.setAttribute('aria-hidden', 'true');

  trigger.addEventListener('click', openModal);
  closeButton.addEventListener('click', () => closeModal());
  confirmButton.addEventListener('click', confirmSelection);

  selectCard.addEventListener('pointerdown', event => {
    search.classList.remove('is-mobile-focus-hidden');
    if (event.target !== search || !dropdown.hidden) return;
    pointerFocusPending = true;
    if (event.pointerType !== 'mouse') search.readOnly = false;
  });
  selectCard.addEventListener('pointercancel', () => {
    pointerFocusPending = false;
    if (dropdown.hidden) search.readOnly = true;
  });
  search.addEventListener('focus', () => {
    search.classList.remove('is-mobile-focus-hidden');
    if (!pointerFocusPending && !suppressFocusOpen && modal.classList.contains('open')) openOptions();
  });
  selectCard.addEventListener('click', () => {
    pointerFocusPending = false;
    openOptions();
    search.focus({ preventScroll: true });
  });
  search.addEventListener('keydown', event => {
    search.classList.remove('is-mobile-focus-hidden');
    if (event.isComposing || composing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const wasClosed = dropdown.hidden;
      if (wasClosed) openOptions();
      const visible = choices.filter(choice => !choice.hidden);
      if (!wasClosed && visible.length) {
        const currentIndex = visible.indexOf(activeChoice);
        const nextIndex = Math.max(0, Math.min(visible.length - 1, currentIndex + (event.key === 'ArrowDown' ? 1 : -1)));
        setActiveChoice(visible[nextIndex]);
      }
    } else if (event.key === 'Enter' || event.keyCode === 13) {
      event.preventDefault();
      if (event.repeat) return;
      if (dropdown.hidden) openOptions();
      else if (inputIsPreview && activeChoice && !activeChoice.hidden && activeChoice.dataset.value === draft) confirmSelection();
      else chooseChoice(activeChoice);
    } else if (dropdown.hidden && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key.length === 1 || event.key === 'Backspace' || event.key === 'Delete')) {
      openOptions();
    }
  });
  search.addEventListener('pointerdown', () => { if (!dropdown.hidden) prepareSearch(); });
  search.addEventListener('beforeinput', prepareSearch);
  search.addEventListener('compositionstart', () => { prepareSearch(); composing = true; });
  search.addEventListener('compositionend', () => { composing = false; if (!dropdown.hidden) filterChoices(); });
  search.addEventListener('input', event => {
    inputIsPreview = false;
    if (!dropdown.hidden && !composing && !event.isComposing) filterChoices();
  });

  options.addEventListener('pointerdown', event => {
    const choice = event.target instanceof Element ? event.target.closest('[role="option"]') : null;
    if (!choice || !options.contains(choice)) return;
    if (event.button === 0) {
      optionPresses.set(event.pointerId, choice);
      choice.classList.add('is-gray-pressed');
    }
    const touch = event.pointerType === 'touch' || event.pointerType === 'pen';
    optionPointer = { touch, keepInputFocus: touch && document.activeElement === search && keyboardVisible() };
  });
  ['pointerup', 'pointercancel'].forEach(type => {
    document.addEventListener(type, event => {
      const choice = optionPresses.get(event.pointerId);
      if (!choice) return;
      optionPresses.delete(event.pointerId);
      if (![...optionPresses.values()].includes(choice)) choice.classList.remove('is-gray-pressed');
    }, { passive: true });
  });
  window.addEventListener('blur', clearOptionPresses);
  options.addEventListener('touchstart', event => {
    if (optionPointer || !(event.target instanceof Element) || !event.target.closest('[role="option"]')) return;
    optionPointer = { touch: true, keepInputFocus: document.activeElement === search && keyboardVisible() };
  }, { passive: true });
  options.addEventListener('pointercancel', () => { optionPointer = null; });
  options.addEventListener('touchcancel', () => { optionPointer = null; });
  options.addEventListener('mousedown', event => {
    if (optionPointer && optionPointer.keepInputFocus) event.preventDefault();
  });
  options.addEventListener('click', event => {
    const choice = event.target instanceof Element ? event.target.closest('[role="option"]') : null;
    if (!choice || !options.contains(choice)) return;
    const touch = optionPointer ? optionPointer.touch : event.pointerType === 'touch' || event.pointerType === 'pen';
    const virtualClick = !optionPointer && event.pointerType !== 'mouse' && !touch;
    const keepInputFocus = optionPointer && optionPointer.keepInputFocus;
    optionPointer = null;
    chooseChoice(choice, !touch && !virtualClick);
    if (touch && !keepInputFocus && document.activeElement === search) search.blur();
  });
  dropdown.addEventListener('click', event => {
    if (event.target instanceof Element && event.target.closest('[role="option"]')) return;
    search.blur();
    closeOptions();
  });

  ['pointerdown', 'touchstart'].forEach(type => {
    document.addEventListener(type, event => {
      const isTouch = type === 'touchstart' || event.pointerType === 'touch' || event.pointerType === 'pen';
      if (isTouch && modal.classList.contains('open') && document.activeElement === search && !keyboardVisible() && !selectCard.contains(event.target)) {
        search.classList.add('is-mobile-focus-hidden');
      }
    }, { capture: true, passive: true });
  });
  document.addEventListener('click', event => {
    if (!dropdown.hidden && !picker.contains(event.target) && !actions.contains(event.target)) {
      search.blur();
      closeOptions();
    }
  });
  modal.addEventListener('click', event => {
    if (event.target !== modal) return;
    if (!dropdown.hidden) {
      search.blur();
      closeOptions();
    } else closeModal();
  });
  dialog.addEventListener('transitionend', event => {
    if (event.target === dialog && event.propertyName === 'transform') fitDropdown();
  });
  window.addEventListener('resize', fitDropdown);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', fitDropdown);
    window.visualViewport.addEventListener('scroll', fitDropdown);
  }
  select.addEventListener('change', () => {
    syncTrigger();
    if (!modal.classList.contains('open')) {
      draft = select.value;
      updateSelectedChoices(draft);
      search.value = labelForValue(draft);
    }
  });

  document.addEventListener('keydown', event => {
    if (!modal.classList.contains('open')) return;
    if (event.isComposing || composing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!dropdown.hidden) closeOptions(true);
      else closeModal();
      return;
    }
    if (event.key === 'Tab') {
      if (!dropdown.hidden) closeOptions();
      const focusable = [...modal.querySelectorAll('button:not([disabled]), input:not([disabled])')];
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
  }, true);
})();
