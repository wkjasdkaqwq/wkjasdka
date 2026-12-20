const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const format = require('../community-display-format');

const source = fs.readFileSync(path.join(__dirname, '../community-profile-refresh.js'), 'utf8');
const wait = () => new Promise(resolve => setImmediate(resolve));
async function settle() { for (let i = 0; i < 8; i += 1) await wait(); }
function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}
function eventTarget() {
    const listeners = new Map();
    return {
        addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
        dispatchEvent(event) { for (const fn of listeners.get(event.type) || []) fn(event); }
    };
}
function createHarness() {
    const document = Object.assign(eventTarget(), { hidden: false });
    const events = [];
    const calls = [];
    const snapshot = { success: true, preferredLocale: 'en', appearancePreference: 'system', displayFormat: null, profileHandle: 'alice', profileVersion: 'v1' };
    const profile = { success: true, isOwnProfile: true, username: 'alice', handle: 'alice', nickname: 'Alice', gender: 'female', birthDate: '1990-01-01', avatarPresent: true, avatarUrl: 'https://avatar.test/a' };
    let fetchImpl = async url => url.endsWith('/profile-preferences') ? { ...snapshot } : { ...profile };
    let now = 1_000_000;
    const window = Object.assign(eventTarget(), {
        CommunityDisplayFormat: format,
        communityDisplayFormatSnapshot: null,
        SiteI18n: {
            locale: 'en',
            async setLocale(locale, options) { events.push({ type: 'locale', locale, options }); this.locale = locale; }
        },
        CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
        setInterval(fn, ms) { this.interval = { fn, ms }; return 1; },
        setTimeout() { return 1; }, clearTimeout() {}
    });
    const dispatch = window.dispatchEvent.bind(window);
    window.dispatchEvent = event => { events.push(event); dispatch(event); };
    const fetch = async (url, options) => {
        calls.push({ url, options });
        const data = await fetchImpl(url);
        if (data instanceof Error) throw data;
        return { ok: true, json: async () => data };
    };
    vm.runInNewContext(source, { window, document, fetch, AbortController, Set, JSON, encodeURIComponent, Date: { now: () => now } });
    return { window, document, events, calls, snapshot, profile, setFetch(fn) { fetchImpl = fn; }, advance(ms) { now += ms; } };
}

test('refreshes only the authorized Community snapshot on start, focus, visibility and a bounded foreground interval', async () => {
    const h = createHarness();
    h.window.dispatchEvent({ type: 'site:languagechange' });
    await settle();
    assert.equal(h.window.interval.ms, 15000);
    assert.equal(h.calls.length, 2);
    assert.equal(h.events.filter(e => e.type === 'community:profile-snapshot-change').length, 1);
    assert.deepEqual(h.calls.map(c => c.url), ['/community-api/posts/profile-preferences', '/community-api/posts/profile/alice']);
    assert.ok(h.calls.every(c => c.options.cache === 'no-store' && c.options.credentials === 'same-origin'));
    h.snapshot.profileVersion = 'v2';
    h.snapshot.preferredLocale = 'zh-CN';
    h.snapshot.appearancePreference = 'dark';
    h.snapshot.displayFormat = { ...format.DEFAULT_DISPLAY_FORMAT, dateOrder: 'DMY' };
    h.profile.nickname = 'Updated';
    h.profile.avatarPresent = false;
    h.profile.avatarUrl = null;
    h.window.dispatchEvent({ type: 'focus' });
    await settle();
    assert.equal(h.events.filter(e => e.type === 'community:profile-snapshot-change').at(-1).detail.nickname, 'Updated');
    assert.equal(h.events.filter(e => e.type === 'community:profile-snapshot-change').at(-1).detail.avatarUrl, null);
    assert.equal(h.events.filter(e => e.type === 'wkjasdka:theme-preference-change').at(-1).detail.preference, 'dark');
    assert.equal(h.events.filter(e => e.type === 'locale').at(-1).locale, 'zh-CN');
    assert.equal(h.events.filter(e => e.type === 'locale').at(-1).options.persist, false);
    assert.equal(h.events.filter(e => e.type === 'community:display-format-change').at(-1).detail.displayFormat.dateOrder, 'DMY');
    const count = h.calls.length;
    h.document.hidden = true;
    h.window.interval.fn();
    await settle();
    assert.equal(h.calls.length, count);
    h.document.hidden = false;
    h.document.dispatchEvent({ type: 'visibilitychange' });
    await settle();
    assert.equal(h.calls.length, count + 1, 'unchanged versions do not re-fetch or re-sign the profile avatar');
    assert.ok(h.calls.every(c => !c.url.includes('specialgo')));
});

test('renews an unchanged signed avatar before expiry after a long stay', async () => {
    const h = createHarness();
    h.window.dispatchEvent({ type: 'site:languagechange' });
    await settle();
    h.advance(10 * 60 * 1000);
    h.profile.avatarUrl = 'https://avatar.test/a?new-signature';
    h.window.dispatchEvent({ type: 'pageshow' });
    await settle();
    const updates = h.events.filter(event => event.type === 'community:profile-snapshot-change');
    assert.equal(updates.length, 2);
    assert.equal(updates[1].detail.avatarUrl, 'https://avatar.test/a?new-signature');
});

test('serializes checks and rechecks after focus during an older in-flight request', async () => {
    const h = createHarness();
    const first = deferred();
    let requestCount = 0;
    h.setFetch(async url => {
        if (url.endsWith('/profile-preferences')) {
            requestCount += 1;
            return requestCount === 1 ? first.promise : { ...h.snapshot, profileVersion: 'new' };
        }
        return { ...h.profile, nickname: requestCount === 1 ? 'Old' : 'New' };
    });
    h.window.dispatchEvent({ type: 'site:languagechange' });
    h.window.dispatchEvent({ type: 'focus' });
    h.window.dispatchEvent({ type: 'pageshow' });
    assert.equal(requestCount, 1);
    first.resolve({ ...h.snapshot, profileVersion: 'old' });
    await settle();
    assert.equal(requestCount, 2);
    assert.deepEqual(h.events.filter(e => e.type === 'community:profile-snapshot-change').map(e => e.detail.nickname), ['Old', 'New']);
});

test('network errors and temporarily unavailable signed avatars are retried without replacing a good snapshot', async () => {
    const h = createHarness();
    let failures = 1;
    h.setFetch(async url => {
        if (failures > 0) { failures -= 1; throw new Error('offline'); }
        if (url.endsWith('/profile-preferences')) return { ...h.snapshot };
        return { ...h.profile };
    });
    h.window.dispatchEvent({ type: 'site:languagechange' });
    await settle();
    assert.equal(h.events.filter(e => e.type === 'community:profile-snapshot-change').length, 0);
    h.window.dispatchEvent({ type: 'pageshow' });
    await settle();
    assert.equal(h.events.filter(e => e.type === 'community:profile-snapshot-change').length, 1);
    h.snapshot.profileVersion = 'v2';
    h.profile.avatarUrl = null;
    h.window.interval.fn();
    await settle();
    assert.equal(h.events.filter(e => e.type === 'community:profile-snapshot-change').length, 1);
    h.profile.avatarUrl = 'https://avatar.test/new';
    h.window.interval.fn();
    await settle();
    assert.equal(h.events.filter(e => e.type === 'community:profile-snapshot-change').length, 2);
});

test('a failed language load does not block profile updates and is retried', async () => {
    const h = createHarness();
    h.snapshot.preferredLocale = 'fr';
    let attempts = 0;
    h.window.SiteI18n.setLocale = async function (locale) {
        attempts += 1;
        if (attempts === 1) throw new Error('dictionary unavailable');
        this.locale = locale;
    };
    h.window.dispatchEvent({ type: 'site:languagechange' });
    await settle();
    assert.equal(h.events.filter(e => e.type === 'community:profile-snapshot-change').length, 1);
    assert.equal(h.window.SiteI18n.locale, 'en');
    h.window.interval.fn();
    await settle();
    assert.equal(h.window.SiteI18n.locale, 'fr');
    assert.equal(attempts, 2);
});
