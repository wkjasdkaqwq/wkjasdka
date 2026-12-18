const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const scriptPath = path.join(__dirname, '..', 'community-home-feed-footer.js');
const feedScript = fs.readFileSync(scriptPath, 'utf8');
const homePath = path.join(__dirname, '..', '..', 'community.html');
const homeHtml = fs.readFileSync(homePath, 'utf8');
// Execute the actual inline handler together with the feed script, in document
// order. Do not duplicate the implementation in the test harness.
const logoScript = [...homeHtml.matchAll(/<script>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1])
    .find(script => script.includes("const logoLink = document.getElementById('communityLogoLink')")
        && script.includes('function playSoftRefreshAnimation'));

// A deliberately small DOM for the APIs used by this script. The production
// script runs unmodified: navigation is driven by bubbled clicks and popstate,
// and the assertions read the rendered cards rather than private variables.
class EventTarget {
    constructor() { this.listeners = new Map(); }
    addEventListener(type, listener, options = {}) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push({ listener, once: Boolean(options && options.once) });
    }
    removeEventListener(type, listener) {
        this.listeners.set(type, (this.listeners.get(type) || []).filter(entry => entry.listener !== listener));
    }
    dispatchEvent(event) {
        event.target = this;
        event.defaultPrevented = false;
        event.preventDefault = () => { event.defaultPrevented = true; };
        const path = [];
        for (let node = this; node; node = event.bubbles ? node.parentNode : null) path.push(node);
        for (const node of path) {
            event.currentTarget = node;
            for (const entry of [...(node.listeners.get(event.type) || [])]) {
                if (entry.once) node.removeEventListener(event.type, entry.listener);
                entry.listener.call(node, event);
            }
        }
        return !event.defaultPrevented;
    }
}

class Element extends EventTarget {
    constructor(tagName, ownerDocument) {
        super();
        this.tagName = tagName.toUpperCase();
        this.ownerDocument = ownerDocument;
        this.parentNode = null;
        this.children = [];
        this._textContent = '';
        this.className = '';
        this.dataset = {};
        this.attributes = new Map();
        this.style = {};
        this.value = '';
        this.scrollTop = 0;
        this.hidden = false;
        this.classList = {
            contains: name => this.className.split(/\s+/).includes(name),
            add: (...names) => this.setClasses(names, true),
            remove: (...names) => this.setClasses(names, false),
            toggle: (name, force) => {
                const enabled = force === undefined ? !this.classList.contains(name) : Boolean(force);
                this.setClasses([name], enabled);
                return enabled;
            }
        };
    }
    setClasses(names, enabled) {
        const classes = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const name of names) enabled ? classes.add(name) : classes.delete(name);
        this.className = [...classes].join(' ');
    }
    get parentElement() { return this.parentNode instanceof Element ? this.parentNode : null; }
    get childNodes() { return this.children; }
    get isConnected() { return this.ownerDocument.documentElement.contains(this); }
    get textContent() { return this._textContent + this.children.map(child => child.textContent).join(''); }
    set textContent(value) {
        for (const child of this.children) child.parentNode = null;
        this.children = [];
        this._textContent = String(value ?? '');
    }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    removeAttribute(name) { this.attributes.delete(name); }
    append(...children) {
        for (const child of children) {
            if (child.parentNode) child.remove();
            child.parentNode = this;
            this.children.push(child);
        }
    }
    replaceChildren(...children) {
        for (const child of this.children) child.parentNode = null;
        this.children = [];
        this._textContent = '';
        this.append(...children);
    }
    remove() {
        if (!this.parentNode) return;
        this.parentNode.children = this.parentNode.children.filter(child => child !== this);
        this.parentNode = null;
    }
    scrollIntoView(options) { this.scrollIntoViewOptions = options; }
    matches(selector) {
        if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
        const action = selector.match(/^\[data-post-action="([^"]+)"\]$/);
        if (action) return this.dataset.postAction === action[1];
        if (/^[a-z][a-z0-9-]*$/i.test(selector)) return this.tagName === selector.toUpperCase();
        throw new Error(`Unsupported test DOM selector: ${selector}`);
    }
    querySelectorAll(selector) {
        const found = [];
        const visit = node => {
            for (const child of node.children) {
                if (child.matches(selector)) found.push(child);
                visit(child);
            }
        };
        visit(this);
        return found;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    closest(selector) {
        for (let node = this; node instanceof Element; node = node.parentElement) {
            if (node.matches(selector)) return node;
        }
        return null;
    }
    contains(other) {
        for (let node = other; node; node = node.parentNode) if (node === this) return true;
        return false;
    }
    focus() { this.ownerDocument.activeElement = this; }
    click() { return this.dispatchEvent({ type: 'click', bubbles: true, button: 0 }); }
}

class Document extends EventTarget {
    constructor() {
        super();
        this.elements = new Map();
        this.documentElement = this.createElement('html');
        this.documentElement.lang = 'en';
        this.documentElement.parentNode = this;
        this.body = this.createElement('body');
        this.documentElement.append(this.body);
        this.activeElement = this.body;
        this.visibilityState = 'visible';
    }
    createElement(tag) { return new Element(tag, this); }
    getElementById(id) { return this.elements.get(id) || null; }
    querySelectorAll(selector) { return this.documentElement.querySelectorAll(selector); }
    querySelector(selector) { return this.documentElement.querySelector(selector); }
    add(id, parent = this.body, tag = 'div', className = '') {
        const element = this.createElement(tag);
        element.id = id;
        element.className = className;
        this.elements.set(id, element);
        parent.append(element);
        return element;
    }
}

const post = (id, content) => ({
    id, content, author: 'A community member', username: 'author',
    createdAt: '2026-12-01T12:00:00Z', likeCount: 0, dislikeCount: 0,
    commentCount: 0, viewCount: 0
});
const feed = [
    post('11111111-1111-4111-8111-111111111111', 'First'),
    post('22222222-2222-4222-8222-222222222222', 'Second'),
    post('33333333-3333-4333-8333-333333333333', 'Third')
];
const outsidePost = post('44444444-4444-4444-8444-444444444444', 'Deep-linked post');
const feedIds = feed.map(item => item.id);

function createHarness(initialUrl = 'https://example.test/community', options = {}) {
    const document = new Document();
    const images = [];
    const createElement = document.createElement.bind(document);
    document.createElement = tag => {
        const element = createElement(tag);
        if (String(tag).toLowerCase() === 'img') images.push(element);
        return element;
    };
    const logo = document.add('communityLogoLink', document.body, 'a');
    logo.setAttribute('href', '/community');
    const logoImage = document.add('communityLogoImage', logo, 'img');
    const loading = document.add('loadingScreen', document.body);
    loading.style.display = options.loadingVisible ? 'flex' : 'none';
    const loadingLogo = document.add('loadingLogo', loading, 'img');
    const main = document.add('mainContent', document.body, 'main');
    const form = document.add('communityPostForm', main, 'form');
    document.add('communityPostContent', form, 'textarea');
    document.add('communityComposeOpen', main, 'button');
    const composer = document.add('communityPostDialog', main);
    document.add('composerDialog', composer, 'section', 'language-dialog');
    for (const id of [
        'communityComposeClose', 'communityHideConfirmDialog', 'communityHideConfirmHeading',
        'communityHideConfirmDescription', 'communityHideConfirmClose', 'communityHideConfirmCancel',
        'communityHideConfirmSubmit', 'communityHideConfirmStatus', 'communityDeleteConfirmDialog',
        'communityDeleteConfirmClose', 'communityDeleteConfirmCancel', 'communityDeleteConfirmSubmit',
        'communityDeleteConfirmStatus', 'communityPostSubmit', 'communityPostStatus',
        'communityPostStatusMessage', 'communityPostRegistrationLink', 'communityPostDialogStatus',
        'communityPostsStatus', 'communityPostsStatusMessage',
        'communityPostsRegistrationLink'
    ]) document.add(id, main);
    document.add('communityViewerAvatar', main, 'a', 'community-home-avatar community-home-compose-avatar community-home-post-avatar-link');
    const detail = document.add('communityPostDetail', main, 'section');
    detail.hidden = true;
    const back = document.add('communityPostDetailBack', detail, 'a');
    document.add('communityPostDetailStatus', detail, 'p');
    const detailContent = document.add('communityPostDetailContent', detail);
    const commentsSection = document.add('communityPostCommentsSection', detail, 'section');
    commentsSection.hidden = true;
    document.add('communityCommentsHeading', commentsSection, 'h3');
    document.add('communityCommentsPanel', commentsSection);
    const postsElement = document.add('communityPosts', main);

    const window = new EventTarget();
    const navigations = [];
    const makeLocation = url => {
        const location = new URL(url);
        location.reload = () => navigations.push({ type: 'reload', url: location.href });
        location.assign = destination => navigations.push({ type: 'assign', url: destination });
        return location;
    };
    window.location = makeLocation(initialUrl);
    window.top = window.self = window;
    window.SiteI18n = { locale: 'en' };
    window.scrollX = 0;
    window.scrollY = 0;
    const scrollCalls = [];
    window.scrollTo = (x, y) => {
        scrollCalls.push({ target: 'window', args: [x, y] });
        if (typeof x === 'object') {
            if (x.left !== undefined) window.scrollX = x.left;
            if (x.top !== undefined) window.scrollY = x.top;
        } else {
            window.scrollX = x;
            window.scrollY = y;
        }
    };
    main.scrollTo = position => {
        scrollCalls.push({ target: 'main', args: [position] });
        if (position.top !== undefined) main.scrollTop = position.top;
    };
    window.matchMedia = () => ({ matches: Boolean(options.reducedMotion) });
    window.getSelection = () => ({ isCollapsed: true });
    window.requestAnimationFrame = callback => queueMicrotask(callback);
    // Deterministic animation fallback timers: the tests choose when to run
    // them, so a delayed reload cannot slip past a synchronous assertion.
    const timers = new Map();
    let timerId = 0;
    window.setTimeout = (callback, delay) => {
        const id = ++timerId;
        timers.set(id, { callback, delay });
        return id;
    };
    window.clearTimeout = id => timers.delete(id);
    const runTimers = () => {
        let count = 0;
        while (timers.size) {
            assert.ok(++count < 100, 'unexpected runaway timers');
            const [id, timer] = timers.entries().next().value;
            timers.delete(id);
            timer.callback();
        }
    };
    const entries = options.historyEntries
        ? options.historyEntries.map(entry => ({ url: entry.url, state: entry.state || null }))
        : [{ url: window.location.href, state: null }];
    let historyIndex = entries.length - 1;
    window.location = makeLocation(entries[historyIndex].url);
    const historyCalls = [];
    window.history = {
        get state() { return entries[historyIndex].state; },
        pushState(state, _unused, url) {
            historyCalls.push('pushState');
            entries.splice(historyIndex + 1);
            entries.push({ state, url: new URL(url, window.location.href).href });
            historyIndex += 1;
            window.location = makeLocation(entries[historyIndex].url);
        },
        replaceState(state, _unused, url) {
            historyCalls.push('replaceState');
            entries[historyIndex] = { state, url: new URL(url, window.location.href).href };
            window.location = makeLocation(entries[historyIndex].url);
        },
        back() {
            historyCalls.push('back');
            if (historyIndex === 0) throw new Error('No previous history entry');
            historyIndex -= 1;
            window.location = makeLocation(entries[historyIndex].url);
            queueMicrotask(() => window.dispatchEvent({ type: 'popstate', bubbles: false }));
        },
        forward() {
            historyCalls.push('forward');
            if (historyIndex >= entries.length - 1) throw new Error('No next history entry');
            historyIndex += 1;
            window.location = makeLocation(entries[historyIndex].url);
            queueMicrotask(() => window.dispatchEvent({ type: 'popstate', bubbles: false }));
        }
    };

    const requests = [];
    const pendingProfileResponses = [];
    const viewerAvatarUrl = options.viewerAvatarUrl || null;
    const fetch = async (input, requestOptions = {}) => {
        const url = new URL(input, window.location.origin);
        requests.push({ path: url.pathname, method: requestOptions.method || 'GET' });
        let data;
        if (url.pathname.startsWith('/community-api/posts/profile/') && requestOptions.method === 'GET') {
            data = {
                success: true,
                username: 'author',
                nickname: 'A community member',
                description: '',
                avatarUrl: 'https://example.test/profile-avatar.webp',
                ...options.profileResponse
            };
            if (options.deferProfileResponses) {
                data = await new Promise(resolve => pendingProfileResponses.push(resolve));
            }
        } else if (url.pathname === '/community-api/posts' && requestOptions.method === 'GET') {
            data = {
                success: true,
                posts: structuredClone(options.feedPosts || feed),
                viewer: { username: 'viewer', avatarUrl: viewerAvatarUrl },
                nextCursor: null
            };
        } else if (/^\/community-api\/posts\/[0-9a-f-]+\/comments$/.test(url.pathname) && requestOptions.method === 'GET') {
            data = { success: true, comments: [], hasMore: false, commentCount: 0 };
        } else if (url.pathname === `/community-api/posts/${outsidePost.id}` && requestOptions.method === 'GET') {
            if (deferredDetail) await deferredDetail.promise;
            data = { success: true, post: structuredClone(options.outsidePost || outsidePost) };
        } else {
            throw new Error(`Unexpected request: ${requestOptions.method} ${url.pathname}`);
        }
        return { ok: true, status: 200, async json() { return data; } };
    };
    let resolveDetail;
    const deferredDetail = options.deferDetail ? { promise: new Promise(resolve => { resolveDetail = resolve; }) } : null;
    const context = vm.createContext({ window, document, Element, URL, fetch, navigator: {} });
    vm.runInContext(feedScript, context, { filename: scriptPath });
    if (options.withLogo) {
        assert.ok(logoScript, 'expected the Community homepage Logo inline script');
        vm.runInContext(logoScript, context, { filename: `${homePath}:logo-inline` });
    }
    const cardIds = container => container.querySelectorAll('.community-home-post').map(card => card.dataset.postId);
    return {
        window, document, main, logo, logoImage, loading, loadingLogo, detail, back, postsElement, commentsSection,
        viewerAvatar: document.getElementById('communityViewerAvatar'), images, historyEntries: entries,
        requests, navigations, scrollCalls, historyCalls, timers, runTimers, resolveDetail, pendingProfileResponses,
        feedIds: () => cardIds(postsElement), detailIds: () => cardIds(detailContent)
    };
}

async function waitFor(predicate, message) {
    for (let attempt = 0; attempt < 30; attempt += 1) {
        if (predicate()) return;
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail(message);
}

async function createReloadedProfileHarness(options = {}) {
    const feedUrl = 'https://example.test/community?tab=feed';
    const viewerAvatarUrl = 'https://example.test/viewer-avatar.webp';
    const beforeRefresh = createHarness(feedUrl, { viewerAvatarUrl });
    await waitFor(() => beforeRefresh.feedIds().length === feed.length, 'initial feed did not load before profile navigation');
    const profileLink = beforeRefresh.postsElement.querySelectorAll('.community-home-post-avatar-link')[0];
    assert.ok(profileLink, 'expected a feed avatar link to a profile');
    profileLink.click();
    const profileUrl = beforeRefresh.window.location.href;
    assert.equal(new URL(profileUrl).pathname, '/community/profile/@author');
    const historyEntries = beforeRefresh.historyEntries.map(entry => ({
        url: entry.url,
        state: entry.state ? structuredClone(entry.state) : null
    }));

    const afterRefresh = createHarness(profileUrl, {
        historyEntries,
        viewerAvatarUrl,
        withLogo: options.withLogo === true
    });
    await waitFor(
        () => afterRefresh.requests.some(request => request.path === '/community-api/posts/profile/author'),
        'refreshed profile did not load its profile data'
    );
    assert.deepEqual(afterRefresh.feedIds(), [], 'a direct profile refresh should not render hidden feed posts yet');
    return afterRefresh;
}

function assertReturnedFeedAndAvatar(harness) {
    assert.equal(new URL(harness.window.location.href).pathname, '/community');
    assert.equal(new URL(harness.window.location.href).searchParams.get('tab'), 'feed');
    assert.deepEqual(harness.feedIds(), feedIds);
    const avatar = harness.images.find(image => image.src === 'https://example.test/viewer-avatar.webp');
    assert.ok(avatar, 'the returned feed should request the viewer avatar image');
    avatar.dispatchEvent({ type: 'load' });
    assert.equal(harness.viewerAvatar.children[0], avatar, 'the loaded viewer avatar should replace its placeholder');
}

function clickPost(harness, id) {
    const content = harness.postsElement.querySelectorAll('.community-home-post-open')
        .find(element => element.dataset.postId === id);
    assert.ok(content, `expected a clickable feed post ${id}`);
    assert.equal(content.click(), false, 'the script should intercept the click');
}

function clickComment(harness, id) {
    const card = harness.postsElement.querySelectorAll('.community-home-post')
        .find(element => element.dataset.postId === id);
    assert.ok(card, `expected a feed post ${id}`);
    const button = card.querySelector('[data-post-action="comment"]');
    assert.ok(button, 'expected the post comment action');
    button.click();
}

function assertOnlyRequests(harness, expectedPaths) {
    assert.deepEqual(harness.requests.map(request => `${request.method} ${request.path}`), expectedPaths);
}

const listRequest = 'GET /community-api/posts';

test('profile navigation immediately reuses the author nickname and handle from the loaded feed', async () => {
    const harness = createHarness('https://example.test/community?tab=feed');
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load before opening profile');
    const profileLink = harness.postsElement.querySelectorAll('.community-home-post-avatar-link')[0];
    assert.ok(profileLink, 'expected a feed avatar link to a profile');
    assert.equal(profileLink.click(), false, 'profile navigation should be handled in-page');

    const name = harness.main.querySelector('.community-profile-name');
    const handle = harness.main.querySelector('.community-profile-username');
    assert.ok(name && handle, 'profile identity should render');
    assert.equal(name.textContent, 'A community member', 'cached feed nickname should be shown immediately');
    assert.equal(name.hidden, false);
    assert.equal(handle.textContent, '@author', 'the username should remain in the handle row');
    await waitFor(() => name.textContent === 'A community member', 'profile response did not preserve the nickname');
    assertOnlyRequests(harness, [listRequest, 'GET /community-api/posts/profile/author']);
});

test('a refreshed profile hides the username placeholder until profile nickname data is available', async () => {
    const harness = createHarness('https://example.test/community/profile/@author');
    const name = harness.main.querySelector('.community-profile-name');
    const handle = harness.main.querySelector('.community-profile-username');
    assert.ok(name && handle, 'direct profile route should render its identity layout');
    assert.equal(name.textContent, '', 'do not flash the username as a temporary nickname');
    assert.equal(name.hidden, true);
    assert.equal(handle.textContent, '@author');
    await waitFor(() => name.textContent === 'A community member' && !name.hidden, 'profile nickname did not appear');
    assertOnlyRequests(harness, ['GET /community-api/posts/profile/author']);
});

test('the displayed feed avatar is the same image in the profile and restored on return even if its signature changes', async () => {
    const feedUrl = 'https://avatar.test/avatars/1/photo.webp?X-Amz-Signature=old';
    const profileUrl = 'https://avatar.test/avatars/1/photo.webp?X-Amz-Signature=new';
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: feed.map(item => ({ ...item, avatarUrl: feedUrl })),
        profileResponse: { avatarUrl: profileUrl, description: 'Profile loaded' }
    });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const link = harness.postsElement.querySelectorAll('.community-home-post-avatar-link')[0];
    const sourceAvatar = link.querySelector('.community-home-avatar');
    const image = harness.images.find(item => item.src === feedUrl);
    assert.ok(image, 'feed should request its avatar');
    image.dispatchEvent({ type: 'load' });
    assert.equal(sourceAvatar.querySelector('img'), image);
    const originalRequests = harness.images.filter(item => item.src === feedUrl || item.src === profileUrl).length;
    link.click();
    const profileAvatar = harness.main.querySelector('.community-profile-avatar');
    assert.equal(profileAvatar.querySelector('img'), image, 'the already rendered image must be moved, not recreated');
    assert.equal(harness.main.querySelector('.community-profile-name').textContent, 'A community member');
    await waitFor(() => harness.main.querySelector('.community-profile-description')?.textContent === 'Profile loaded', 'profile response did not arrive');
    assert.equal(profileAvatar.querySelector('img'), image, 'new signature for same avatar must not reset the image');
    assert.equal(harness.images.filter(item => item.src === feedUrl || item.src === profileUrl).length, originalRequests, 'do not request the same avatar again');
    harness.window.history.back();
    await waitFor(() => harness.window.location.pathname === '/community' && sourceAvatar.isConnected, 'feed did not return');
    assert.equal(sourceAvatar.querySelector('img'), image, 'the original image should be restored to the feed');
    harness.window.history.forward();
    await waitFor(() => Boolean(harness.main.querySelector('.community-profile-avatar')), 'history forward did not reopen profile');
    assert.equal(harness.main.querySelector('.community-profile-avatar').querySelector('img'), image, 'history forward should also reuse the image');
    assert.equal(harness.main.querySelector('.community-profile-name').textContent, 'A community member');
});

test('when the actual avatar changes, the existing image remains until the new one has loaded', async () => {
    const oldUrl = 'https://avatar.test/avatars/1/old.webp?X-Amz-Signature=old';
    const newUrl = 'https://avatar.test/avatars/1/new.webp?X-Amz-Signature=new';
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: feed.map(item => ({ ...item, avatarUrl: oldUrl })),
        profileResponse: { avatarUrl: newUrl, description: 'Profile loaded' }
    });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const link = harness.postsElement.querySelectorAll('.community-home-post-avatar-link')[0];
    const image = harness.images.find(item => item.src === oldUrl);
    image.dispatchEvent({ type: 'load' });
    link.click();
    const profileAvatar = harness.main.querySelector('.community-profile-avatar');
    await waitFor(() => harness.main.querySelector('.community-profile-description')?.textContent === 'Profile loaded', 'profile response did not arrive');
    const newImage = harness.images.find(item => item.src === newUrl);
    assert.ok(newImage, 'changed avatar should load in the background');
    assert.equal(profileAvatar.querySelector('img'), image, 'do not clear the visible image while loading');
    newImage.dispatchEvent({ type: 'load' });
    assert.equal(profileAvatar.querySelector('img'), newImage, 'replace only after the changed avatar finishes loading');
});

test('an unavailable new avatar does not remove the already visible image', async () => {
    const oldUrl = 'https://avatar.test/avatars/1/old.webp';
    const newUrl = 'https://avatar.test/avatars/1/new.webp';
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: feed.map(item => ({ ...item, avatarUrl: oldUrl })),
        profileResponse: { avatarUrl: newUrl, description: 'Profile loaded' }
    });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const image = harness.images.find(item => item.src === oldUrl);
    image.dispatchEvent({ type: 'load' });
    harness.postsElement.querySelectorAll('.community-home-post-avatar-link')[0].click();
    const profileAvatar = harness.main.querySelector('.community-profile-avatar');
    await waitFor(() => harness.main.querySelector('.community-profile-description')?.textContent === 'Profile loaded', 'profile response did not arrive');
    const newImage = harness.images.find(item => item.src === newUrl);
    assert.ok(newImage);
    newImage.dispatchEvent({ type: 'error' });
    assert.equal(profileAvatar.querySelector('img'), image, 'failed replacement should leave the visible avatar intact');
});

test('profile without an avatar reuses the displayed feed initial instead of changing initials', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: feed.map(item => ({ ...item, author: 'Zoe' })),
        profileResponse: { nickname: 'Zoe', avatarUrl: null }
    });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const link = harness.postsElement.querySelectorAll('.community-home-post-avatar-link')[0];
    assert.equal(link.querySelector('.community-home-avatar').textContent, 'Z');
    link.click();
    assert.equal(harness.main.querySelector('.community-profile-name').textContent, 'Zoe');
    assert.equal(harness.main.querySelector('.community-profile-avatar').textContent, 'Z');
});

test('own profile immediately reuses the composer avatar even without a matching feed post', async () => {
    const avatarUrl = 'https://avatar.test/avatars/viewer.webp';
    const harness = createHarness('https://example.test/community?tab=feed', {
        viewerAvatarUrl: avatarUrl,
        profileResponse: { username: 'viewer', nickname: 'Viewer Name', avatarUrl, description: 'Profile loaded' }
    });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const image = harness.images.find(item => item.src === avatarUrl);
    assert.ok(image, 'viewer avatar should be requested');
    image.dispatchEvent({ type: 'load' });
    assert.equal(harness.viewerAvatar.querySelector('img'), image);
    harness.viewerAvatar.click();
    const profileAvatar = harness.main.querySelector('.community-profile-avatar');
    assert.equal(profileAvatar.querySelector('img'), image, 'reuse the already visible composer image');
    assert.equal(harness.main.querySelector('.community-profile-name').hidden, true, 'unknown nickname must not flash the username');
    await waitFor(() => harness.main.querySelector('.community-profile-name')?.textContent === 'Viewer Name', 'viewer nickname did not load');
    assert.equal(profileAvatar.querySelector('img'), image);
});

test('a deep-linked post outside the feed provides its own nickname and loaded avatar to the profile', async () => {
    const avatarUrl = 'https://avatar.test/avatars/other.webp';
    const externalPost = { ...outsidePost, username: 'outside', author: 'Outside Nickname', avatarUrl };
    const harness = createHarness(`https://example.test/community?tab=feed&post=${outsidePost.id}`, {
        outsidePost: externalPost,
        profileResponse: { username: 'outside', nickname: 'Outside Nickname', avatarUrl }
    });
    await waitFor(() => harness.detailIds().includes(outsidePost.id), 'outside post did not load');
    const link = harness.detail.querySelector('.community-home-post-avatar-link');
    const image = harness.images.find(item => item.src === avatarUrl);
    assert.ok(link && image, 'outside post should render an avatar link');
    image.dispatchEvent({ type: 'load' });
    link.click();
    assert.equal(harness.main.querySelector('.community-profile-name').textContent, 'Outside Nickname');
    assert.equal(harness.main.querySelector('.community-profile-username').textContent, '@outside');
    assert.equal(harness.main.querySelector('.community-profile-avatar').querySelector('img'), image);
});

test('an outdated profile response cannot overwrite a newer visit to the same profile', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', { deferProfileResponses: true });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const link = harness.postsElement.querySelectorAll('.community-home-post-avatar-link')[0];
    link.click();
    await waitFor(() => harness.pendingProfileResponses.length === 1, 'first profile request did not start');
    harness.window.history.back();
    await waitFor(() => link.isConnected, 'feed did not return');
    link.click();
    await waitFor(() => harness.pendingProfileResponses.length === 2, 'second profile request did not start');
    const name = harness.main.querySelector('.community-profile-name');
    harness.pendingProfileResponses[0]({ success: true, username: 'author', nickname: 'Outdated Name', avatarUrl: null });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(name.textContent, 'A community member', 'the old response must not change the current profile');
    harness.pendingProfileResponses[1]({ success: true, username: 'author', nickname: 'Current Name', avatarUrl: null });
    await waitFor(() => name.textContent === 'Current Name', 'the current profile response did not update the nickname');
});

test('comment action opens the independent post detail and scrolls to its inline comments', async () => {
    const harness = createHarness();
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');

    clickComment(harness, feed[1].id);
    await waitFor(() => harness.detailIds().includes(feed[1].id), 'comment action did not open its post');
    await waitFor(() => Boolean(harness.commentsSection.scrollIntoViewOptions), 'comment action did not bring the inline comments into view');

    assert.equal(harness.detail.hidden, false);
    assert.equal(harness.window.location.searchParams.get('post'), feed[1].id);
    assert.equal(harness.commentsSection.hidden, false);
    assert.equal(harness.commentsSection.scrollIntoViewOptions.behavior, 'smooth');
    assert.equal(harness.commentsSection.scrollIntoViewOptions.block, 'start');
    assertOnlyRequests(harness, [listRequest, `GET /community-api/posts/${feed[1].id}/comments`]);
});

test('opening an existing feed post and returning keeps the rendered feed order', async () => {
    const harness = createHarness();
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    assert.deepEqual(harness.feedIds(), feedIds, 'fixture starts in API order');

    clickPost(harness, feed[1].id);
    await waitFor(() => harness.detailIds().includes(feed[1].id), 'clicked post did not open');
    assert.equal(harness.window.location.searchParams.get('post'), feed[1].id);
    assert.equal(harness.detail.hidden, false);
    assert.deepEqual(harness.detailIds(), [feed[1].id]);

    assert.equal(harness.back.click(), false, 'the detail back link should be handled in-page');
    await waitFor(() => harness.detail.hidden && harness.feedIds().length === feed.length, 'feed did not return');
    assert.equal(harness.window.location.searchParams.has('post'), false);
    assert.deepEqual(harness.feedIds(), feedIds, 'returning must not move the opened post to the top');
    assertOnlyRequests(harness, [listRequest, `GET /community-api/posts/${feed[1].id}/comments`]);
});

test('directly loading a post outside the feed does not add it to or reorder the returned feed', async () => {
    const harness = createHarness(`https://example.test/community?post=${outsidePost.id}`);
    await waitFor(() => harness.detailIds().includes(outsidePost.id), 'deep-linked detail did not load');
    assert.equal(harness.detail.hidden, false);
    assert.deepEqual(harness.detailIds(), [outsidePost.id]);
    assertOnlyRequests(harness, [listRequest, `GET /community-api/posts/${outsidePost.id}`, `GET /community-api/posts/${outsidePost.id}/comments`]);

    assert.equal(harness.back.click(), false);
    await waitFor(() => harness.detail.hidden && harness.feedIds().length >= feed.length, 'feed did not return from deep link');
    assert.equal(harness.window.location.searchParams.has('post'), false);
    assert.deepEqual(harness.feedIds(), feedIds, 'the pre-existing feed must remain exactly in API order');
    assertOnlyRequests(harness, [listRequest, `GET /community-api/posts/${outsidePost.id}`, `GET /community-api/posts/${outsidePost.id}/comments`]);
});

test('browser history back also returns an opened existing post to the original feed order', async () => {
    const harness = createHarness();
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    assert.deepEqual(harness.feedIds(), feedIds);
    clickPost(harness, feed[2].id);
    await waitFor(() => harness.detailIds().includes(feed[2].id), 'clicked post did not open');
    harness.window.history.back();
    await waitFor(() => harness.detail.hidden && harness.feedIds().length === feed.length, 'browser back did not return to feed');
    assert.equal(harness.window.location.searchParams.has('post'), false);
    assert.deepEqual(harness.feedIds(), feedIds);
    assertOnlyRequests(harness, [listRequest, `GET /community-api/posts/${feed[2].id}/comments`]);
});

test('browser back after entering and refreshing a profile reloads the feed and viewer avatar', async () => {
    const harness = await createReloadedProfileHarness();
    harness.window.history.back();
    await waitFor(() => harness.feedIds().length === feed.length, 'browser back did not load the hidden feed after profile refresh');
    assertReturnedFeedAndAvatar(harness);
    assertOnlyRequests(harness, ['GET /community-api/posts/profile/author', listRequest]);
});

test('Logo after entering and refreshing a profile returns to and reloads the feed', async () => {
    const harness = await createReloadedProfileHarness({ withLogo: true });
    harness.logo.click();
    await waitFor(() => harness.feedIds().length === feed.length, 'Logo return did not reload the hidden feed after profile refresh');
    assertReturnedFeedAndAvatar(harness);
    assertOnlyRequests(harness, ['GET /community-api/posts/profile/author', listRequest]);
});

async function settle() {
    // Drain both promise continuations and the harness's requestAnimationFrame.
    await new Promise(resolve => setImmediate(resolve));
}

function assertNoRefresh(harness) {
    assert.equal(harness.loading.style.display, 'none', 'detail return must not show the refresh overlay');
    assert.equal(harness.loading.classList.contains('is-soft-refresh-reverse'), false);
    assert.equal(harness.loading.classList.contains('is-soft-refresh-logo-visible'), false);
    assert.equal(harness.timers.size, 0, 'detail return must not schedule refresh fallback timers');
    harness.runTimers();
    assert.deepEqual(harness.navigations, [], 'detail return must not reload or navigate away');
}

async function returnFromFeedWith(control, position) {
    const harness = createHarness('https://example.test/community?tab=updates&source=feed#list', { withLogo: true });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    harness.window.scrollX = position.windowX;
    harness.window.scrollY = position.windowY;
    harness.main.scrollTop = position.main;
    clickPost(harness, feed[1].id);
    await waitFor(() => harness.detailIds().includes(feed[1].id), 'clicked post did not open');
    await settle();
    assert.equal(harness.window.location.searchParams.get('post'), feed[1].id);
    assert.equal(harness.window.scrollY, 0, 'opening detail starts at the top');
    assert.equal(harness.main.scrollTop, 0, 'opening detail resets the content scroller');
    assert.equal(harness.document.activeElement, harness.back, 'opening detail focuses the back link');

    // Logo first takes a scrolled detail to the top. A second click at the top
    // returns to the feed; the dedicated back link remains an immediate return.
    harness.window.scrollY = 80;
    harness.main.scrollTop = 45;
    const before = harness.scrollCalls.length;
    assert.equal((control === 'logo' ? harness.logoImage : harness.back).click(), false, `${control} should prevent default navigation`);
    if (control === 'logo') {
        assert.equal(harness.detail.hidden, false, 'the first Logo click only scrolls to the top');
        assert.ok(harness.scrollCalls.length > before, 'Logo should initiate scrolling to the top');
        harness.window.scrollY = 0;
        harness.main.scrollTop = 0;
        assert.equal(harness.logoImage.click(), false, 'Logo at the top should return to the feed');
    } else {
        assert.equal(harness.detail.hidden, true, 'the back link returns immediately');
        assert.equal(harness.scrollCalls.length, before, 'the back link must not scroll before returning');
    }
    await settle();
    assert.equal(harness.window.location.pathname, '/community');
    assert.equal(harness.window.location.search, '?tab=updates&source=feed');
    assert.equal(harness.window.location.searchParams.has('post'), false);
    assert.equal(harness.document.documentElement.classList.contains('community-post-detail-mode'), false);
    assert.deepEqual(harness.feedIds(), feedIds, 'the original feed and order are restored');
    assert.equal(harness.window.scrollX, position.windowX);
    assert.equal(harness.window.scrollY, position.windowY);
    assert.equal(harness.main.scrollTop, position.main);
    assert.equal(harness.document.activeElement.dataset.postId, feed[1].id, 'focus returns to the opened post');
    assert.equal(harness.document.activeElement.classList.contains('community-home-post-open'), true);
    assert.equal(harness.window.history.state.communityView, 'feed');
    assert.equal(harness.window.history.state.communityDetailPostId, null);
    assert.deepEqual(harness.historyCalls, ['pushState', 'replaceState']);
    assertOnlyRequests(harness, [listRequest, `GET /community-api/posts/${feed[1].id}/comments`]);
    assertNoRefresh(harness);
    return harness;
}

for (const [layout, position] of [
    ['window-scrolling layout', { windowX: 12, windowY: 538, main: 0 }],
    ['content-scrolling layout', { windowX: 0, windowY: 0, main: 726 }]
]) {
    test(`Logo returns from a feed post exactly like the detail back link in a ${layout}`, async () => {
        await returnFromFeedWith('back', position);
        await returnFromFeedWith('logo', position);
    });
}

test('Logo at the top of a detail returns to the feed instead of entering the refresh path', async () => {
    const harness = createHarness('https://example.test/community', { withLogo: true });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    clickPost(harness, feed[0].id);
    await waitFor(() => harness.detailIds().includes(feed[0].id), 'detail did not open');
    assert.equal(harness.window.scrollY, 0);
    assert.equal(harness.main.scrollTop, 0);
    assert.equal(harness.logoImage.click(), false);
    await settle();
    assert.equal(harness.detail.hidden, true);
    assert.equal(harness.window.location.href, 'https://example.test/community');
    assert.deepEqual(harness.feedIds(), feedIds);
    assert.deepEqual(harness.historyCalls, ['pushState', 'replaceState']);
    assertOnlyRequests(harness, [listRequest, `GET /community-api/posts/${feed[0].id}/comments`]);
    assertNoRefresh(harness);
});

async function returnFromDeepLinkWith(control) {
    const harness = createHarness(`https://example.test/community?campaign=share&post=${outsidePost.id}#comments`, { withLogo: true });
    await waitFor(() => harness.detailIds().includes(outsidePost.id), 'deep-linked detail did not load');
    await settle();
    assert.equal(harness.document.documentElement.classList.contains('community-post-detail-mode'), true);
    harness.window.scrollY = 100;
    harness.main.scrollTop = 51;
    assert.equal((control === 'logo' ? harness.logoImage : harness.back).click(), false);
    if (control === 'logo') {
        assert.equal(harness.detail.hidden, false, 'the first Logo click only scrolls the shared detail to the top');
        harness.window.scrollY = 0;
        harness.main.scrollTop = 0;
        assert.equal(harness.logoImage.click(), false, 'Logo at the top should return to the Community feed');
    } else {
        assert.equal(harness.detail.hidden, true);
    }
    await settle();
    assert.equal(harness.window.location.href, 'https://example.test/community?campaign=share#comments');
    assert.equal(harness.document.documentElement.classList.contains('community-post-detail-mode'), false);
    assert.deepEqual(harness.feedIds(), feedIds, 'a shared post outside the feed must not be inserted into the list');
    assert.equal(harness.window.scrollY, control === 'logo' ? 0 : 100, 'Logo returns from the top; the back link preserves the current position');
    assert.equal(harness.main.scrollTop, control === 'logo' ? 0 : 51);
    assert.equal(harness.window.history.state.communityView, 'feed');
    assert.equal(harness.window.history.state.communityDetailPostId, null);
    assert.deepEqual(harness.historyCalls, ['replaceState'], 'do not go back to the external referrer');
    assertOnlyRequests(harness, [listRequest, `GET /community-api/posts/${outsidePost.id}`, `GET /community-api/posts/${outsidePost.id}/comments`]);
    assertNoRefresh(harness);
}

test('Logo scrolls an external shared deep link to the top before returning to the Community feed', async () => {
    await returnFromDeepLinkWith('back');
    await returnFromDeepLinkWith('logo');
});

test('Logo can leave a still-loading deep link without a late response reopening detail or refreshing', async () => {
    const harness = createHarness(`https://example.test/community?post=${outsidePost.id}`, {
        withLogo: true, deferDetail: true, loadingVisible: true
    });
    await waitFor(() => harness.requests.some(request => request.path === `/community-api/posts/${outsidePost.id}`), 'detail request did not start');
    assert.equal(harness.detail.hidden, false);
    assert.equal(harness.logoImage.click(), false);
    assert.equal(harness.detail.hidden, true);
    await settle();
    assert.deepEqual(harness.feedIds(), feedIds);
    assert.equal(harness.window.location.href, 'https://example.test/community');
    assert.deepEqual(harness.historyCalls, ['replaceState']);
    assert.equal(harness.loading.classList.contains('is-soft-refresh-reverse'), false);
    assert.equal(harness.timers.size, 0);

    harness.resolveDetail();
    harness.window.dispatchEvent({ type: 'community-loading-complete' });
    await settle();
    harness.runTimers();
    await settle();
    assert.equal(harness.detail.hidden, true, 'the late detail response must not replace the feed');
    assert.equal(harness.document.documentElement.classList.contains('community-post-detail-mode'), false);
    assert.deepEqual(harness.feedIds(), feedIds);
    assert.deepEqual(harness.navigations, []);
    assert.equal(harness.loading.classList.contains('is-soft-refresh-reverse'), false);
    assertOnlyRequests(harness, [listRequest, `GET /community-api/posts/${outsidePost.id}`]);
});

test('interaction lock still prevents Logo navigation from post detail', async () => {
    const harness = createHarness('https://example.test/community', { withLogo: true });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    clickPost(harness, feed[0].id);
    await waitFor(() => harness.detailIds().includes(feed[0].id), 'detail did not open');
    harness.document.documentElement.classList.add('community-interaction-locked');
    assert.equal(harness.logoImage.click(), false);
    await settle();
    assert.equal(harness.detail.hidden, false);
    assert.equal(harness.window.location.searchParams.get('post'), feed[0].id);
    assert.deepEqual(harness.historyCalls, ['pushState']);
    assertNoRefresh(harness);
    harness.document.documentElement.classList.remove('community-interaction-locked');
    assert.equal(harness.logoImage.click(), false);
    await settle();
    assert.equal(harness.detail.hidden, true);
    assertNoRefresh(harness);
});

function animationEnd(element, name) {
    element.dispatchEvent({ type: 'animationend', animationName: name, bubbles: true });
}

test('Logo on the feed at the top plays reverse zoom then logo animation before one reload', async () => {
    const harness = createHarness('https://example.test/community', { withLogo: true });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    assert.equal(harness.logoImage.click(), false);
    assert.equal(harness.loading.style.display, 'flex');
    assert.equal(harness.loading.classList.contains('loading-ready'), true);
    assert.equal(harness.loading.classList.contains('is-soft-refresh-reverse'), true);
    assert.equal(harness.loading.classList.contains('is-soft-refresh-logo-visible'), false);
    assert.deepEqual(harness.navigations, [], 'do not reload before animation completes');
    assert.equal(harness.logoImage.click(), false, 'a repeated click does not start another refresh');

    animationEnd(harness.loading, 'unrelated-animation');
    assert.equal(harness.loading.classList.contains('is-soft-refresh-logo-visible'), false);
    animationEnd(harness.loading, 'community-loader-zoom-reverse');
    assert.equal(harness.loading.classList.contains('is-soft-refresh-logo-visible'), true);
    animationEnd(harness.loadingLogo, 'unrelated-animation');
    await settle();
    assert.deepEqual(harness.navigations, []);
    animationEnd(harness.loadingLogo, 'community-loader-logo-reverse');
    await settle();
    assert.deepEqual(harness.navigations, [{ type: 'reload', url: 'https://example.test/community' }]);
    harness.runTimers();
    await settle();
    assert.equal(harness.navigations.length, 1, 'animation fallback must not reload a second time');
    assertOnlyRequests(harness, [listRequest]);
});

test('Logo on the feed falls back to a reload if animationend events never arrive', async () => {
    const harness = createHarness('https://example.test/community', { withLogo: true });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    assert.equal(harness.logo.click(), false);
    assert.equal(harness.loading.classList.contains('is-soft-refresh-reverse'), true);
    assert.deepEqual(harness.navigations, []);
    harness.runTimers();
    await settle();
    assert.equal(harness.loading.classList.contains('is-soft-refresh-logo-visible'), true);
    assert.deepEqual(harness.navigations, [{ type: 'reload', url: 'https://example.test/community' }]);
});

test('Logo on the feed waits for initial loading to finish before starting refresh animation', async () => {
    const harness = createHarness('https://example.test/community', { withLogo: true, loadingVisible: true });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    assert.equal(harness.logo.click(), false);
    assert.equal(harness.loading.classList.contains('is-soft-refresh-reverse'), false);
    assert.deepEqual(harness.navigations, []);
    harness.window.dispatchEvent({ type: 'community-loading-complete' });
    assert.equal(harness.loading.classList.contains('is-soft-refresh-reverse'), true);
    harness.runTimers();
    await settle();
    assert.deepEqual(harness.navigations, [{ type: 'reload', url: 'https://example.test/community' }]);
});

for (const [layout, position, reducedMotion] of [
    ['window', { windowY: 340, main: 0 }, false],
    ['content', { windowY: 0, main: 480 }, true]
]) {
    test(`Logo on a scrolled ${layout} feed scrolls to top first, without refreshing`, async () => {
        const harness = createHarness('https://example.test/community', { withLogo: true, reducedMotion });
        await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
        harness.window.scrollY = position.windowY;
        harness.main.scrollTop = position.main;
        const before = harness.scrollCalls.length;
        assert.equal(harness.logoImage.click(), false);
        assert.equal(harness.scrollCalls.length, before + 1);
        const call = harness.scrollCalls.at(-1);
        assert.equal(call.target, layout === 'content' ? 'main' : 'window');
        assert.equal(call.args[0].top, 0);
        assert.equal(call.args[0].behavior, reducedMotion ? 'auto' : 'smooth');
        assertNoRefresh(harness);
        assert.equal(harness.logoImage.click(), false, 'the next click at the top starts the normal refresh');
        assert.equal(harness.loading.classList.contains('is-soft-refresh-reverse'), true);
        harness.runTimers();
        await settle();
        assert.deepEqual(harness.navigations, [{ type: 'reload', url: 'https://example.test/community' }]);
    });
}
