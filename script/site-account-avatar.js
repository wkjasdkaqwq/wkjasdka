(function (window, document) {
  'use strict';

  const avatar = document.getElementById('siteAccountAvatar');
  if (!avatar) return;
  const avatarFallback = document.getElementById('siteAccountAvatarFallback');
  const avatarInitial = document.getElementById('siteAccountAvatarInitial');
  const accountMenuToggle = document.getElementById('siteAccountMenuToggle');

  const PROFILE_URL = 'https://liuyanlin.wkjasdka.net/api/wkjasdka-language-sync/preferences?includeAvatar=1';
  const SESSION_SYNC_STORAGE_KEY = 'specialgo-auth-session-sync';
  let requestVersion = 0;
  let sessionSyncChannel = null;

  function clearAvatar() {
    requestVersion += 1;
    avatar.onload = null;
    avatar.onerror = null;
    avatar.hidden = true;
    avatar.removeAttribute('src');
    if (avatarFallback) avatarFallback.hidden = true;
    if (accountMenuToggle) accountMenuToggle.hidden = true;
  }

  function setAvatarInitial(profile) {
    const initialText = typeof profile?.avatarInitial === 'string' ? profile.avatarInitial.trim() : '';
    if (avatarInitial) avatarInitial.textContent = Array.from(initialText)[0]?.toLocaleUpperCase() || 'S';
  }

  function showInitial(profile) {
    avatar.onload = null;
    avatar.onerror = null;
    avatar.hidden = true;
    avatar.removeAttribute('src');
    if (!avatarFallback) return;

    setAvatarInitial(profile);
    avatarFallback.hidden = false;
    if (accountMenuToggle) accountMenuToggle.hidden = false;
  }

  async function refreshAvatar() {
    const version = ++requestVersion;
    if (avatar.hidden && avatarFallback && avatarFallback.hidden) showInitial(null);
    try {
      if (window.WkjasdkaLanguageSync && window.WkjasdkaLanguageSync.ready) {
        await window.WkjasdkaLanguageSync.ready;
      }
      if (version !== requestVersion) return;
      const response = await window.fetch(PROFILE_URL, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: { Accept: 'application/json' }
      });
      if (version !== requestVersion) return;
      if (!response.ok) {
        if (response.status === 401 || response.status === 403 || response.status === 404) clearAvatar();
        return;
      }

      const profile = await response.json();
      if (version !== requestVersion) return;
      if (!profile || profile.success !== true || profile.connected !== true) {
        clearAvatar();
        return;
      }
      setAvatarInitial(profile);
      if (typeof profile.avatarUrl !== 'string' || !profile.avatarUrl.trim()) {
        showInitial(profile);
        return;
      }

      const imageUrl = new URL(profile.avatarUrl, window.location.href);
      if (imageUrl.protocol !== 'https:') {
        showInitial(profile);
        return;
      }

      avatar.onload = () => {
        if (version === requestVersion) {
          if (avatarFallback) avatarFallback.hidden = true;
          avatar.hidden = false;
          if (accountMenuToggle) accountMenuToggle.hidden = false;
        }
      };
      avatar.onerror = () => {
        if (version === requestVersion) showInitial(profile);
      };
      avatar.src = imageUrl.href;
    } catch (_) {
      // Preserve the silent initial fallback when a refresh fails temporarily.
    }
  }

  refreshAvatar();
  window.addEventListener('pageshow', refreshAvatar);
  window.addEventListener('focus', refreshAvatar);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') refreshAvatar();
  });
  window.addEventListener('storage', event => {
    if (event.key === SESSION_SYNC_STORAGE_KEY) refreshAvatar();
  });
  if ('BroadcastChannel' in window) {
    try {
      sessionSyncChannel = new window.BroadcastChannel('specialgo-auth-session');
      sessionSyncChannel.addEventListener('message', refreshAvatar);
    } catch (_) {
      sessionSyncChannel = null;
    }
  }
})(window, document);
