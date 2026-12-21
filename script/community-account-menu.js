(function (window, document) {
  'use strict';

  const toggle = document.getElementById('siteAccountMenuToggle');
  const menu = document.getElementById('siteAccountMenu');
  if (!toggle || !menu) return;

  let closeTimer = null;
  function closeMenu({ restoreFocus = false } = {}) {
    if (closeTimer !== null) {
      window.clearTimeout(closeTimer);
      closeTimer = null;
    }
    toggle.setAttribute('aria-expanded', 'false');
    menu.classList.remove('is-open');
    closeTimer = window.setTimeout(() => {
      menu.hidden = true;
      closeTimer = null;
    }, (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) ? 0 : 180);
    if (restoreFocus) toggle.focus();
  }

  function openMenu() {
    if (closeTimer !== null) {
      window.clearTimeout(closeTimer);
      closeTimer = null;
    }
    menu.hidden = false;
    window.requestAnimationFrame(() => menu.classList.add('is-open'));
    toggle.setAttribute('aria-expanded', 'true');
  }

  toggle.addEventListener('click', () => {
    if (toggle.getAttribute('aria-expanded') === 'true') closeMenu();
    else openMenu();
  });
  document.addEventListener('pointerdown', event => {
    if (toggle.getAttribute('aria-expanded') === 'true' && !menu.contains(event.target) && !toggle.contains(event.target)) closeMenu();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
      event.preventDefault();
      closeMenu({ restoreFocus: true });
    }
  });
  menu.addEventListener('click', event => {
    if (event.target.closest('a')) closeMenu();
  });
})(window, document);
