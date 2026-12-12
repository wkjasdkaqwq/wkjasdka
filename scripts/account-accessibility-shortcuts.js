(() => {
  const openButton = document.getElementById('accessibilityShortcutsOpen');
  const modal = document.getElementById('accessibilityShortcutsModal');
  const dialog = modal?.querySelector('.accessibility-shortcuts-dialog');
  const closeButton = document.getElementById('accessibilityShortcutsClose');
  if (!openButton || !modal || !dialog || !closeButton) return;

  const cards = [...modal.querySelectorAll('.accessibility-shortcut-card-button')];
  const keyboardKeys = [...modal.querySelectorAll('.accessibility-keyboard-key')];
  let returnFocus = null;
  let previousBodyOverflow = '';
  let pinnedCard = null;
  let hoveredCard = null;
  let focusedCard = null;

  function updateHighlights() {
    const isOpen = modal.classList.contains('open');
    const transientCard = isOpen ? (hoveredCard || focusedCard) : null;
    const primaryCard = isOpen ? (pinnedCard || transientCard) : null;
    const previewCard = pinnedCard && transientCard && transientCard !== pinnedCard ? transientCard : null;
    const primaryKeys = new Set(primaryCard ? primaryCard.dataset.keys.split(' ') : []);
    const previewKeys = new Set(previewCard ? previewCard.dataset.keys.split(' ') : []);

    dialog.classList.toggle('has-selected-shortcut', Boolean(isOpen && pinnedCard));
    cards.forEach(card => {
      const selected = isOpen && card === pinnedCard;
      card.classList.toggle('is-selected', selected);
      card.classList.toggle('is-active', isOpen && card === primaryCard);
      card.classList.toggle('is-preview', isOpen && card === previewCard);
      card.setAttribute('aria-pressed', String(selected));
    });
    keyboardKeys.forEach(key => {
      const keyName = key.dataset.key;
      const primary = primaryKeys.has(keyName);
      key.classList.toggle('is-highlighted', primary);
      key.classList.toggle('is-preview-highlighted', !primary && previewKeys.has(keyName));
    });
  }

  function openModal() {
    if (modal.classList.contains('open')) return;
    returnFocus = document.activeElement;
    previousBodyOverflow = document.body.style.overflow;
    pinnedCard = null;
    hoveredCard = null;
    focusedCard = null;
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    openButton.setAttribute('aria-expanded', 'true');
    document.body.style.overflow = 'hidden';
    updateHighlights();
    window.requestAnimationFrame(() => {
      if (modal.classList.contains('open')) closeButton.focus({ preventScroll: true });
    });
  }

  function closeModal(restoreFocus = true) {
    if (!modal.classList.contains('open')) return;
    pinnedCard = null;
    hoveredCard = null;
    focusedCard = null;
    updateHighlights();
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    openButton.setAttribute('aria-expanded', 'false');
    document.body.style.overflow = previousBodyOverflow;
    if (restoreFocus && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
  }

  openButton.setAttribute('aria-expanded', 'false');
  openButton.addEventListener('click', openModal);
  closeButton.addEventListener('click', () => closeModal());

  modal.addEventListener('click', event => {
    if (event.target.closest('.accessibility-shortcut-card-button')) return;
    pinnedCard = null;
    hoveredCard = null;
    focusedCard = null;
    updateHighlights();
    if (event.target === modal) closeModal();
  });

  cards.forEach(card => {
    card.setAttribute('aria-pressed', 'false');
    card.addEventListener('click', () => {
      pinnedCard = card;
      updateHighlights();
    });
    card.addEventListener('pointerenter', event => {
      if (event.pointerType === 'touch') return;
      hoveredCard = card;
      updateHighlights();
    });
    card.addEventListener('pointerleave', () => {
      if (hoveredCard === card) hoveredCard = null;
      updateHighlights();
    });
    card.addEventListener('focus', () => {
      focusedCard = card;
      updateHighlights();
    });
    card.addEventListener('blur', () => {
      if (focusedCard === card) focusedCard = null;
      updateHighlights();
    });
  });

  document.addEventListener('keydown', event => {
    if (!modal.classList.contains('open')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeModal();
      return;
    }
    if (event.key !== 'Tab') return;

    const focusable = [...modal.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const activeIsInside = focusable.includes(document.activeElement);
    if (event.shiftKey && (document.activeElement === first || !activeIsInside)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !activeIsInside)) {
      event.preventDefault();
      first.focus();
    }
  });
})();
