const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const scriptPath = path.join(__dirname, '..', 'community-home-feed-footer.js');
const feedScript = fs.readFileSync(scriptPath, 'utf8');

// A deliberately small DOM for the APIs used by this script. The production
// script runs unmodified: navigation is driven by bubbled clicks and popstate,
// and the assertions read the rendered cards rather than private variables.
class EventTarget {
    constructor() { this.listeners = new Map(); }
    addEventListener(type, listener) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(listener);
    }
    dispatchEvent(event) {
        event.target = this;
        event.defaultPrevented = false;
        event.preventDefault = () => { event.defaultPrevented = true; };
        const path = [];
        for (let node = this; node; node = event.bubbles ? node.parentNode : null) path.push(node);
        for (const node of path) {
            event.currentTarget = node;
            for (const listener of node.listeners.get(event.type) || []) listener.call(node, event);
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
    get isConnected() { return this.ownerDocument.documentElement.contains(this); }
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
        this.append(...children);
    }
    remove() {
        if (!this.parentNode) return;
        this.parentNode.children = this.parentNode.children.filter(child => child !== this);
        this.parentNode = null;
    }
    matches(selector) {
        if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
        const action = selector.match(/^\[data-post-action="([^"]+)"\]$/);
        if (action) return this.dataset.postAction === action[1];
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

function createHarness(initialUrl = 'https://example.test/community') {
    const document = new Document();
    const main = document.add('mainContent', document.body, 'main');
    const form = document.add('communityPostForm', main, 'form');
    document.add('communityPostContent', form, 'textarea');
    document.add('communityComposeOpen', main, 'button');
    const composer = document.add('communityPostDialog', main);
    document.add('composerDialog', composer, 'section', 'language-dialog');
    const comments = document.add('communityCommentsDialog', main);
    document.add('commentsDialog', comments, 'section', 'community-home-comments-dialog');
    for (const id of [
        'communityComposeClose', 'communityHideConfirmDialog', 'communityHideConfirmHeading',
        'communityHideConfirmDescription', 'communityHideConfirmClose', 'communityHideConfirmCancel',
        'communityHideConfirmSubmit', 'communityHideConfirmStatus', 'communityDeleteConfirmDialog',
        'communityDeleteConfirmClose', 'communityDeleteConfirmCancel', 'communityDeleteConfirmSubmit',
        'communityDeleteConfirmStatus', 'communityPostSubmit', 'communityPostStatus',
        'communityPostStatusMessage', 'communityPostRegistrationLink', 'communityPostDialogStatus',
        'communityViewerAvatar', 'communityPostsStatus', 'communityPostsStatusMessage',
        'communityPostsRegistrationLink', 'communityCommentsDialogHeading', 'communityCommentsCount',
        'communityCommentsClose', 'communityCommentsPanel'
    ]) document.add(id, main);
    const detail = document.add('communityPostDetail', main, 'section');
    detail.hidden = true;
    const back = document.add('communityPostDetailBack', detail, 'a');
    document.add('communityPostDetailStatus', detail, 'p');
    const detailContent = document.add('communityPostDetailContent', detail);
    const postsElement = document.add('communityPosts', main);

    const window = new EventTarget();
    window.location = new URL(initialUrl);
    window.SiteI18n = { locale: 'en' };
    window.scrollX = 0;
    window.scrollY = 0;
    window.scrollTo = (x, y) => { window.scrollX = x; window.scrollY = y; };
    window.getSelection = () => ({ isCollapsed: true });
    window.requestAnimationFrame = callback => queueMicrotask(callback);
    window.setTimeout = setTimeout;
    window.clearTimeout = clearTimeout;
    const entries = [{ url: window.location.href, state: null }];
    let historyIndex = 0;
    window.history = {
        get state() { return entries[historyIndex].state; },
        pushState(state, _unused, url) {
            entries.splice(historyIndex + 1);
            entries.push({ state, url: new URL(url, window.location.href).href });
            historyIndex += 1;
            window.location = new URL(entries[historyIndex].url);
        },
        replaceState(state, _unused, url) {
            entries[historyIndex] = { state, url: new URL(url, window.location.href).href };
            window.location = new URL(entries[historyIndex].url);
        },
        back() {
            if (historyIndex === 0) throw new Error('No previous history entry');
            historyIndex -= 1;
            window.location = new URL(entries[historyIndex].url);
            queueMicrotask(() => window.dispatchEvent({ type: 'popstate', bubbles: false }));
        }
    };

    const requests = [];
    const fetch = async (input, options = {}) => {
        const url = new URL(input, window.location.origin);
        requests.push({ path: url.pathname, method: options.method || 'GET' });
        let data;
        if (url.pathname === '/community-api/posts' && options.method === 'GET') {
            data = { success: true, posts: structuredClone(feed), viewer: { username: 'viewer' }, nextCursor: null };
        } else if (url.pathname === `/community-api/posts/${outsidePost.id}` && options.method === 'GET') {
            data = { success: true, post: structuredClone(outsidePost) };
        } else {
            throw new Error(`Unexpected request: ${options.method} ${url.pathname}`);
        }
        return { ok: true, status: 200, async json() { return data; } };
    };
    vm.runInNewContext(feedScript, { window, document, Element, URL, fetch, navigator: {} }, { filename: scriptPath });
    const cardIds = container => container.querySelectorAll('.community-home-post').map(card => card.dataset.postId);
    return { window, detail, back, postsElement, requests, feedIds: () => cardIds(postsElement), detailIds: () => cardIds(detailContent) };
}

async function waitFor(predicate, message) {
    for (let attempt = 0; attempt < 30; attempt += 1) {
        if (predicate()) return;
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail(message);
}

function clickPost(harness, id) {
    const content = harness.postsElement.querySelectorAll('.community-home-post-open')
        .find(element => element.dataset.postId === id);
    assert.ok(content, `expected a clickable feed post ${id}`);
    assert.equal(content.click(), false, 'the script should intercept the click');
}

function assertOnlyRequests(harness, expectedPaths) {
    assert.deepEqual(harness.requests.map(request => `${request.method} ${request.path}`), expectedPaths);
}

const listRequest = 'GET /community-api/posts';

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
    assertOnlyRequests(harness, [listRequest]);
});

test('directly loading a post outside the feed does not add it to or reorder the returned feed', async () => {
    const harness = createHarness(`https://example.test/community?post=${outsidePost.id}`);
    await waitFor(() => harness.detailIds().includes(outsidePost.id), 'deep-linked detail did not load');
    assert.equal(harness.detail.hidden, false);
    assert.deepEqual(harness.detailIds(), [outsidePost.id]);
    assertOnlyRequests(harness, [listRequest, `GET /community-api/posts/${outsidePost.id}`]);

    assert.equal(harness.back.click(), false);
    await waitFor(() => harness.detail.hidden && harness.feedIds().length >= feed.length, 'feed did not return from deep link');
    assert.equal(harness.window.location.searchParams.has('post'), false);
    assert.deepEqual(harness.feedIds(), feedIds, 'the pre-existing feed must remain exactly in API order');
    assertOnlyRequests(harness, [listRequest, `GET /community-api/posts/${outsidePost.id}`]);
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
    assertOnlyRequests(harness, [listRequest]);
});
