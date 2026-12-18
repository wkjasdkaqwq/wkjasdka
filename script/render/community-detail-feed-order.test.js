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
        this.nodeType = 1;
        this.parentNode = null;
        this.children = [];
        this._textContent = '';
        this.className = '';
        this.dataset = {};
        this.attributes = new Map();
        this.style = {};
        this.value = '';
        this.scrollTop = 0;
        this.animations = [];
        this.hidden = false;
        this.disabled = false;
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
    animate(keyframes, options) {
        const animation = { cancelled: false, cancel() { this.cancelled = true; } };
        this.animations.push({ keyframes, options, animation });
        return animation;
    }
    matches(selector) {
        if (selector.includes(',')) return selector.split(',').some(part => this.matches(part.trim()));
        const not = selector.match(/:not\(([^)]+)\)$/);
        if (not) return this.matches(selector.slice(0, not.index)) && !this.matches(not[1]);
        const match = selector.match(/^([a-z][a-z0-9-]*)?(\.[a-z0-9_-]+)?(?:\[([a-z0-9_-]+)(?:="([^"]*)")?\])?$/i);
        if (!match || !match[0]) throw new Error(`Unsupported test DOM selector: ${selector}`);
        const [, tag, className, attribute, expected] = match;
        if (tag && this.tagName !== tag.toUpperCase()) return false;
        if (className && !this.classList.contains(className.slice(1))) return false;
        if (!attribute) return true;
        let value;
        if (attribute === 'hidden' || attribute === 'disabled') value = this[attribute] ? '' : null;
        else if (attribute.startsWith('data-')) {
            const key = attribute.slice(5).replace(/-([a-z])/g, (_all, letter) => letter.toUpperCase());
            value = this.dataset[key] ?? null;
        } else value = this.getAttribute(attribute);
        return value !== null && (expected === undefined || value === expected);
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
    click() { return this.disabled ? true : this.dispatchEvent({ type: 'click', bubbles: true, button: 0 }); }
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
    const page = document.add('testCommunityPage', main, 'div', 'community-home-page');
    const composerSection = document.add('testComposerSection', page, 'section', 'community-home-composer');
    const composer = document.add('communityPostDialog', composerSection, 'div', 'language-modal community-home-post-modal');
    const composerDialog = document.add('composerDialog', composer, 'section', 'language-dialog');
    const form = document.add('communityPostForm', composerDialog, 'form');
    document.add('communityPostContent', form, 'textarea');
    document.add('communityComposeOpen', composerSection, 'button');
    document.add('communityComposeClose', composerDialog, 'button');
    const hideDialog = document.add('communityHideConfirmDialog', composerSection, 'div', 'language-modal community-home-post-modal');
    const deleteDialog = document.add('communityDeleteConfirmDialog', composerSection, 'div', 'language-modal community-home-post-modal');
    for (const id of [
        'communityHideConfirmHeading', 'communityHideConfirmDescription', 'communityHideConfirmClose',
        'communityHideConfirmCancel', 'communityHideConfirmSubmit', 'communityHideConfirmStatus'
    ]) document.add(id, hideDialog);
    for (const id of [
        'communityDeleteConfirmClose', 'communityDeleteConfirmCancel', 'communityDeleteConfirmSubmit', 'communityDeleteConfirmStatus'
    ]) document.add(id, deleteDialog);
    for (const id of [
        'communityPostSubmit', 'communityPostStatus',
        'communityPostStatusMessage', 'communityPostRegistrationLink', 'communityPostDialogStatus',
        'communityPostsStatus', 'communityPostsStatusMessage',
        'communityPostsRegistrationLink'
    ]) document.add(id, page);
    document.add('communityViewerAvatar', composerSection, 'a', 'community-home-avatar community-home-compose-avatar community-home-post-avatar-link');
    const detail = document.add('communityPostDetail', page, 'section');
    detail.hidden = true;
    const back = document.add('communityPostDetailBack', detail, 'a');
    document.add('communityPostDetailStatus', detail, 'p');
    const detailContent = document.add('communityPostDetailContent', detail);
    const commentsSection = document.add('communityPostCommentsSection', detail, 'section');
    commentsSection.hidden = true;
    document.add('communityCommentsHeading', commentsSection, 'h3');
    document.add('communityCommentsPanel', commentsSection);
    const postsElement = document.add('communityPosts', page);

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
    const observers = [];
    if (options.intersectionObserver) {
        window.IntersectionObserver = class {
            constructor(callback, settings = {}) {
                this.callback = callback;
                this.settings = settings;
                this.targets = new Set();
                this.disconnected = false;
                observers.push(this);
            }
            observe(target) { this.targets.add(target); }
            unobserve(target) { this.targets.delete(target); }
            disconnect() { this.disconnected = true; this.targets.clear(); }
            trigger(target, isIntersecting = true) {
                assert.ok(!this.disconnected && this.targets.has(target), 'target must be actively observed');
                this.callback([{ target, isIntersecting, intersectionRatio: isIntersecting ? 1 : 0 }], this);
            }
        };
    }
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
    const viewer = { username: options.viewerUsername || 'viewer', avatarUrl: viewerAvatarUrl };
    const serverInteractions = new Map();
    const deletedIds = new Set();
    const snapshotPosts = items => structuredClone(items.filter(item => !deletedIds.has(item.id)))
        .map(item => Object.assign(item, serverInteractions.get(item.id) || {}));
    const fetch = async (input, requestOptions = {}) => {
        const url = new URL(input, window.location.origin);
        const request = {
            url: url.href, path: url.pathname, searchParams: new URLSearchParams(url.searchParams),
            method: requestOptions.method || 'GET', credentials: requestOptions.credentials,
            cache: requestOptions.cache, body: requestOptions.body ? JSON.parse(requestOptions.body) : null
        };
        requests.push(request);
        let data;
        let status = 200;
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
            const author = url.searchParams.get('author');
            const cursor = url.searchParams.get('cursor');
            if (author !== null) {
                const page = options.profilePages?.[author]?.[cursor || ''];
                const custom = options.profileListResponse && await options.profileListResponse({ author, cursor, request, requests });
                const result = custom === undefined ? page : custom;
                if (result && result.response) {
                    status = result.status || 200;
                    data = result.response;
                } else {
                    data = result || {
                        success: true,
                        posts: (options.feedPosts || feed).filter(item => item.username.toLowerCase() === author.toLowerCase()),
                        nextCursor: null
                    };
                }
            } else {
                data = { success: true, posts: options.feedPosts || feed, nextCursor: null };
            }
            data = { viewer, ...data, posts: snapshotPosts(data.posts || []) };
        } else if (/^\/community-api\/posts\/[0-9a-f-]+\/comments$/.test(url.pathname) && requestOptions.method === 'GET') {
            data = { success: true, comments: [], hasMore: false, commentCount: 0 };
        } else if (/^\/community-api\/posts\/[0-9a-f-]+\/reaction$/.test(url.pathname) && requestOptions.method === 'PUT') {
            const id = url.pathname.split('/')[3];
            const reaction = request.body.reaction;
            data = { success: true, viewerReaction: reaction, likeCount: reaction === 'like' ? 1 : 0, dislikeCount: reaction === 'dislike' ? 1 : 0 };
            serverInteractions.set(id, { ...serverInteractions.get(id), ...data });
        } else if (/^\/community-api\/posts\/[0-9a-f-]+\/bookmark$/.test(url.pathname) && requestOptions.method === 'PUT') {
            const id = url.pathname.split('/')[3];
            data = { success: true, isSaved: request.body.saved, bookmarkCount: request.body.saved ? 1 : 0 };
            serverInteractions.set(id, { ...serverInteractions.get(id), ...data });
        } else if (/^\/community-api\/posts\/[0-9a-f-]+$/.test(url.pathname) && requestOptions.method === 'PATCH') {
            data = { success: true, isHidden: request.body.isHidden };
        } else if (/^\/community-api\/posts\/[0-9a-f-]+$/.test(url.pathname) && requestOptions.method === 'DELETE') {
            deletedIds.add(url.pathname.split('/')[3]);
            data = { success: true };
        } else if (url.pathname === `/community-api/posts/${outsidePost.id}` && requestOptions.method === 'GET') {
            if (deferredDetail) await deferredDetail.promise;
            data = { success: true, post: structuredClone(options.outsidePost || outsidePost) };
        } else {
            throw new Error(`Unexpected request: ${requestOptions.method} ${url.pathname}`);
        }
        return { ok: status >= 200 && status < 300, status, async json() { return data; } };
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
        requests, navigations, scrollCalls, historyCalls, timers, runTimers, resolveDetail, pendingProfileResponses, observers,
        feedIds: () => cardIds(postsElement), detailIds: () => cardIds(detailContent),
        profileList: () => main.querySelector('.community-profile-posts'),
        profileIds: () => main.querySelector('.community-profile-posts') ? cardIds(main.querySelector('.community-profile-posts')) : []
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
    // Legacy route assertions describe the global feed and detail requests only.
    assert.deepEqual(harness.requests
        .filter(request => !(request.method === 'GET' && request.path === '/community-api/posts' && request.searchParams.has('author')))
        .map(request => `${request.method} ${request.path}`), expectedPaths);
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

test('the bio remains under the profile identity and its empty prompt updates when the language changes', async () => {
    const harness = createHarness('https://example.test/community/profile/@author?tag=description', {
        profileResponse: { username: 'author', nickname: 'Author', avatarUrl: null, description: '' }
    });
    const description = harness.main.querySelector('.community-profile-description');
    assert.ok(description, 'profile should render a description element even when empty');
    assert.ok(!harness.main.querySelector('.community-profile-info-panel').contains(description), 'bio should not be inside the personal information tab');
    await waitFor(() => description.getAttribute('data-i18n') === 'communityProfileNoDescription', 'empty description should use the localized prompt key');
    assert.equal(description.hidden, false, 'the prompt should remain visible');

    harness.window.SiteI18n = {
        locale: 'zh-cn',
        translate(key) {
            return key === 'communityProfileNoDescription' ? 'TA还没有填写简介' : key;
        }
    };
    harness.window.dispatchEvent({ type: 'site:languagechange' });
    assert.equal(description.textContent, 'TA还没有填写简介');
    assert.equal(description.getAttribute('data-i18n'), 'communityProfileNoDescription');
    assert.equal(description.hidden, false);
});

test('profile tab switches replace current history so browser back returns to feed', async () => {
    const harness = createHarness('https://example.test/community?tab=feed');
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load before opening profile');
    const profileLink = harness.postsElement.querySelectorAll('.community-home-post-avatar-link')[0];
    assert.ok(profileLink, 'expected a feed avatar link to a profile');
    assert.equal(profileLink.click(), false, 'profile navigation should be handled in-page');

    const buttons = harness.main.querySelectorAll('.community-profile-example-button');
    const feedPanel = harness.main.querySelector('.community-profile-posts-section');
    const badgePanel = harness.main.querySelector('.community-profile-badges-panel');
    const descriptionPanel = harness.main.querySelector('.community-profile-info-panel');
    const bio = harness.main.querySelector('.community-profile-description');
    assert.equal(new URL(harness.window.location.href).searchParams.get('tag'), 'feed', 'profiles without a tag should default to feed');
    assert.equal(buttons.length, 3);
    assert.equal(buttons[0].getAttribute('aria-selected'), 'true');
    assert.equal(feedPanel.hidden, false);
    assert.equal(badgePanel.hidden, true);
    assert.equal(descriptionPanel.hidden, true);
    assert.ok(bio && !descriptionPanel.contains(bio), 'the bio should remain outside all tab panels');

    buttons[1].click();
    assert.equal(new URL(harness.window.location.href).searchParams.get('tag'), 'badge');
    assert.equal(buttons[1].getAttribute('aria-selected'), 'true');
    assert.equal(feedPanel.hidden, true);
    assert.equal(badgePanel.hidden, false);
    assert.equal(badgePanel.querySelector('.community-profile-badges-empty').textContent, 'No badges yet.');

    buttons[2].click();
    assert.equal(new URL(harness.window.location.href).searchParams.get('tag'), 'description');
    assert.equal(buttons[2].getAttribute('aria-selected'), 'true');
    assert.equal(descriptionPanel.hidden, false);
    assert.deepEqual(descriptionPanel.querySelectorAll('.community-profile-info-row').map(row => row.querySelector('dt').textContent), ['Birthday', 'Gender']);
    assert.deepEqual(descriptionPanel.querySelectorAll('[data-profile-info]').map(value => value.textContent), ['Not provided', 'Not provided']);
    assert.equal(badgePanel.hidden, true);

    for (const tag of ['feed', 'badge', 'description']) {
        buttons.find(button => button.dataset.profileTag === tag).click();
    }
    assert.equal(new URL(harness.window.location.href).searchParams.get('tag'), 'description');
    assert.equal(harness.historyCalls.filter(call => call === 'pushState').length, 1, 'only entering the profile should add a history entry');
    assert.ok(harness.historyCalls.filter(call => call === 'replaceState').length >= 5, 'tag changes should replace the current history entry');

    harness.window.history.back();
    await waitFor(() => harness.window.location.pathname === '/community' && harness.feedIds().length === feed.length, 'one browser back should return to the dynamic feed');
    assert.equal(new URL(harness.window.location.href).searchParams.get('tab'), 'feed');
    assert.equal(harness.main.querySelector('.community-profile-layout'), null, 'the profile view should be replaced with the feed');
    assert.deepEqual(harness.navigations, [], 'switching profile tabs should not reload or leave the SPA');
});

test('Logo returns directly to feed after repeated profile tab switches', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', { withLogo: true });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load before opening profile');
    const profileLink = harness.postsElement.querySelectorAll('.community-home-post-avatar-link')[0];
    assert.ok(profileLink, 'expected a feed avatar link to a profile');
    profileLink.click();
    const buttons = harness.main.querySelectorAll('.community-profile-example-button');
    for (const tag of ['badge', 'description', 'feed', 'badge', 'description']) {
        buttons.find(button => button.dataset.profileTag === tag).click();
    }

    assert.equal(new URL(harness.window.location.href).searchParams.get('tag'), 'description');
    assert.equal(harness.logoImage.click(), false, 'Logo should be handled by the SPA');
    await waitFor(() => harness.window.location.pathname === '/community' && harness.feedIds().length === feed.length, 'Logo should return to the dynamic feed, not the prior profile tab');
    assert.equal(new URL(harness.window.location.href).searchParams.get('tab'), 'feed');
    assert.deepEqual(harness.navigations, [], 'Logo return should not reload or leave the SPA');
});

test('personal information displays birthday and gender when the profile endpoint supplies them', async () => {
    const harness = createHarness('https://example.test/community/profile/@author?tag=description', {
        profileResponse: { birthDate: '1995-06-17', gender: 'female' }
    });
    const panel = harness.main.querySelector('.community-profile-info-panel');
    const birthDate = panel.querySelector('[data-profile-info="birthDate"]');
    const gender = panel.querySelector('[data-profile-info="gender"]');
    await waitFor(() => birthDate.textContent !== 'Not provided' && gender.textContent === 'Female', 'profile personal information did not load');
    assert.equal(birthDate.textContent, new Date('1995-06-17T00:00:00Z').toLocaleDateString('en', {
        year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC'
    }));
});

test('profile description divider contains three circular SVG icon buttons with responsive feedback', async () => {
    const harness = createHarness('https://example.test/community/profile/@author');
    const divider = harness.main.querySelector('.community-profile-posts-divider');
    assert.ok(divider, 'profile should render the divider below the description');
    const buttons = divider.querySelectorAll('.community-profile-example-button');
    const expectedIcons = ['card-heading', 'award', 'file-earmark-person'];
    assert.equal(buttons.length, 3);
    for (const [index, button] of buttons.entries()) {
        assert.equal(button.type, 'button');
        assert.equal(button.textContent, '');
        assert.equal(button.getAttribute('aria-label'), ['Feed', 'Badges', 'Personal information'][index]);
        const icon = button.querySelector('.community-profile-example-icon');
        assert.ok(icon, 'each round button should contain a masked Bootstrap icon');
        assert.equal(icon.getAttribute('aria-hidden'), 'true');
        assert.equal(icon.style.maskImage, `url("/resource/icon/bootstrap-icons/${expectedIcons[index]}.svg")`);
        assert.equal(icon.style.webkitMaskImage, icon.style.maskImage);
    }

    buttons[0].click();
    assert.equal(buttons[0].classList.contains('is-highlighted'), true, 'click should retain the example highlight');
    buttons[1].dispatchEvent({ type: 'touchstart' });
    assert.equal(buttons[1].classList.contains('is-touch-pressed'), true, 'touch should show the pressed state');
    buttons[1].click();
    assert.equal(new URL(harness.window.location.href).searchParams.get('tag'), 'badge', 'the pressed tab should still switch its panel');
    harness.document.dispatchEvent({ type: 'touchend' });
    assert.equal(buttons[1].classList.contains('is-touch-pressed'), false, 'touch release should clear the pressed state');
    assert.equal(buttons[1].animations.length, 1, 'touch release should play a dedicated pop-up animation');
    assert.equal(buttons[1].animations[0].keyframes[1].transform, 'translateY(-1px) scale(1.02)', 'the release animation should briefly spring above its resting position');
    assert.equal(buttons[1].animations[0].options.duration, 360);

    buttons[1].dispatchEvent({ type: 'touchstart' });
    assert.equal(buttons[1].animations[0].animation.cancelled, true, 'a new press should cancel any unfinished release animation');
    harness.document.dispatchEvent({ type: 'touchend' });
    assert.equal(buttons[1].animations.length, 2, 'a second quick tap should also play its release animation');

    buttons[1].dispatchEvent({ type: 'pointerdown', pointerType: 'touch', pointerId: 7 });
    buttons[1].dispatchEvent({ type: 'touchstart' });
    harness.document.dispatchEvent({ type: 'pointerup', pointerId: 7 });
    harness.document.dispatchEvent({ type: 'touchend' });
    assert.equal(buttons[1].animations.length, 3, 'paired pointer and touch release events should not double-play the animation');

    buttons[1].dispatchEvent({ type: 'pointerdown', pointerType: 'mouse', pointerId: 8 });
    harness.document.dispatchEvent({ type: 'pointerup', pointerId: 8 });
    assert.equal(buttons[1].animations.length, 4, 'mouse release should also play the pop-up animation');
    assert.equal(buttons[1].animations[3].keyframes[0].transform, 'scale(1.08)', 'mouse release should spring from its desktop pressed scale');
});

test('the displayed feed avatar is the same image in the profile and restored on return even if its signature changes', async () => {
    const feedUrl = 'https://avatar.test/avatars/1/photo.webp?X-Amz-Signature=old';
    const profileUrl = 'https://avatar.test/avatars/1/photo.webp?X-Amz-Signature=new';
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: feed.map(item => ({ ...item, avatarUrl: feedUrl })),
        profileResponse: { avatarUrl: profileUrl, description: 'Profile loaded' },
        profilePages: { author: { '': { success: true, posts: feed.map(item => ({ ...item, avatarUrl: profileUrl })), nextCursor: null } } }
    });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const link = harness.postsElement.querySelectorAll('.community-home-post-avatar-link')[0];
    const sourceAvatar = link.querySelector('.community-home-avatar');
    const image = harness.images.find(item => item.src === feedUrl);
    assert.ok(image, 'feed should request its avatar');
    image.dispatchEvent({ type: 'load' });
    assert.equal(sourceAvatar.querySelector('img'), image);
    const originalImages = new Set(harness.images);
    link.click();
    const profileAvatar = harness.main.querySelector('.community-profile-avatar');
    assert.equal(profileAvatar.querySelector('img'), image, 'the already rendered image must be moved, not recreated');
    assert.equal(harness.main.querySelector('.community-profile-name').textContent, 'A community member');
    await waitFor(() => harness.main.querySelector('.community-profile-description')?.textContent === 'Profile loaded', 'profile response did not arrive');
    await waitFor(() => harness.profileIds().length === feed.length, 'profile posts did not load');
    assert.equal(profileAvatar.querySelector('img'), image, 'new signature for same avatar must not reset the image');
    const cardImages = harness.images.filter(item => !originalImages.has(item) && item.src === profileUrl);
    assert.equal(cardImages.length, feed.length, 'new-signature requests belong only to the new profile cards, not the profile avatar');
    cardImages.forEach(item => item.dispatchEvent({ type: 'load' }));
    const renderedImages = harness.profileList().querySelectorAll('.community-home-avatar').map(avatar => avatar.querySelector('img'));
    assert.equal(new Set(renderedImages).size, feed.length, 'profile cards have distinct avatar image nodes');
    assert.ok(renderedImages.every(item => cardImages.includes(item) && item !== image));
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

// Profile-list fixtures intentionally include posts absent from the global feed.
const profileOnly = { ...post('55555555-5555-4555-8555-555555555555', 'Only in this profile'), username: 'author' };
const profileSecond = { ...post('66666666-6666-4666-8666-666666666666', 'Another profile post'), username: 'author' };
const otherAuthorPost = { ...post('77777777-7777-4777-8777-777777777777', 'Different author'), username: 'other', author: 'Other' };
const ownPost = { ...post('88888888-8888-4888-8888-888888888888', 'My update'), username: 'viewer', author: 'Viewer' };
const ownSecond = { ...post('99999999-9999-4999-8999-999999999999', 'My other update'), username: 'viewer', author: 'Viewer' };
const profilePage = (posts, nextCursor = null) => ({ success: true, posts, nextCursor });
const listRequests = harness => harness.requests.filter(request => request.path === '/community-api/posts' && request.method === 'GET');
const authorRequests = harness => listRequests(harness).filter(request => request.searchParams.has('author'));
const profileMore = harness => harness.main.querySelector('.community-profile-posts-more');
const profileStatus = harness => harness.main.querySelector('.community-profile-posts-status');
function cardIn(container, id) {
    const card = container?.querySelectorAll('.community-home-post').find(item => item.dataset.postId === id);
    assert.ok(card, `expected card ${id}`);
    return card;
}
function profileCard(harness, id) { return cardIn(harness.profileList(), id); }
function action(card, name) {
    const button = card.querySelector(`[data-post-action="${name}"]`);
    assert.ok(button, `expected ${name} action`);
    return button;
}
function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}
function assertVisibleInDocument(element) {
    assert.ok(element && element.isConnected, 'confirmation dialog must be connected to the document');
    assert.equal(element.getAttribute('aria-hidden'), 'false');
    assert.ok(element.classList.contains('open'), 'confirmation dialog must be open');
    for (let node = element; node instanceof Element; node = node.parentElement) {
        assert.equal(node.hidden, false, 'no confirmation dialog ancestor may be hidden');
        assert.notEqual(node.style.display, 'none', 'no confirmation dialog ancestor may be display:none');
    }
}

 test('direct profile requests only that author and renders posts absent from the global feed', async () => {
    const harness = createHarness('https://example.test/community/profile/@author', {
        profilePages: { author: { '': profilePage([profileOnly, profileSecond]) } }
    });
    await waitFor(() => harness.profileIds().length === 2, 'author posts did not load');
    assert.deepEqual(harness.profileIds(), [profileOnly.id, profileSecond.id]);
    assert.deepEqual(harness.feedIds(), []);
    assert.equal(cardIn(harness.profileList(), profileOnly.id).querySelector('.community-home-post-content').textContent, profileOnly.content);
    assert.equal(listRequests(harness).length, 1, 'opening a profile must not fetch the global feed');
    const request = authorRequests(harness)[0];
    assert.equal(request.searchParams.get('author'), 'author');
    assert.equal(request.searchParams.get('limit'), '20');
    assert.equal(request.searchParams.has('cursor'), false);
    assert.equal(request.credentials, 'include');
    assert.equal(request.cache, 'no-store');
    assert.equal(harness.profileList().getAttribute('role'), 'feed');
    assert.equal(harness.profileList().getAttribute('aria-busy'), 'false');
    assert.equal(profileMore(harness).hidden, true);
    assert.equal(profileStatus(harness).hidden, true);
});

test('author pages use the returned cursor, append in order, and discard duplicates and other authors', async () => {
    const next = deferred();
    const cursor = 'cursor with + / and =';
    const harness = createHarness('https://example.test/community/profile/@author', {
        profileListResponse: ({ author, cursor: requested }) => {
            assert.equal(author, 'author');
            return requested === null ? profilePage([profileOnly], cursor) : next.promise;
        }
    });
    await waitFor(() => harness.profileIds().length === 1 && !profileMore(harness).hidden, 'first profile page did not load');
    profileMore(harness).click();
    await waitFor(() => authorRequests(harness).length === 2, 'next page request did not start');
    assert.equal(authorRequests(harness)[1].searchParams.get('cursor'), cursor);
    assert.equal(authorRequests(harness)[1].searchParams.get('author'), 'author');
    assert.equal(harness.profileList().getAttribute('aria-busy'), 'true');
    assert.deepEqual(harness.profileIds(), [profileOnly.id], 'already loaded cards remain during pagination');
    profileMore(harness).click();
    assert.equal(authorRequests(harness).length, 2, 'a disabled load-more control must not duplicate a request');
    next.resolve(profilePage([profileOnly, profileSecond, otherAuthorPost, profileSecond]));
    await waitFor(() => harness.profileList().getAttribute('aria-busy') === 'false', 'next page did not finish');
    assert.deepEqual(harness.profileIds(), [profileOnly.id, profileSecond.id]);
    assert.equal(profileMore(harness).hidden, true);
});

test('profile initial load and pagination failures expose retry and preserve the correct cursor', async () => {
    const attempts = new Map();
    const harness = createHarness('https://example.test/community/profile/@author', {
        profileListResponse: ({ cursor }) => {
            const key = cursor || '';
            const count = (attempts.get(key) || 0) + 1;
            attempts.set(key, count);
            if (count === 1) return { status: 503, response: { success: false } };
            return key ? profilePage([profileSecond]) : profilePage([profileOnly], 'next-page');
        }
    });
    await waitFor(() => !profileStatus(harness).hidden, 'initial load error did not appear');
    assert.match(profileStatus(harness).textContent, /could not be loaded/i);
    assert.equal(profileMore(harness).hidden, false);
    assert.match(profileMore(harness).textContent, /retry/i);
    profileMore(harness).click();
    await waitFor(() => harness.profileIds().length === 1 && profileStatus(harness).hidden, 'initial retry failed');
    assert.equal(authorRequests(harness)[1].searchParams.has('cursor'), false);
    profileMore(harness).click();
    await waitFor(() => !profileStatus(harness).hidden, 'pagination error did not appear');
    assert.deepEqual(harness.profileIds(), [profileOnly.id]);
    assert.match(profileMore(harness).textContent, /retry/i);
    profileMore(harness).click();
    await waitFor(() => harness.profileIds().length === 2 && profileStatus(harness).hidden, 'pagination retry failed');
    assert.deepEqual(harness.profileIds(), [profileOnly.id, profileSecond.id]);
    assert.deepEqual(authorRequests(harness).map(request => request.searchParams.get('cursor')), [null, null, 'next-page', 'next-page']);
});

for (const oldResponse of [profilePage([profileOnly]), { status: 503, response: { success: false } }]) {
    test(`late ${oldResponse.status ? 'failure' : 'success'} from another author cannot overwrite the active profile`, async () => {
        const first = deferred();
        const harness = createHarness('https://example.test/community?tab=feed', {
            feedPosts: [feed[0], otherAuthorPost],
            profileListResponse: ({ author }) => author === 'author' ? first.promise : profilePage([otherAuthorPost])
        });
        await waitFor(() => harness.feedIds().length === 2, 'feed did not load');
        harness.postsElement.querySelectorAll('.community-home-post-avatar-link')[0].click();
        await waitFor(() => authorRequests(harness).length === 1, 'first author request did not start');
        harness.window.history.back();
        await waitFor(() => harness.window.location.pathname === '/community', 'feed did not return');
        harness.postsElement.querySelectorAll('.community-home-post-avatar-link')[1].click();
        await waitFor(() => harness.profileIds().includes(otherAuthorPost.id), 'second author did not load');
        first.resolve(oldResponse);
        await settle();
        assert.equal(harness.window.location.pathname, '/community/profile/@other');
        assert.deepEqual(harness.profileIds(), [otherAuthorPost.id]);
        assert.equal(profileStatus(harness).hidden, true);
        assert.equal(profileMore(harness).hidden, true);
        assert.deepEqual(authorRequests(harness).map(request => request.searchParams.get('author')), ['author', 'other']);
    });
}

test('profile card likes use the authenticated viewer and update selected state and count', async () => {
    const harness = createHarness('https://example.test/community/profile/@author', {
        profilePages: { author: { '': profilePage([{ ...profileOnly, viewerReaction: 'like', likeCount: 4 }]) } }
    });
    await waitFor(() => harness.profileIds().length === 1, 'profile did not load');
    const like = action(profileCard(harness, profileOnly.id), 'like');
    assert.equal(like.getAttribute('aria-pressed'), 'true');
    assert.equal(like.classList.contains('is-selected'), true);
    assert.equal(like.querySelector('.community-home-post-action-count').textContent, '4');
    like.click();
    await waitFor(() => like.getAttribute('aria-pressed') === 'false', 'unlike did not update the card');
    assert.deepEqual(harness.requests.find(request => request.path.endsWith('/reaction')).body, { reaction: null });
    assert.equal(like.querySelector('.community-home-post-action-count').hidden, true);
    like.click();
    await waitFor(() => like.getAttribute('aria-pressed') === 'true', 'like did not update the card');
    assert.equal(like.querySelector('.community-home-post-action-count').textContent, '1');
});

test('own profile card menu opens connected visible hide/delete confirmations and deletion removes the card', async () => {
    const harness = createHarness('https://example.test/community/profile/@viewer', {
        profilePages: { viewer: { '': profilePage([ownPost, ownSecond]) } }
    });
    await waitFor(() => harness.profileIds().length === 2, 'own profile posts did not load');
    let card = profileCard(harness, ownPost.id);
    card.querySelector('.community-home-post-menu-toggle').click();
    const menu = card.querySelector('.community-home-post-menu');
    assert.equal(menu.hidden, false);
    card.querySelector('.community-home-post-visibility-toggle').click();
    const hideDialog = harness.document.getElementById('communityHideConfirmDialog');
    assertVisibleInDocument(hideDialog);
    assert.equal(harness.requests.some(request => request.method === 'PATCH'), false, 'opening confirmation must not change visibility');
    harness.document.getElementById('communityHideConfirmSubmit').click();
    await waitFor(() => !hideDialog.classList.contains('open'), 'hide confirmation did not close');
    const patch = harness.requests.find(request => request.method === 'PATCH');
    assert.equal(patch.path, `/community-api/posts/${ownPost.id}`);
    assert.deepEqual(patch.body, { isHidden: true });
    assert.match(card.querySelector('.community-home-post-visibility-toggle').textContent, /unhide/i);
    card.querySelector('.community-home-post-menu-toggle').click();
    card.querySelector('.community-home-post-delete').click();
    const deleteDialog = harness.document.getElementById('communityDeleteConfirmDialog');
    assertVisibleInDocument(deleteDialog);
    assert.equal(harness.requests.some(request => request.method === 'DELETE'), false, 'opening confirmation must not delete');
    harness.document.getElementById('communityDeleteConfirmSubmit').click();
    await waitFor(() => !deleteDialog.classList.contains('open'), 'delete confirmation did not close');
    assert.equal(harness.requests.find(request => request.method === 'DELETE').path, `/community-api/posts/${ownPost.id}`);
    assert.deepEqual(harness.profileIds(), [ownSecond.id], 'deleted card must disappear without removing other posts');
});

test('another author’s profile posts have no owner-only menu', async () => {
    const harness = createHarness('https://example.test/community/profile/@author', {
        profilePages: { author: { '': profilePage([profileOnly]) } }
    });
    await waitFor(() => harness.profileIds().length === 1, 'other author posts did not load');
    const card = profileCard(harness, profileOnly.id);
    assert.equal(card.querySelector('.community-home-post-menu-toggle'), null);
    assert.equal(card.querySelector('.community-home-post-menu'), null);
});

for (const trigger of ['content', 'comment']) {
    for (const control of ['arrow', 'browser', 'logo']) {
        for (const [layout, position] of [
            ['window', { windowX: 9, windowY: 487, main: 0 }],
            ['content', { windowX: 0, windowY: 0, main: 649 }]
        ]) {
            test(`profile ${trigger} opens its non-feed post in SPA and ${control} restores ${layout} scroll`, async () => {
                const profileUrl = 'https://example.test/community/profile/@author?source=profile&tag=feed#section';
                const harness = createHarness(profileUrl, {
                    withLogo: true,
                    profilePages: { author: { '': profilePage([profileOnly, profileSecond]) } }
                });
                await waitFor(() => harness.profileIds().length === 2, 'profile did not load');
                const originalLayout = harness.main.querySelector('.community-profile-layout');
                harness.window.scrollX = position.windowX;
                harness.window.scrollY = position.windowY;
                harness.main.scrollTop = position.main;
                const card = profileCard(harness, profileOnly.id);
                if (trigger === 'content') assert.equal(card.querySelector('.community-home-post-open').click(), false);
                else action(card, 'comment').click();
                await waitFor(() => harness.detailIds().includes(profileOnly.id) && !harness.detail.hidden, 'profile post did not open in detail');
                assert.equal(harness.window.location.pathname, '/community');
                assert.equal(harness.window.location.searchParams.get('post'), profileOnly.id);
                assert.equal(harness.window.history.state.communityDetailFromProfile, true);
                assert.equal(harness.window.scrollY, 0);
                assert.equal(harness.main.scrollTop, 0);
                assert.equal(harness.commentsSection.hidden, false);
                if (trigger === 'comment') {
                    await waitFor(() => Boolean(harness.commentsSection.scrollIntoViewOptions), 'comments were not brought into view');
                }
                assert.equal(harness.requests.some(request => request.path === `/community-api/posts/${profileOnly.id}`), false, 'the profile post is already cached');
                if (control === 'arrow') assert.equal(harness.back.click(), false);
                else if (control === 'browser') harness.window.history.back();
                else assert.equal(harness.logoImage.click(), false);
                await waitFor(() => harness.window.location.href === profileUrl && harness.main.querySelector('.community-profile-layout'), 'did not return to the original profile');
                await settle();
                assert.equal(harness.main.querySelector('.community-profile-layout'), originalLayout, 'restore the suspended profile layout');
                assert.deepEqual(harness.profileIds(), [profileOnly.id, profileSecond.id]);
                assert.equal(harness.detail.hidden, true);
                assert.equal(harness.window.scrollX, position.windowX);
                assert.equal(harness.window.scrollY, position.windowY);
                assert.equal(harness.main.scrollTop, position.main);
                assert.equal(authorRequests(harness).length, 1, 'return must not refetch or discard the profile list');
                assertNoRefresh(harness);
            });
        }
    }
}

test('opening a profile from post detail allows opening that same post again', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', {
        profilePages: { author: { '': profilePage([feed[0]]) } }
    });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    clickPost(harness, feed[0].id);
    await waitFor(() => harness.detailIds().includes(feed[0].id), 'initial detail did not load');
    harness.detail.querySelector('.community-home-post-avatar-link').click();
    await waitFor(() => harness.profileIds().includes(feed[0].id), 'profile from detail did not load');
    assert.equal(profileCard(harness, feed[0].id).querySelector('.community-home-post-open').click(), false);
    await waitFor(() => harness.window.location.searchParams.get('post') === feed[0].id && !harness.detail.hidden, 'the same post could not be opened again');
    assert.deepEqual(harness.detailIds(), [feed[0].id]);
    assert.deepEqual(harness.navigations, []);
});

test('interactions on the feed carry into the author profile', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', {
        profilePages: { author: { '': profilePage([feed[0]]) } }
    });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const card = cardIn(harness.postsElement, feed[0].id);
    const like = action(card, 'like');
    const save = action(card, 'save');
    like.click();
    await waitFor(() => like.getAttribute('aria-pressed') === 'true', 'feed like did not finish');
    save.click();
    await waitFor(() => save.getAttribute('aria-pressed') === 'true', 'feed save did not finish');
    card.querySelector('.community-home-post-avatar-link').click();
    await waitFor(() => harness.profileIds().includes(feed[0].id), 'profile did not load');
    const profile = profileCard(harness, feed[0].id);
    assert.equal(action(profile, 'like').getAttribute('aria-pressed'), 'true');
    assert.equal(action(profile, 'like').querySelector('.community-home-post-action-count').textContent, '1');
    assert.equal(action(profile, 'save').getAttribute('aria-pressed'), 'true');
});

test('interactions on an author profile remain visible when returning to an already loaded feed', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', {
        profilePages: { author: { '': profilePage([feed[0]]) } }
    });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    cardIn(harness.postsElement, feed[0].id).querySelector('.community-home-post-avatar-link').click();
    await waitFor(() => harness.profileIds().includes(feed[0].id), 'profile did not load');
    const card = profileCard(harness, feed[0].id);
    const like = action(card, 'like');
    const save = action(card, 'save');
    like.click();
    await waitFor(() => like.getAttribute('aria-pressed') === 'true', 'profile like did not finish');
    save.click();
    await waitFor(() => save.getAttribute('aria-pressed') === 'true', 'profile save did not finish');
    harness.window.history.back();
    await waitFor(() => harness.window.location.pathname === '/community' && harness.postsElement.isConnected, 'feed did not return');
    const returnedCard = cardIn(harness.postsElement, feed[0].id);
    assert.equal(action(returnedCard, 'like').getAttribute('aria-pressed'), 'true', 'feed must reflect profile like without a reload');
    assert.equal(action(returnedCard, 'like').querySelector('.community-home-post-action-count').textContent, '1');
    assert.equal(action(returnedCard, 'save').getAttribute('aria-pressed'), 'true', 'feed must reflect profile bookmark');
});

 test('own composer avatar returns as the same image after profile posts finish loading', async () => {
    const avatarUrl = 'https://avatar.test/avatars/viewer.webp?X-Amz-Signature=unchanged';
    const harness = createHarness('https://example.test/community?tab=feed', {
        viewerAvatarUrl: avatarUrl,
        profileResponse: { username: 'viewer', nickname: 'Viewer', avatarUrl },
        profilePages: { viewer: { '': profilePage([ownPost]) } }
    });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const image = harness.images.find(item => item.src === avatarUrl);
    assert.ok(image, 'composer avatar should be requested');
    image.dispatchEvent({ type: 'load' });
    assert.equal(harness.viewerAvatar.querySelector('img'), image);
    const countBefore = harness.images.filter(item => item.src === avatarUrl).length;
    harness.viewerAvatar.click();
    assert.equal(harness.main.querySelector('.community-profile-avatar').querySelector('img'), image);
    await waitFor(() => harness.profileIds().includes(ownPost.id), 'own profile posts did not finish loading');
    assert.equal(harness.main.querySelector('.community-profile-avatar').querySelector('img'), image, 'profile keeps the borrowed composer image after the list response');
    harness.window.history.back();
    await waitFor(() => harness.window.location.pathname === '/community' && harness.viewerAvatar.isConnected, 'feed did not return');
    await settle();
    assert.equal(harness.viewerAvatar.querySelector('img'), image, 'the original image node must return to the composer');
    assert.equal(harness.images.filter(item => item.src === avatarUrl).length, countBefore, 'the borrowed composer avatar must not be requested again');
});

 test('IntersectionObserver auto-loads profile pages and exposes manual retry after failure', async () => {
    let nextAttempts = 0;
    const harness = createHarness('https://example.test/community/profile/@author', {
        intersectionObserver: true,
        profileListResponse: ({ cursor }) => {
            if (!cursor) return profilePage([profileOnly], 'automatic-next');
            nextAttempts += 1;
            return nextAttempts === 1
                ? { status: 503, response: { success: false } }
                : profilePage([profileSecond]);
        }
    });
    await waitFor(() => harness.profileIds().length === 1 && !profileMore(harness).hidden, 'first profile page did not load');
    const more = profileMore(harness);
    assert.equal(more.classList.contains('is-auto-load'), true, 'the observed sentinel must be visually hidden');
    assert.equal(more.getAttribute('aria-hidden'), 'true');
    assert.equal(more.tabIndex, -1);
    const observer = harness.observers.find(item => !item.disconnected && item.targets.has(more));
    assert.ok(observer, 'the pagination sentinel must be observed');
    assert.equal(observer.settings.rootMargin, '200px');
    observer.trigger(more, false);
    assert.equal(authorRequests(harness).length, 1, 'non-intersecting sentinel does not load the next page');
    observer.trigger(more);
    await waitFor(() => !profileStatus(harness).hidden, 'automatic pagination failure did not appear');
    assert.equal(authorRequests(harness)[1].searchParams.get('cursor'), 'automatic-next');
    assert.deepEqual(harness.profileIds(), [profileOnly.id]);
    assert.equal(more.hidden, false);
    assert.equal(more.classList.contains('is-auto-load'), false, 'a failed request must show its retry control');
    assert.equal(more.getAttribute('aria-hidden'), 'false');
    assert.equal(more.tabIndex, 0);
    assert.match(more.textContent, /retry/i);
    assert.equal(harness.observers.some(item => !item.disconnected && item.targets.has(more)), false, 'errors must not create an automatic retry loop');
    more.click();
    await waitFor(() => harness.profileIds().length === 2 && profileStatus(harness).hidden, 'manual retry did not append the next page');
    assert.equal(authorRequests(harness)[2].searchParams.get('cursor'), 'automatic-next');
    assert.deepEqual(harness.profileIds(), [profileOnly.id, profileSecond.id]);
    assert.equal(more.hidden, true);
});

test('an old list response from a prior visit cannot replace a newer visit to the same author', async () => {
    const old = deferred();
    let calls = 0;
    const harness = createHarness('https://example.test/community?tab=feed', {
        profileListResponse: () => ++calls === 1 ? old.promise : profilePage([profileSecond])
    });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    harness.postsElement.querySelectorAll('.community-home-post-avatar-link')[0].click();
    await waitFor(() => authorRequests(harness).length === 1, 'first profile list did not start');
    harness.window.history.back();
    await waitFor(() => harness.window.location.pathname === '/community', 'feed did not return');
    harness.postsElement.querySelectorAll('.community-home-post-avatar-link')[0].click();
    await waitFor(() => harness.profileIds().includes(profileSecond.id), 'second profile visit did not load');
    old.resolve(profilePage([profileOnly], 'stale-cursor'));
    await settle();
    assert.deepEqual(harness.profileIds(), [profileSecond.id]);
    assert.equal(profileMore(harness).hidden, true, 'stale cursor must not replace the current state');
    assert.equal(harness.profileList().getAttribute('aria-busy'), 'false');
});
