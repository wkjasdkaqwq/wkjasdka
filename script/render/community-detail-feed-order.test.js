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
        event.preventDefault = () => { if (event.cancelable !== false) event.defaultPrevented = true; };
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
        this.style = {
            setProperty(name, value) { this[name] = String(value); },
            removeProperty(name) { delete this[name]; }
        };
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
    insertBefore(child, reference) {
        if (child.parentNode) child.remove();
        const index = this.children.indexOf(reference);
        if (index < 0) throw new Error('Reference is not a child');
        child.parentNode = this;
        this.children.splice(index, 0, child);
        return child;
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
    cloneNode(deep = false) {
        // A cloned, already-loaded <img> can be displayed without a second
        // synthetic load event. Event listeners are not copied by the DOM.
        const clone = this.ownerDocument.createElement(this.tagName);
        clone.className = this.className;
        clone.dataset = { ...this.dataset };
        clone.attributes = new Map(this.attributes);
        clone.style = { ...this.style };
        clone._textContent = this._textContent;
        for (const name of ['id', 'src', 'alt', 'loading', 'referrerPolicy', 'href']) {
            if (name in this) clone[name] = this[name];
        }
        if (deep) clone.append(...this.children.map(child => child.cloneNode(true)));
        return clone;
    }
    contains(other) {
        for (let node = other; node; node = node.parentNode) if (node === this) return true;
        return false;
    }
    focus() { this.ownerDocument.activeElement = this; }
    click() { return this.disabled ? true : this.dispatchEvent({ type: 'click', bubbles: true, button: 0 }); }
}

class TextNode {
    constructor(value) {
        this.nodeType = 3;
        this.textContent = String(value ?? '');
        this.parentNode = null;
        this.children = [];
    }
    matches() { return false; }
    remove() {
        if (!this.parentNode) return;
        this.parentNode.children = this.parentNode.children.filter(child => child !== this);
        this.parentNode = null;
    }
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
    createTextNode(value) { return new TextNode(value); }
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
    id, content, author: 'A community member', username: 'author', handle: 'author',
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

function createSessionStorage() {
    const values = new Map();
    return {
        get length() { return values.size; },
        key: index => [...values.keys()][index] ?? null,
        getItem: key => values.has(String(key)) ? values.get(String(key)) : null,
        setItem: (key, value) => values.set(String(key), String(value)),
        removeItem: key => values.delete(String(key)),
        clear: () => values.clear()
    };
}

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
    const notificationButton = document.add('communityNotificationsButton', document.body, 'button');
    const main = document.add('mainContent', document.body, 'main');
    const homeLayout = document.add('testCommunityHomeLayout', main, 'div', 'community-home-layout');
    const page = document.add('testCommunityPage', homeLayout, 'div', 'community-home-page');
    const friendPage = document.add('communityFriendTabView', main, 'section', 'community-tab-page');
    for (const option of ['friend', 'request', 'search', 'setting']) {
        const link = document.createElement('a');
        link.className = 'community-friend-option-link';
        link.dataset.communityFriendOption = option;
        friendPage.append(link);
    }
    const friendPanel = document.add('communityFriendListPanel', friendPage, 'div', 'community-friend-list-panel');
    const friendRequestsPanel = document.add('communityFriendRequestsPanel', friendPage, 'div', 'community-friend-list-panel');
    const friendSearchPanel = document.add('communityFriendSearchPanel', friendPage, 'div', 'community-friend-list-panel');
    const friendSearchInput = document.add('communityFriendSearchInput', friendSearchPanel, 'input');
    friendSearchInput.setAttribute('type', 'search');
    friendSearchInput.setAttribute('data-i18n-placeholder', 'communityFriendSearchPlaceholder');
    const friendRequestsStatus = document.add('communityFriendRequestsStatus', friendRequestsPanel, 'p');
    const friendRequestsRetry = document.add('communityFriendRequestsRetry', friendRequestsPanel, 'button');
    const friendRequestsList = document.add('communityFriendRequestsList', friendRequestsPanel, 'div');
    const groupPage = document.add('communityGroupTabView', main, 'section', 'community-tab-page');
    const notificationPage = document.add('communityNotificationTabView', main, 'section', 'community-tab-page');
    const notificationStatus = document.add('communityNotificationStatus', notificationPage, 'p');
    const notificationRetry = document.add('communityNotificationRetry', notificationPage, 'button');
    const notificationList = document.add('communityNotificationList', notificationPage, 'div');
    const notificationEmpty = document.add('communityNotificationEmpty', notificationPage, 'div');
    const notificationPermissionPrompt = document.add('communityNotificationPermissionPrompt', notificationPage, 'div');
    const notificationPermissionStatus = document.add('communityNotificationPermissionStatus', notificationPermissionPrompt, 'p');
    const notificationPermissionAllow = document.add('communityNotificationPermissionAllow', notificationPermissionPrompt, 'button');
    const notificationPermissionClose = document.add('communityNotificationPermissionClose', notificationPermissionPrompt, 'button');
    const friendStatus = document.add('communityFriendStatus', friendPanel, 'p');
    const friendRetry = document.add('communityFriendRetry', friendPanel, 'button');
    const friendList = document.add('communityFriendList', friendPanel, 'div');
    friendPage.hidden = groupPage.hidden = true;
    friendPanel.hidden = friendRequestsPanel.hidden = friendSearchPanel.hidden = true;
    notificationPage.hidden = notificationStatus.hidden = notificationRetry.hidden = notificationEmpty.hidden = true;
    notificationPermissionPrompt.hidden = true;
    friendStatus.hidden = friendRetry.hidden = true;
    friendRequestsStatus.hidden = friendRequestsRetry.hidden = true;
    const bottomNav = document.add('testBottomNav', document.body, 'nav');
    const tabLinks = {};
    for (const tab of ['feed', 'friend', 'group']) {
        const link = document.add(`testTab-${tab}`, bottomNav, 'a', 'community-home-bottom-nav-item');
        link.dataset.communityTab = tab;
        link.href = `/community?tab=${tab}`;
        tabLinks[tab] = link;
    }
    const dislikeHintCard = document.add('communityDislikeHintCard', document.body, 'aside', 'community-dislike-hint');
    dislikeHintCard.hidden = true;
    dislikeHintCard.inert = true;
    dislikeHintCard.setAttribute('aria-hidden', 'true');
    document.add('communityDislikeHintMessage', dislikeHintCard, 'p', 'community-dislike-hint-message');
    document.add('communityDislikeHintDontShowAgain', dislikeHintCard, 'button', 'community-dislike-hint-dismiss');
    document.add('communityDislikeHintClose', dislikeHintCard, 'button', 'community-dislike-hint-close');
    const friendRequestToast = document.add('communityFriendRequestToast', document.body, 'aside');
    friendRequestToast.offsetWidth = friendRequestToast.clientWidth = 320;
    friendRequestToast.hidden = true;
    friendRequestToast.inert = true;
    friendRequestToast.setAttribute('aria-hidden', 'true');
    const friendRequestToastMessage = document.add('communityFriendRequestToastMessage', friendRequestToast, 'p');
    const friendRequestToastUndo = document.add('communityFriendRequestToastUndo', friendRequestToast, 'button');
    const friendRequestToastClose = document.add('communityFriendRequestToastClose', friendRequestToast, 'button');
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
        location.replace = destination => navigations.push({ type: 'replace', url: destination });
        return location;
    };
    window.location = makeLocation(initialUrl);
    window.top = window.self = window;
    window.communityAuthenticatedUsername = options.authenticatedUsername || '';
    window.navigator = { userAgent: options.userAgent || '' };
    window.SiteI18n = options.noInitialI18n ? null : { locale: 'en' };
    window.scrollX = options.initialScroll?.windowX ?? 0;
    window.scrollY = options.initialScroll?.windowY ?? 0;
    main.scrollTop = options.initialScroll?.main ?? 0;
    const sessionStorage = options.sessionStorage || createSessionStorage();
    window.sessionStorage = sessionStorage;
    document.referrer = options.referrer || '';
    const localStorage = options.localStorage || createSessionStorage();
    window.localStorage = localStorage;
    const notificationPermissionRequests = [];
    if (!options.notificationUnsupported) {
        let notificationPermission = options.notificationPermission || 'default';
        window.Notification = {
            get permission() { return notificationPermission; },
            set permission(value) { notificationPermission = value; },
            requestPermission() {
                notificationPermissionRequests.push('requested');
                notificationPermission = options.notificationPermissionResult || 'granted';
                return Promise.resolve(notificationPermission);
            }
        };
    }
    window.CommunityWebPush = options.communityWebPush || {
        async subscribe() {
            if (!window.Notification) {
                throw Object.assign(new Error('unsupported'), { feedbackKey: 'communityNotificationPermissionUnsupported' });
            }
            let permission = window.Notification.permission;
            if (permission === 'default') permission = await window.Notification.requestPermission();
            if (permission !== 'granted') {
                throw Object.assign(new Error('blocked'), { feedbackKey: 'communityNotificationPermissionBlocked' });
            }
            return { endpoint: 'https://push.example.test/subscription' };
        },
        async syncExistingSubscription() {
            return options.pushSubscriptionExists === true;
        }
    };
    const navigationType = options.navigationType === undefined ? 'navigate' : options.navigationType;
    const performance = {
        getEntriesByType: type => type === 'navigation' && navigationType !== null
            ? [{ entryType: 'navigation', type: navigationType }] : []
    };
    if (options.legacyNavigationType !== undefined) performance.navigation = { type: options.legacyNavigationType };
    window.performance = performance;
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
    let selection = { isCollapsed: true, rangeCount: 0 };
    window.getSelection = () => selection;
    window.getComputedStyle = element => ({ backgroundSize: element.style.backgroundSize || '0% 100%' });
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
    const runTimer = delay => {
        const entry = [...timers.entries()].find(([, timer]) => timer.delay === delay);
        if (!entry) return false;
        const [id, timer] = entry;
        timers.delete(id);
        timer.callback();
        return true;
    };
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
        ? options.historyEntries.map(entry => ({ url: entry.url, state: entry.state || null, sameDocument: entry.sameDocument !== false }))
        : [{ url: window.location.href, state: null, sameDocument: true }];
    let historyIndex = options.historyIndex ?? entries.length - 1;
    assert.ok(historyIndex >= 0 && historyIndex < entries.length, 'history index must point to a fixture entry');
    window.location = makeLocation(entries[historyIndex].url);
    const historyCalls = [];
    const navigationCalls = [];
    const entryKeys = new WeakMap();
    let nextKey = 0;
    const keyFor = entry => {
        if (!entryKeys.has(entry)) entryKeys.set(entry, `entry-${++nextKey}`);
        return entryKeys.get(entry);
    };

    // This optional mock implements the traversal subset of the Navigation API:
    // navigate fires before the current entry changes, and popstate after it.
    // History API state is intentionally NOT NavigationHistoryEntry.getState().
    const navigation = options.navigationApi ? new EventTarget() : null;
    const visibleEntries = () => {
        const origin = new URL(entries[historyIndex].url).origin;
        let start = historyIndex;
        let end = historyIndex + 1;
        while (start > 0 && new URL(entries[start - 1].url).origin === origin) start -= 1;
        while (end < entries.length && new URL(entries[end].url).origin === origin) end += 1;
        return entries.slice(start, end);
    };
    const navigationEntry = entry => ({
        key: keyFor(entry),
        id: keyFor(entry),
        index: visibleEntries().indexOf(entry),
        url: entry.url,
        sameDocument: entry.sameDocument,
        getState: () => undefined
    });
    if (navigation) {
        navigation.entries = () => visibleEntries().map(navigationEntry);
        Object.defineProperty(navigation, 'currentEntry', { get: () => navigationEntry(entries[historyIndex]) });
        window.navigation = navigation;
    }
    const performTraversal = target => {
        const destination = entries[target];
        if (navigation) {
            navigation.dispatchEvent({
                type: 'navigate', navigationType: 'traverse', destination: navigationEntry(destination),
                canIntercept: true, cancelable: false, hashChange: false, userInitiated: true
            });
        }
        historyIndex = target;
        window.location = makeLocation(destination.url);
        window.dispatchEvent({ type: 'popstate', bubbles: false, state: destination.state });
    };
    if (navigation) {
        navigation.traverseTo = key => {
            const destination = visibleEntries().find(entry => keyFor(entry) === key);
            if (!destination) throw new Error(`Unknown navigation key: ${key}`);
            navigationCalls.push({ type: 'traverseTo', key, url: destination.url });
            let resolveCommitted;
            let resolveFinished;
            const committed = new Promise(resolve => { resolveCommitted = resolve; });
            const finished = new Promise(resolve => { resolveFinished = resolve; });
            queueMicrotask(() => {
                performTraversal(entries.indexOf(destination));
                resolveCommitted(navigation.currentEntry);
                resolveFinished(navigation.currentEntry);
            });
            return { committed, finished };
        };
    }
    window.history = {
        get state() { return entries[historyIndex].state; },
        pushState(state, _unused, url) {
            historyCalls.push('pushState');
            entries.splice(historyIndex + 1);
            entries.push({ state, url: new URL(url, window.location.href).href, sameDocument: true });
            historyIndex += 1;
            window.location = makeLocation(entries[historyIndex].url);
        },
        replaceState(state, _unused, url) {
            historyCalls.push('replaceState');
            const previous = entries[historyIndex];
            entries[historyIndex] = { state, url: new URL(url, window.location.href).href, sameDocument: previous.sameDocument };
            entryKeys.set(entries[historyIndex], keyFor(previous));
            window.location = makeLocation(entries[historyIndex].url);
        },
        back() {
            historyCalls.push('back');
            if (historyIndex === 0) return;
            if (navigation) queueMicrotask(() => performTraversal(historyIndex - 1));
            else {
                historyIndex -= 1;
                window.location = makeLocation(entries[historyIndex].url);
                queueMicrotask(() => window.dispatchEvent({ type: 'popstate', bubbles: false, state: entries[historyIndex].state }));
            }
        },
        forward() {
            historyCalls.push('forward');
            if (historyIndex >= entries.length - 1) return;
            if (navigation) queueMicrotask(() => performTraversal(historyIndex + 1));
            else {
                historyIndex += 1;
                window.location = makeLocation(entries[historyIndex].url);
                queueMicrotask(() => window.dispatchEvent({ type: 'popstate', bubbles: false, state: entries[historyIndex].state }));
            }
        }
    };

    const requests = [];
    const pendingProfileResponses = [];
    const pendingFeedResponses = [];
    const pendingCommentsResponses = [];
    const pendingFriendRequestResponses = [];
    const viewerAvatarUrl = options.viewerAvatarUrl || null;
    const viewer = {
        username: options.viewerUsername || 'viewer',
        handle: options.viewerHandle || options.viewerUsername || 'viewer',
        avatarUrl: viewerAvatarUrl
    };
    const serverInteractions = new Map();
    const deletedIds = new Set();
    const snapshotPosts = items => structuredClone(items.filter(item => !deletedIds.has(item.id)))
        .map(item => Object.assign(item, serverInteractions.get(item.id) || {}));
    let notificationCallIndex = 0;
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
        if (url.pathname === '/community-api/push-subscriptions/diagnostics' && requestOptions.method === 'POST') {
            if (options.diagnosticsRequest) return options.diagnosticsRequest(request);
            data = { success: true };
        } else if (url.pathname === '/community-api/friend-requests' && requestOptions.method === 'GET') {
            const responseIndex = notificationCallIndex++;
            const configuredResponses = options.notificationResponses;
            const configured = Array.isArray(configuredResponses)
                ? configuredResponses[Math.min(responseIndex, configuredResponses.length - 1)]
                : options.notificationResponse;
            if (configured) {
                status = configured.status || 200;
                data = configured.response;
            } else {
                data = { success: true, notifications: options.notifications || [], friends: options.friends || [] };
            }
        } else if (url.pathname === '/community-api/friend-requests' && requestOptions.method === 'POST') {
            if (options.deferFriendRequestResponses) {
                const result = await new Promise(resolve => pendingFriendRequestResponses.push(resolve));
                status = result.status || 200;
                data = result.response;
            } else if (options.friendRequestResponse) {
                status = options.friendRequestResponse.status || 200;
                data = options.friendRequestResponse.response;
            } else {
                status = 201;
                data = { success: true, status: 'pending', outcome: 'sent' };
            }
        } else if (url.pathname.startsWith('/community-api/posts/profile/') && requestOptions.method === 'GET') {
            if (options.profileRequestError) throw new Error('Simulated profile network failure');
            data = {
                success: true,
                username: decodeURIComponent(url.pathname.split('/').at(-1)),
                handle: decodeURIComponent(url.pathname.split('/').at(-1)),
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
                        posts: (options.feedPosts || feed).filter(item => item.handle.toLowerCase() === author.toLowerCase()),
                        nextCursor: null
                    };
                }
            } else {
                const sourcePosts = options.feedPosts || feed;
                data = url.searchParams.get('saved') === 'true'
                    ? { success: true, posts: options.savedFeedPosts || sourcePosts.filter(item => item.isSaved === true), nextCursor: options.savedNextCursor || null }
                    : { success: true, posts: sourcePosts, nextCursor: null };
                if (options.deferFeedResponses) data = await new Promise(resolve => pendingFeedResponses.push(resolve));
            }
            data = { viewer, ...data, posts: snapshotPosts(data.posts || []) };
        } else if (/^\/community-api\/posts\/[0-9a-f-]+\/comments$/.test(url.pathname) && requestOptions.method === 'GET') {
            data = options.commentsResponse || { success: true, comments: [], hasMore: false, commentCount: 0 };
            if (options.deferCommentsResponses) data = await new Promise(resolve => pendingCommentsResponses.push(resolve));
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
    const clock = options.now === undefined ? Date : class extends Date { static now() { return options.now; } };
    const context = vm.createContext({ window, document, Element, URL, fetch, navigator: window.navigator, performance, sessionStorage, Date: clock });
    vm.runInContext(feedScript, context, { filename: scriptPath });
    if (options.withLogo) {
        assert.ok(logoScript, 'expected the Community homepage Logo inline script');
        vm.runInContext(logoScript, context, { filename: `${homePath}:logo-inline` });
    }
    const cardIds = container => container.querySelectorAll('.community-home-post').map(card => card.dataset.postId);
    return {
        window, document, main, homeLayout, logo, logoImage, loading, loadingLogo, detail, back, postsElement, commentsSection,
        page, friendPage, friendPanel, friendRequestsPanel, friendSearchPanel, friendSearchInput, friendRequestsStatus, friendRequestsRetry,
        friendRequestsList, groupPage, friendStatus, friendRetry, friendList,
        notificationButton, notificationPage, notificationStatus, notificationRetry,
        notificationList, notificationEmpty, notificationPermissionPrompt, notificationPermissionStatus, notificationPermissionAllow,
        notificationPermissionClose, notificationPermissionRequests, tabLinks, sessionStorage, localStorage, dislikeHintCard,
        friendRequestToast, friendRequestToastMessage, friendRequestToastUndo, friendRequestToastClose,
        viewerAvatar: document.getElementById('communityViewerAvatar'), images, historyEntries: entries,
        requests, navigations, navigationCalls, scrollCalls, historyCalls, timers, runTimer, runTimers, resolveDetail, pendingProfileResponses,
        setSelection: value => { selection = value; },
        pendingFeedResponses, pendingCommentsResponses, pendingFriendRequestResponses, observers,
        historyIndex: () => historyIndex,
        feedIds: () => cardIds(postsElement), detailIds: () => cardIds(detailContent),
        profileList: () => main.querySelector('.community-profile-posts'),
        profileIds: () => main.querySelector('.community-profile-posts') ? cardIds(main.querySelector('.community-profile-posts')) : []
    };
}

function communicationFriendCards(harness) {
    return harness.friendList.children[2]?.querySelectorAll('.community-friend-item') || [];
}

function communicationFriendGroups(harness) {
    return harness.friendList.children[2]?.querySelectorAll('.community-friend-letter-group') || [];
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

function tapDislike(button, pointerId = 7) {
    const pointer = { bubbles: true, pointerId, pointerType: 'touch', isPrimary: true, button: 0, clientX: 20, clientY: 20 };
    button.dispatchEvent({ type: 'pointerdown', ...pointer });
    button.dispatchEvent({ type: 'pointerup', ...pointer });
    button.dispatchEvent({ type: 'click', bubbles: true, detail: 1 });
}

function assertOnlyRequests(harness, expectedPaths) {
    // Legacy route assertions describe the global feed and detail requests only.
    assert.deepEqual(harness.requests
        .filter(request => !(request.method === 'GET' && request.path === '/community-api/posts' && request.searchParams.has('author')))
        .map(request => `${request.method} ${request.path}`), expectedPaths);
}

const listRequest = 'GET /community-api/posts';

test('the /community/profile/me alias resolves to the current viewer community profile', async () => {
    const harness = createHarness('https://example.test/community/profile/me?tag=description&from=sponsor#profile', {
        viewerUsername: 'account-user', viewerHandle: 'community-handle', feedPosts: []
    });
    await waitFor(() => new URL(harness.window.location.href).pathname === '/community/profile/@community-handle',
        'the self-profile alias should resolve using the authenticated viewer handle');
    assert.equal(new URL(harness.window.location.href).search, '?tag=description&from=sponsor');
    assert.equal(new URL(harness.window.location.href).hash, '#profile');
    assert.ok(harness.runTimer(0), 'the resolved route should trigger the existing profile renderer');
    await waitFor(() => Boolean(harness.main.querySelector('.community-profile-layout'))
        && harness.requests.some(request => request.path === '/community-api/posts/profile/community-handle'),
    'the current viewer profile should load after resolving the alias');
    assert.ok(harness.historyCalls.includes('replaceState'), 'resolving the alias should not add a duplicate history entry');
});

for (const tab of ['event', 'activity']) {
    test(`refreshing /community?tab=${tab} restores the blank sidebar view without changing its URL`, async () => {
        const harness = createHarness(`https://example.test/community?tab=${tab}`, { feedPosts: [] });
        await waitFor(() => harness.main.dataset.communityTab === 'sidebar',
            `the ${tab} route should resolve to the sidebar view on a fresh page load`);

        const currentUrl = new URL(harness.window.location.href);
        assert.equal(currentUrl.pathname, '/community');
        assert.equal(currentUrl.search, `?tab=${tab}`);
        assert.equal(harness.main.dataset.communityTab, 'sidebar');
    });
}

for (const tab of ['friend', 'group']) {
    test(`${tab} tab releases the full-width home layout so its content can be centered`, async () => {
        const harness = createHarness(`https://example.test/community?tab=${tab}`, { feedPosts: [] });
        await waitFor(() => harness.main.dataset.communityTab === tab, `${tab} tab should become active`);
        assert.equal(harness.homeLayout.classList.contains('community-home-layout-secondary-tab'), true,
            'the wide feed wrapper should expand into its children while the secondary tab is active');
        assert.equal(tab === 'friend' ? harness.friendPage.hidden : harness.groupPage.hidden, false,
            'the selected secondary page should remain visible');

        harness.tabLinks.feed.click();
        await waitFor(() => new URL(harness.window.location.href).searchParams.get('tab') === 'feed',
            'returning to the feed should navigate normally');
        assert.equal(harness.homeLayout.classList.contains('community-home-layout-secondary-tab'), false,
            'the normal home layout should be restored when leaving the secondary tab');
    });
}

test('the collection sidebar route renders only the viewer’s saved posts', async () => {
    const savedPost = { ...post('a1111111-1111-4111-8111-111111111111', 'Saved post'), isSaved: true };
    const unsavedPost = { ...post('b2222222-2222-4222-8222-222222222222', 'Unsaved post'), isSaved: false };
    const harness = createHarness('https://example.test/community?tab=collection', {
        feedPosts: [unsavedPost, savedPost], savedFeedPosts: [savedPost]
    });

    await waitFor(() => harness.feedIds().length === 1, 'the saved post should appear in the collection list');
    assert.equal(harness.page.hidden, false, 'the collection route should show the posts area');
    assert.deepEqual(harness.feedIds(), [savedPost.id]);
    const request = harness.requests.find(item => item.path === '/community-api/posts' && item.method === 'GET');
    assert.equal(request?.searchParams.get('saved'), 'true', 'the collection route should request only saved posts');
});

test('un-saving a post keeps it visible in collection until leaving and returning', async () => {
    const savedPost = { ...post('c3333333-3333-4333-8333-333333333333', 'Saved post'), isSaved: true };
    const options = { feedPosts: [savedPost], savedFeedPosts: [savedPost] };
    const harness = createHarness('https://example.test/community?tab=collection', options);
    await waitFor(() => harness.feedIds().length === 1, 'the saved post should appear before un-saving');

    const card = harness.postsElement.querySelector('.community-home-post');
    const saveButton = card.querySelector('[data-post-action="save"]');
    assert.ok(saveButton, 'expected a save action on the post');
    saveButton.click();
    await waitFor(() => harness.requests.some(request => request.path.endsWith('/bookmark') && request.method === 'PUT'),
        'un-saving should send the bookmark request');
    await waitFor(() => saveButton.disabled === false, 'the bookmark action should finish');
    assert.deepEqual(harness.feedIds(), [savedPost.id], 'the card stays in the current collection view');

    options.savedFeedPosts = [];
    harness.tabLinks.feed.click();
    await waitFor(() => new URL(harness.window.location.href).searchParams.get('tab') === 'feed',
        'navigating to the feed should leave the collection view');
    const collectionLink = harness.document.createElement('a');
    collectionLink.className = 'community-home-sidebar-link';
    collectionLink.dataset.communitySidebarView = 'collection';
    collectionLink.href = '/community?tab=collection';
    harness.document.body.append(collectionLink);
    collectionLink.click();

    await waitFor(() => harness.requests.filter(request => request.path === '/community-api/posts'
        && request.searchParams.get('saved') === 'true').length === 2,
    'returning to collection should request saved posts again');
    await waitFor(() => harness.feedIds().length === 0, 'the post should disappear after returning without its bookmark');
});

test('the notification bell navigates in-page to tab=notification and renders friend events as text', async () => {
    const unsafeName = '<img src=x onerror=alert(1)> & Alice';
    const harness = createHarness('https://example.test/community?tab=friend', {
        notifications: [
            {
                id: 'request-1', type: 'incoming_request', status: 'pending', username: 'alice',
                handle: 'alice', displayName: unsafeName, createdAt: '2026-12-20T12:00:00.000Z'
            },
            {
                id: 'accepted-1', type: 'friend_accepted', status: 'accepted', username: 'bob',
                handle: 'bob', displayName: 'Bob', createdAt: '2026-12-20T11:00:00.000Z'
            }
        ]
    });

    assert.equal(harness.notificationButton.click(), false, 'bell navigation should be handled in-page');
    assert.equal(new URL(harness.window.location.href).pathname, '/community');
    assert.equal(new URL(harness.window.location.href).search, '?tab=notification');
    assert.equal(harness.notificationPage.hidden, false);
    assert.equal(harness.notificationPermissionPrompt.hidden, false, 'entering notifications should show the permission card when permission is undecided');
    assert.equal(harness.friendPage.hidden, true);
    assert.equal(harness.notificationButton.classList.contains('is-active'), true, 'the current notification route should highlight the bell');
    await waitFor(() => harness.notificationList.children.length === 2, 'friend notifications did not render');

    const requestCard = harness.notificationList.children[0];
    assert.match(requestCard.querySelector('.community-notification-message').textContent, /<img src=x onerror=alert\(1\)> & Alice/);
    assert.equal(requestCard.querySelector('img'), null, 'notification names must be rendered as text');
    const requestActions = requestCard.querySelector('.community-notification-actions');
    assert.equal(requestActions.children[0].className, 'community-notification-reject', 'decline should be to the left of accept');
    assert.equal(requestActions.children[1].className, 'community-notification-accept', 'accept remains to the right of decline');
    const requestTime = requestCard.querySelector('time');
    assert.equal(requestTime.dateTime, '2026-12-20T12:00:00.000Z');
    assert.equal(requestTime.textContent, new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(requestTime.dateTime)));
    assert.match(harness.notificationList.children[1].querySelector('.community-notification-message').textContent, /Bob/);
    const notificationTimes = harness.notificationList.querySelectorAll('time');
    harness.window.communityDisplayFormatSnapshot = { marker: 'notification-format' };
    harness.window.CommunityDisplayFormat = { formatDateTime(date, _locale, snapshot) { return `${snapshot.marker}:${date.toISOString()}`; } };
    harness.window.dispatchEvent({ type: 'community:display-format-change' });
    assert.ok(notificationTimes.every(time => time.textContent.startsWith('notification-format:')));
    assert.ok(harness.historyCalls.includes('pushState'), 'bell navigation should add a same-page history entry');
    assert.ok(harness.requests.some(request => request.method === 'GET' && request.path === '/community-api/friend-requests'));

    harness.tabLinks.feed.click();
    assert.equal(new URL(harness.window.location.href).search, '?tab=feed');
    assert.equal(harness.notificationButton.classList.contains('is-active'), false, 'leaving notifications should remove the highlight');
});

test('refreshing a notification opened in-page returns to its original SPA history entry', async () => {
    const harness = createHarness('https://example.test/community?tab=group');
    assert.equal(harness.groupPage.hidden, false);
    harness.notificationButton.click();
    assert.equal(harness.notificationPage.hidden, false);
    assert.equal(harness.window.history.state.communityNotificationReturnLocation, '/community?tab=group');

    const refreshed = reopenCommunityDocument(harness, { navigationType: 'reload' });
    await waitFor(() => refreshed.window.location.search === '?tab=group', 'refresh should return to the page that opened notifications');
    assert.equal(refreshed.groupPage.hidden, false);
    assert.ok(refreshed.historyCalls.includes('back'), 'returning should traverse the source history entry');
    assert.equal(refreshed.sessionStorage.getItem('community-notification-return-location-v1'), null);
});

test('a notification deep link stays accessible and uses its same-origin referrer after reload', () => {
    const source = 'https://example.test/community?tab=group';
    const openedDirectly = createHarness('https://example.test/community?tab=notification', { referrer: source });
    assert.equal(openedDirectly.notificationPage.hidden, false, 'direct notification URLs should still open the notification page');
    assert.equal(JSON.parse(openedDirectly.sessionStorage.getItem('community-notification-return-location-v1')).url,
        '/community?tab=group');

    const refreshed = reopenCommunityDocument(openedDirectly, { navigationType: 'reload' });
    assert.deepEqual(refreshed.navigations.find(item => item.type === 'replace'), {
        type: 'replace', url: '/community?tab=group'
    }, 'if auth navigation replaced the history state, the short-lived session route should restore the source');
});

test('bottom-tab switching restores each tab scroll position without writing snapshots to persistent storage', async () => {
    const harness = createHarness('https://example.test/community?tab=feed');
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');

    harness.main.scrollTop = 240;
    harness.tabLinks.friend.click();
    assert.equal(harness.main.scrollTop, 0, 'a first visit to another tab opens at the top');
    harness.main.scrollTop = 86;
    harness.tabLinks.group.click();
    harness.main.scrollTop = 44;
    harness.tabLinks.feed.click();
    await waitFor(() => harness.main.scrollTop === 240, 'returning to the feed tab should restore its previous scroll position');
    assert.equal(new URL(harness.window.location.href).search, '?tab=feed');
    assert.equal(harness.historyEntries[harness.historyIndex()].state.communityEntryScrollPosition.mainContentScrollTop, 240);
    assert.equal(harness.sessionStorage.getItem('community-bottom-tab-view-snapshots-v1'), null,
        'tab snapshots are page-lifetime only and should not survive a refresh');

    harness.tabLinks.friend.click();
    await waitFor(() => harness.main.scrollTop === 86, 'each tab should retain its own independent scroll position');
});

test('bottom-tab switching automatically restores the prior post-detail route and scroll', async () => {
    const harness = createHarness('https://example.test/community?tab=feed');
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    clickPost(harness, feed[0].id);
    assert.equal(harness.detail.hidden, false);
    harness.main.scrollTop = 178;

    harness.tabLinks.friend.click();
    assert.equal(harness.friendPage.hidden, false);
    harness.tabLinks.feed.click();
    await waitFor(() => new URL(harness.window.location.href).searchParams.get('post') === feed[0].id
        && !harness.detail.hidden && harness.main.scrollTop === 178,
    'returning to the feed tab should restore the previously open post and its scroll');
});

test('bottom-tab switching automatically restores an SPA profile route and its scroll', async () => {
    const harness = createHarness('https://example.test/community?tab=feed');
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    harness.postsElement.querySelector('.community-home-post-avatar-link').click();
    await waitFor(() => Boolean(harness.main.querySelector('.community-profile-layout')) && harness.profileIds().length > 0,
        'profile did not load before leaving it');
    harness.main.scrollTop = 132;

    harness.tabLinks.friend.click();
    assert.equal(harness.friendPage.hidden, false);
    harness.tabLinks.feed.click();
    await waitFor(() => new URL(harness.window.location.href).pathname === '/community/profile/@author'
        && Boolean(harness.main.querySelector('.community-profile-layout')) && harness.main.scrollTop === 132,
    'returning to the feed tab should restore the previous profile view without special-case tab code');
    assert.equal(harness.tabLinks.feed.getAttribute('aria-current'), 'page',
        'restoring a profile view should also restore its associated bottom-tab selection');
    assert.equal(harness.tabLinks.friend.getAttribute('aria-current'), null);
});

test('allowing notifications requests browser permission and closes the permission card', async () => {
    const harness = createHarness('https://example.test/community?tab=notification', { notifications: [] });
    assert.equal(harness.notificationPermissionPrompt.hidden, false);
    assert.equal(harness.notificationPermissionRequests.length, 0, 'permission must not be requested before an explicit click');

    harness.notificationPermissionAllow.click();
    await waitFor(() => harness.notificationPermissionPrompt.hidden, 'permission card should close after a permission decision');
    assert.deepEqual(harness.notificationPermissionRequests, ['requested']);
    assert.equal(harness.window.Notification.permission, 'granted');
    assert.equal(harness.localStorage.getItem('community-notification-permission-prompt-snoozed-until-v1'), null);
});

test('a push setup failure shows a safe diagnostic code on the permission card', async () => {
    const harness = createHarness('https://example.test/community?tab=notification', {
        notifications: [],
        communityWebPush: {
            async subscribe() {
                throw Object.assign(new Error('secret endpoint must not be displayed'), {
                    feedbackKey: 'communityNotificationLoadError',
                    diagnosticCode: 'push_manager_subscribe:NotAllowedError'
                });
            },
            async syncExistingSubscription() { return false; }
        }
    });

    harness.notificationPermissionAllow.click();
    await waitFor(() => harness.notificationPermissionStatus.textContent.includes('Diagnostic: push_manager_subscribe:NotAllowedError'), 'the permission card should show the failing stage');
    assert.equal(harness.notificationPermissionPrompt.hidden, false);
    assert.equal(harness.notificationPermissionStatus.hidden, false);
    assert.doesNotMatch(harness.notificationPermissionStatus.textContent, /secret endpoint/);
});

test('push setup is single-flight, reports a safe waiting stage, and accepts late success', async () => {
    let resolveSubscribe;
    let onStage;
    let calls = 0;
    const harness = createHarness('https://example.test/community?tab=notification', {
        notifications: [],
        communityWebPush: {
            subscribe(options) {
                calls += 1;
                onStage = options.onStage;
                onStage({ stage: 'permission', state: 'started' });
                return new Promise(resolve => { resolveSubscribe = resolve; });
            },
            async syncExistingSubscription() { return false; }
        }
    });

    // Missing translation keys still use the English fallback.
    harness.window.SiteI18n.translate = key => key;
    harness.notificationPermissionAllow.click();
    assert.equal(calls, 1);
    assert.equal(harness.notificationPermissionAllow.disabled, true);
    assert.equal(harness.notificationPermissionPrompt.hidden, false);
    assert.equal(harness.notificationPermissionStatus.textContent, 'Setting up notifications…');
    harness.window.SiteI18n.translate = key => key === 'communityNotificationPushSetupInProgress' ? 'Localized progress' : key;
    harness.window.dispatchEvent({ type: 'site:languagechange' });
    assert.equal(harness.notificationPermissionStatus.textContent, 'Localized progress');
    harness.window.SiteI18n.translate = key => key;
    harness.window.dispatchEvent({ type: 'site:languagechange' });
    harness.notificationPermissionAllow.click();
    // A synthetic event must not bypass the single-flight guard either.
    harness.notificationPermissionAllow.dispatchEvent({ type: 'click', bubbles: true, button: 0 });
    assert.equal(calls, 1);

    onStage({ stage: 'permission', state: 'waiting' });
    assert.match(harness.notificationPermissionStatus.textContent, /permission:Waiting/);
    onStage({ stage: 'service_worker_ready', state: 'started' });
    onStage({ stage: 'service_worker_ready:secret', state: 'waiting' });
    onStage({ stage: 'secret_endpoint', state: 'waiting' });
    onStage({ stage: 'service_worker_ready', state: 'unknown' });
    assert.equal(harness.notificationPermissionStatus.textContent, 'Setting up notifications…');
    // The push client sends waiting only after the stage has exceeded 15 seconds.
    onStage({ stage: 'service_worker_ready', state: 'started' });
    onStage({ stage: 'service_worker_ready', state: 'waiting' });
    assert.equal(harness.notificationPermissionStatus.textContent,
        'Still setting up notifications. Please wait… (Diagnostic: service_worker_ready:Waiting)');
    assert.equal(harness.notificationPermissionAllow.disabled, true);
    assert.equal(harness.notificationPermissionPrompt.hidden, false);

    harness.window.SiteI18n.translate = key => ({
        communityNotificationPushSetupWaiting: 'Translated waiting',
        communityNotificationPushSetupInProgress: 'Translated progress'
    })[key] || key;
    harness.window.dispatchEvent({ type: 'site:languagechange' });
    assert.equal(harness.notificationPermissionStatus.textContent, 'Translated waiting (Diagnostic: service_worker_ready:Waiting)');
    onStage({ stage: 'subscription_save', state: 'started' });
    assert.equal(harness.notificationPermissionStatus.textContent, 'Translated progress');
    onStage({ stage: 'subscription_save', state: 'waiting' });
    assert.match(harness.notificationPermissionStatus.textContent, /subscription_save:Waiting/);
    harness.window.Notification.permission = 'granted';
    resolveSubscribe({ endpoint: 'not rendered' });
    await waitFor(() => harness.notificationPermissionPrompt.hidden, 'late setup success should close the card');
    assert.equal(harness.notificationPermissionAllow.disabled, false);
    assert.equal(harness.notificationPermissionStatus.hidden, true);
    onStage({ stage: 'subscription_save', state: 'waiting' });
    assert.equal(harness.notificationPermissionStatus.hidden, true, 'a stale callback after success must be ignored');
    harness.notificationButton.click();
    assert.equal(harness.notificationPermissionPrompt.hidden, true);
});

test('real push client waiting at 15 seconds keeps the card retry-disabled until its late success', async () => {
    let resolveReady;
    let readyRead = false;
    const ready = new Promise(resolve => { resolveReady = resolve; });
    const subscription = { toJSON: () => ({ endpoint: 'https://private.example/endpoint', keys: {} }) };
    const registration = { pushManager: {
        async getSubscription() { return null; },
        async subscribe() { return subscription; }
    } };
    const harness = createHarness('https://example.test/community?tab=notification');
    harness.window.PushManager = function PushManager() {};
    harness.window.atob = value => Buffer.from(value, 'base64').toString('binary');
    harness.window.navigator.serviceWorker = {
        async register() { return registration; },
        get ready() { readyRead = true; return ready; }
    };
    harness.window.fetch = async url => url.endsWith('/public-key')
        ? { ok: true, async json() { return { publicKey: 'A'.repeat(87) }; } }
        : { ok: true };
    const pushScriptPath = path.join(__dirname, '..', 'community-web-push.js');
    vm.runInNewContext(fs.readFileSync(pushScriptPath, 'utf8'), { window: harness.window }, { filename: pushScriptPath });

    harness.notificationPermissionAllow.click();
    await waitFor(() => readyRead, 'real push client did not reach service worker readiness');
    assert.equal(harness.notificationPermissionAllow.disabled, true);
    assert.equal(harness.runTimer(15000), true, 'the real stage must install its 15 second timer');
    assert.match(harness.notificationPermissionStatus.textContent, /service_worker_ready:Waiting/);
    assert.equal(harness.notificationPermissionPrompt.hidden, false);
    resolveReady(registration);
    await waitFor(() => harness.notificationPermissionPrompt.hidden, 'real setup did not finish after readiness resolved');
    assert.equal(harness.notificationPermissionAllow.disabled, false);
    assert.equal(harness.notificationPermissionStatus.hidden, true);
});

test('real push client reports permission waiting without cancelling a late grant', async () => {
    let resolvePermission;
    let calls = 0;
    let saved = false;
    const harness = createHarness('https://example.test/community?tab=notification', {
        now: Date.parse('2026-12-21T00:00:00Z'), userAgent: 'Windows NT 10.0 Chrome/131.0.0.0'
    });
    harness.window.Notification.requestPermission = () => {
        calls += 1;
        return new Promise(resolve => { resolvePermission = resolve; });
    };
    harness.window.PushManager = function PushManager() {};
    harness.window.atob = value => Buffer.from(value, 'base64').toString('binary');
    const subscription = { toJSON: () => ({ endpoint: 'https://private.example/endpoint', keys: {} }) };
    const registration = { pushManager: { async getSubscription() { return null; }, async subscribe() { return subscription; } } };
    harness.window.navigator.serviceWorker = { async register() { return registration; }, ready: Promise.resolve(registration) };
    harness.window.fetch = async url => {
        if (url.endsWith('/public-key')) return { ok: true, async json() { return { publicKey: 'A'.repeat(87) }; } };
        saved = true;
        return { ok: true };
    };
    const pushScriptPath = path.join(__dirname, '..', 'community-web-push.js');
    vm.runInNewContext(fs.readFileSync(pushScriptPath, 'utf8'), { window: harness.window }, { filename: pushScriptPath });

    harness.notificationPermissionAllow.click();
    assert.equal(calls, 1, 'the browser permission request stays in the click gesture');
    assert.equal(harness.runTimer(15000), true);
    assert.match(harness.notificationPermissionStatus.textContent, /permission:Waiting/);
    assert.equal(harness.notificationPermissionAllow.disabled, true);
    harness.window.Notification.permission = 'granted';
    resolvePermission('granted');
    await waitFor(() => saved && harness.notificationPermissionPrompt.hidden, 'a late grant must still save the subscription');
    await waitFor(() => harness.requests.some(request => request.path.endsWith('/diagnostics') && request.body.stage === 'permission'),
        'permission waiting was not reported');
    assert.equal(harness.notificationPermissionStatus.hidden, true);
});

test('setup failures survive repeated notification navigation and language changes until retry or close', async () => {
    let resolveRetry;
    let calls = 0;
    const harness = createHarness('https://example.test/community?tab=notification', {
        notifications: [],
        communityWebPush: {
            subscribe() {
                calls += 1;
                if (calls === 1) return Promise.reject(Object.assign(new Error('secret endpoint'), {
                    feedbackKey: 'communityNotificationLoadError', diagnosticCode: 'push_manager_subscribe:NotAllowedError'
                }));
                return new Promise(resolve => { resolveRetry = resolve; });
            },
            async syncExistingSubscription() { return false; }
        }
    });
    harness.notificationPermissionAllow.click();
    await waitFor(() => harness.notificationPermissionStatus.textContent.includes('push_manager_subscribe:NotAllowedError'), 'setup failure not displayed');
    assert.equal(harness.notificationPermissionAllow.disabled, false);
    for (let index = 0; index < 3; index += 1) {
        harness.notificationButton.click();
        assert.equal(harness.notificationPermissionPrompt.hidden, false);
        assert.match(harness.notificationPermissionStatus.textContent, /push_manager_subscribe:NotAllowedError/);
    }
    harness.tabLinks.feed.click();
    harness.notificationButton.click();
    harness.window.SiteI18n.translate = key => key === 'communityNotificationLoadError' ? 'Translated failure' : key;
    harness.window.dispatchEvent({ type: 'site:languagechange' });
    assert.equal(harness.notificationPermissionStatus.textContent, 'Translated failure (Diagnostic: push_manager_subscribe:NotAllowedError)');
    harness.notificationPermissionAllow.click();
    assert.equal(calls, 2);
    assert.doesNotMatch(harness.notificationPermissionStatus.textContent, /NotAllowedError/, 'a deliberate retry clears the previous diagnostic');
    assert.equal(harness.notificationPermissionAllow.disabled, true);
    harness.window.Notification.permission = 'granted';
    resolveRetry({ endpoint: 'not rendered' });
    await waitFor(() => harness.notificationPermissionPrompt.hidden, 'successful retry did not hide the prompt');
    assert.equal(harness.notificationPermissionStatus.hidden, true);
});

test('background check reports waiting and safe failures, while a missing subscription is not an error', async () => {
    let onStage;
    let rejectCheck;
    const harness = createHarness('https://example.test/community?tab=notification', {
        notificationPermission: 'granted', notifications: [],
        communityWebPush: {
            async subscribe() { return {}; },
            syncExistingSubscription(options) {
                onStage = options.onStage;
                return new Promise((_resolve, reject) => { rejectCheck = reject; });
            }
        }
    });
    await waitFor(() => Boolean(onStage), 'background check did not start');
    assert.equal(harness.notificationPermissionPrompt.hidden, true);
    onStage({ stage: 'service_worker_get_registration', state: 'waiting' });
    assert.equal(harness.notificationPermissionPrompt.hidden, false);
    assert.match(harness.notificationPermissionStatus.textContent, /service_worker_get_registration:Waiting/);
    assert.equal(harness.notificationPermissionAllow.disabled, false);
    rejectCheck(Object.assign(new Error('private endpoint and token'), { diagnosticCode: 'subscription_save:HTTP_503' }));
    await waitFor(() => harness.notificationPermissionStatus.textContent.includes('subscription_save:HTTP_503'), 'background diagnostic not displayed');
    for (let index = 0; index < 2; index += 1) harness.notificationButton.click();
    assert.match(harness.notificationPermissionStatus.textContent, /subscription_save:HTTP_503/);
    assert.doesNotMatch(harness.notificationPermissionStatus.textContent, /private endpoint|token/);
    harness.notificationPermissionClose.click();
    assert.equal(harness.notificationPermissionPrompt.hidden, true);
    assert.equal(harness.notificationPermissionStatus.hidden, true);
    harness.notificationButton.click();
    assert.equal(harness.notificationPermissionPrompt.hidden, true);

    let finishMissing;
    let missingStage;
    const missing = createHarness('https://example.test/community?tab=notification', {
        notificationPermission: 'granted', notifications: [],
        communityWebPush: {
            async subscribe() { return {}; },
            syncExistingSubscription(options) {
                missingStage = options.onStage;
                return new Promise(resolve => { finishMissing = resolve; });
            }
        }
    });
    await waitFor(() => Boolean(missingStage), 'missing subscription check did not start');
    missingStage({ stage: 'push_subscription_lookup', state: 'waiting' });
    finishMissing(false);
    await waitFor(() => !missing.notificationPermissionPrompt.hidden && missing.notificationPermissionStatus.hidden,
        'a missing subscription should show the initial card without an error');
});

test('Windows background subscription checks report only safe waiting and failure details', async () => {
    let onStage;
    let rejectCheck;
    const harness = createHarness('https://example.test/community?tab=notification', {
        notificationPermission: 'granted',
        now: Date.parse('2026-12-21T00:00:00Z'),
        userAgent: 'Windows NT 10.0 Chrome/131.0.0.0',
        communityWebPush: {
            async subscribe() { return {}; },
            syncExistingSubscription(options) {
                onStage = options.onStage;
                return new Promise((_resolve, reject) => { rejectCheck = reject; });
            }
        }
    });
    await waitFor(() => Boolean(onStage), 'background check did not start');
    onStage({ stage: 'service_worker_get_registration', state: 'waiting', endpoint: 'private' });
    rejectCheck(Object.assign(new Error('private endpoint'), { diagnosticCode: 'subscription_save:HTTP_503' }));
    await waitFor(() => harness.requests.filter(request => request.path.endsWith('/diagnostics')).length === 2,
        'safe background reports were not sent');
    const reports = harness.requests.filter(request => request.path.endsWith('/diagnostics'));
    assert.deepEqual(reports.map(request => request.body), [
        { stage: 'service_worker_get_registration', outcome: 'waiting', detail: 'Waiting' },
        { stage: 'subscription_save', outcome: 'failed', detail: 'HTTP_503' }
    ]);
    assert.doesNotMatch(JSON.stringify(reports.map(request => request.body)), /private|endpoint/i);
});

test('a background result or callback cannot override an explicit in-flight request or its success', async () => {
    for (const outcome of ['false while pending', 'error while pending', 'false after success', 'error after success', 'true after failure']) {
        let onCheckStage;
        let resolveCheck;
        let rejectCheck;
        let resolveSubscribe;
        let rejectSubscribe;
        const harness = createHarness('https://example.test/community?tab=notification', {
            notificationPermission: 'granted', notifications: [],
            communityWebPush: {
                syncExistingSubscription(options) {
                    onCheckStage = options.onStage;
                    return new Promise((resolve, reject) => { resolveCheck = resolve; rejectCheck = reject; });
                },
                subscribe() {
                    return new Promise((resolve, reject) => { resolveSubscribe = resolve; rejectSubscribe = reject; });
                }
            }
        });
        await waitFor(() => Boolean(onCheckStage), `${outcome}: background check did not start`);
        onCheckStage({ stage: 'push_subscription_lookup', state: 'waiting' });
        harness.notificationPermissionAllow.click();
        assert.equal(harness.notificationPermissionAllow.disabled, true, outcome);
        assert.match(harness.notificationPermissionStatus.textContent, /Setting up notifications/);
        onCheckStage({ stage: 'subscription_save', state: 'waiting' });
        assert.doesNotMatch(harness.notificationPermissionStatus.textContent, /subscription_save:Waiting/, outcome);

        const finishBackground = () => outcome.startsWith('error')
            ? rejectCheck(Object.assign(new Error('old error'), { diagnosticCode: 'subscription_save:HTTP_503' }))
            : resolveCheck(outcome.startsWith('true'));
        if (outcome.endsWith('while pending')) {
            finishBackground();
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(harness.notificationPermissionPrompt.hidden, false, outcome);
            assert.equal(harness.notificationPermissionAllow.disabled, true, outcome);
            assert.doesNotMatch(harness.notificationPermissionStatus.textContent, /HTTP_503/, outcome);
        }
        if (outcome.endsWith('after failure')) {
            rejectSubscribe(Object.assign(new Error('explicit error'), { diagnosticCode: 'vapid_fetch:HTTP_503' }));
            await waitFor(() => harness.notificationPermissionStatus.textContent.includes('vapid_fetch:HTTP_503'), 'explicit failure did not appear');
            finishBackground();
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(harness.notificationPermissionPrompt.hidden, false, outcome);
            assert.match(harness.notificationPermissionStatus.textContent, /vapid_fetch:HTTP_503/, outcome);
        } else {
            resolveSubscribe({ endpoint: 'not rendered' });
            await waitFor(() => harness.notificationPermissionPrompt.hidden, `${outcome}: explicit success did not hide card`);
            if (outcome.endsWith('after success')) finishBackground();
            await new Promise(resolve => setImmediate(resolve));
            harness.notificationButton.click();
            assert.equal(harness.notificationPermissionPrompt.hidden, true, outcome);
            assert.equal(harness.notificationPermissionStatus.hidden, true, outcome);
        }
    }
});

test('closing an in-flight setup clears its feedback and late failure cannot undo the snooze', async () => {
    let onStage;
    let rejectSubscribe;
    const storage = { getItem() { return null; }, setItem() { throw new Error('storage blocked'); } };
    const harness = createHarness('https://example.test/community?tab=notification', {
        notifications: [], localStorage: storage,
        communityWebPush: {
            subscribe(options) {
                onStage = options.onStage;
                return new Promise((_resolve, reject) => { rejectSubscribe = reject; });
            },
            async syncExistingSubscription() { return false; }
        }
    });
    harness.notificationPermissionAllow.click();
    onStage({ stage: 'vapid_fetch', state: 'waiting' });
    harness.notificationPermissionClose.click();
    onStage({ stage: 'subscription_save', state: 'waiting' });
    rejectSubscribe(Object.assign(new Error('private'), { diagnosticCode: 'vapid_fetch:HTTP_503' }));
    await waitFor(() => !harness.notificationPermissionAllow.disabled, 'closed setup did not finish');
    harness.notificationButton.click();
    assert.equal(harness.notificationPermissionPrompt.hidden, true);
    assert.equal(harness.notificationPermissionStatus.hidden, true);
});

test('temporary supported Chrome attempt diagnostics are minimal, safe, and never block setup', async () => {
    let onStage;
    let resolveSubscribe;
    let rejectSubscribe;
    const secret = 'secret-token-private-endpoint';
    const harness = createHarness('https://example.test/community?tab=notification', {
        now: Date.parse('2026-12-21T00:00:00Z'),
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        // Never resolving any diagnostic request must not keep setup pending.
        diagnosticsRequest: () => new Promise(() => {}),
        communityWebPush: {
            subscribe(options) {
                onStage = options.onStage;
                return new Promise((resolve, reject) => { resolveSubscribe = resolve; rejectSubscribe = reject; });
            },
            async syncExistingSubscription() { return false; }
        }
    });
    const reports = () => harness.requests.filter(request => request.path === '/community-api/push-subscriptions/diagnostics');
    harness.notificationPermissionAllow.click();
    onStage({ stage: 'permission', state: 'waiting' });
    onStage({ stage: 'push_manager_subscribe', state: 'started', endpoint: secret });
    onStage({ stage: 'push_manager_subscribe', state: 'waiting', endpoint: secret });
    onStage({ stage: `push_manager_subscribe:${secret}`, state: 'waiting' });
    const oldStage = onStage;
    rejectSubscribe(Object.assign(new Error(secret), {
        diagnosticCode: 'subscription_save:HTTP_503', endpoint: secret, username: secret
    }));
    await waitFor(() => !harness.notificationPermissionAllow.disabled, 'diagnostic requests must not block a failed attempt');
    harness.notificationPermissionAllow.click();
    oldStage({ stage: 'service_worker_ready', state: 'waiting' });
    assert.doesNotMatch(harness.notificationPermissionStatus.textContent, /service_worker_ready/);
    harness.window.Notification.permission = 'granted';
    resolveSubscribe({ endpoint: secret, key: secret });
    await waitFor(() => harness.notificationPermissionPrompt.hidden, 'diagnostic requests must not block successful setup');
    onStage({ stage: 'subscription_save', state: 'waiting' });
    await waitFor(() => reports().length >= 7, 'expected sanitized diagnostic reports');
    assert.deepEqual(reports().map(request => request.body), [
        { stage: 'setup', outcome: 'started', detail: '' },
        { stage: 'permission', outcome: 'waiting', detail: 'Waiting' },
        { stage: 'push_manager_subscribe', outcome: 'started', detail: '' },
        { stage: 'push_manager_subscribe', outcome: 'waiting', detail: 'Waiting' },
        { stage: 'subscription_save', outcome: 'failed', detail: 'HTTP_503' },
        { stage: 'setup', outcome: 'started', detail: '' },
        { stage: 'setup', outcome: 'succeeded', detail: '' }
    ]);
    for (const report of reports()) {
        assert.equal(report.method, 'POST');
        assert.equal(report.credentials, 'include');
        assert.deepEqual(Object.keys(report.body).sort(), ['detail', 'outcome', 'stage']);
        assert.doesNotMatch(JSON.stringify(report.body), /secret|endpoint|username|token/i);
    }

    const unsafe = createHarness('https://example.test/community?tab=notification', {
        now: Date.parse('2026-12-21T00:00:00Z'),
        userAgent: 'Windows NT 10.0 Chrome/131.0.0.0',
        communityWebPush: {
            subscribe(options) {
                options.onStage({ stage: 'vapid_fetch', state: 'started' });
                return Promise.reject(Object.assign(new Error(secret), { diagnosticCode: `vapid_fetch:${secret}` }));
            },
            async syncExistingSubscription() { return false; }
        }
    });
    unsafe.notificationPermissionAllow.click();
    await waitFor(() => unsafe.requests.filter(request => request.path.endsWith('/diagnostics')).length === 2, 'unsafe failure was not reported');
    const safeBody = unsafe.requests.filter(request => request.path.endsWith('/diagnostics'))[1].body;
    assert.deepEqual(safeBody, { stage: 'vapid_fetch', outcome: 'failed', detail: 'Error' });
    assert.doesNotMatch(JSON.stringify(safeBody), /secret|endpoint|token/i);
});

test('subscribe AbortError reports only an allowed category and keeps the visible diagnostic unchanged', async () => {
    for (const [category, expected] of [['AbortNoActiveWorker', true], ['private-token-endpoint', false]]) {
        const harness = createHarness('https://example.test/community?tab=notification', {
            now: Date.parse('2026-12-21T00:00:00Z'),
            userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome/131.0.0.0 Mobile Safari/537.36',
            communityWebPush: {
                async subscribe(options) {
                    options.onStage({ stage: 'push_manager_subscribe', state: 'started' });
                    throw Object.assign(new Error('private-token-endpoint'), {
                        diagnosticCode: 'push_manager_subscribe:AbortError', pushAbortCategory: category
                    });
                },
                async syncExistingSubscription() { return false; }
            }
        });
        harness.notificationPermissionAllow.click();
        await waitFor(() => !harness.notificationPermissionAllow.disabled, 'subscribe failure did not complete');
        await waitFor(() => harness.requests.filter(request => request.path.endsWith('/diagnostics')).length >= (expected ? 4 : 3), 'expected diagnostic reports');
        const reports = harness.requests.filter(request => request.path.endsWith('/diagnostics')).map(request => request.body);
        assert.equal(reports.some(report => report.detail === 'AbortNoActiveWorker'), expected);
        assert.ok(reports.some(report => report.detail === 'AbortError'));
        assert.match(harness.notificationPermissionStatus.textContent, /push_manager_subscribe:AbortError/);
        assert.doesNotMatch(JSON.stringify(reports), /private-token-endpoint/);
    }
});

test('real Android push client reports the fixed AbortError category after bounded retries', async () => {
    let attempts = 0;
    const harness = createHarness('https://example.test/community?tab=notification', {
        now: Date.parse('2026-12-21T00:00:00Z'),
        userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome/131.0.0.0 Mobile Safari/537.36'
    });
    harness.window.PushManager = function PushManager() {};
    harness.window.atob = value => Buffer.from(value, 'base64').toString('binary');
    const originalTimeout = harness.window.setTimeout;
    harness.window.setTimeout = (callback, delay) => {
        if (delay === 500 || delay === 1500) { queueMicrotask(callback); return 0; }
        return originalTimeout(callback, delay);
    };
    const registration = { pushManager: {
        async getSubscription() { return null; },
        async subscribe() {
            attempts += 1;
            throw Object.assign(new Error('Registration failed - push service error'), { name: 'AbortError' });
        }
    } };
    harness.window.navigator.serviceWorker = { async register() { return registration; }, ready: Promise.resolve(registration) };
    harness.window.fetch = async () => ({ ok: true, async json() { return { publicKey: 'A'.repeat(87) }; } });
    const pushScriptPath = path.join(__dirname, '..', 'community-web-push.js');
    vm.runInNewContext(fs.readFileSync(pushScriptPath, 'utf8'), { window: harness.window }, { filename: pushScriptPath });
    harness.notificationPermissionAllow.click();
    await waitFor(() => !harness.notificationPermissionAllow.disabled, 'real subscribe did not fail');
    await waitFor(() => harness.requests.some(request => request.body?.detail === 'AbortPushServiceError'), 'fixed category was not reported');
    assert.equal(attempts, 3);
    const reports = harness.requests.filter(request => request.path.endsWith('/diagnostics')).map(request => request.body);
    assert.ok(reports.some(report => report.detail === 'AbortError'));
    assert.ok(reports.some(report => report.detail === 'AbortPushServiceError'));
    assert.doesNotMatch(JSON.stringify(reports), /Registration failed - push service error/);
});

test('diagnostic HTTP statuses must not contain trailing line terminators', async () => {
    for (const suffix of ['\n', '\r', '\u2028', '\u2029']) {
        const harness = createHarness('https://example.test/community?tab=notification', {
            now: Date.parse('2026-12-21T00:00:00Z'), userAgent: 'Windows NT 10.0 Chrome/131.0.0.0',
            communityWebPush: {
                subscribe(options) {
                    options.onStage({ stage: 'vapid_fetch', state: 'started' });
                    return Promise.reject(Object.assign(new Error('private'), { diagnosticCode: `vapid_fetch:HTTP_503${suffix}` }));
                },
                async syncExistingSubscription() { return false; }
            }
        });
        harness.notificationPermissionAllow.click();
        await waitFor(() => harness.requests.filter(request => request.path.endsWith('/diagnostics')).length === 2,
            'unsafe status failure was not reported');
        const reports = harness.requests.filter(request => request.path.endsWith('/diagnostics'));
        assert.deepEqual(reports[1].body, { stage: 'vapid_fetch', outcome: 'failed', detail: 'Error' });
        assert.doesNotMatch(harness.notificationPermissionStatus.textContent, /HTTP_503/);
    }
});

test('diagnostic reporting is restricted to Windows or Android Chrome before the cutoff', async () => {
    const before = Date.parse('2026-12-22T12:59:59Z');
    const cutoff = Date.parse('2026-12-22T13:00:00Z');
    const cases = [
        ['Windows NT 10.0 Chrome/131.0.0.0', before, true],
        ['Windows NT 10.0 Chromium/131.0.0.0', before, true],
        ['Linux; Android 15; Pixel 9 Chrome/131.0.0.0 Mobile Safari/537.36', before, true],
        ['Linux; Android 15 Chrome/131.0.0.0 Edg/131.0.0.0', before, false],
        ['Linux; Android 15 Chrome/131.0.0.0 SamsungBrowser/28.0', before, false],
        ['Windows NT 10.0 Chrome/131.0.0.0 Edg/131.0.0.0', before, false],
        ['Windows NT 10.0 Chrome/131.0.0.0 OPR/115.0.0.0', before, false],
        ['Windows NT 10.0 Chrome/131.0.0.0 Vivaldi/7.0', before, false],
        ['Windows NT 10.0 Chrome/131.0.0.0 YaBrowser/24.0', before, false],
        ['Windows NT 10.0 Chrome Edg', before, false],
        ['Windows NT 10.0 Chrome OPR', before, false],
        ['Macintosh Chrome/131.0.0.0', before, false],
        ['Windows NT 10.0 Firefox/131.0', before, false],
        ['Windows NT 10.0 Chrome/131.0.0.0', cutoff, false],
        ['Windows NT 10.0 Chrome/131.0.0.0', cutoff + 1000, false]
    ];
    for (const [userAgent, now, expected] of cases) {
        const harness = createHarness('https://example.test/community?tab=notification', {
            userAgent, now,
            diagnosticsRequest: () => Promise.reject(new Error('telemetry unavailable')),
            communityWebPush: {
                async subscribe(options) {
                    options.onStage({ stage: 'push_manager_subscribe', state: 'started' });
                    return {};
                },
                async syncExistingSubscription() { return false; }
            }
        });
        harness.notificationPermissionAllow.click();
        harness.window.Notification.permission = 'granted';
        await waitFor(() => harness.notificationPermissionPrompt.hidden, `${userAgent}: telemetry failure blocked setup`);
        await new Promise(resolve => setImmediate(resolve));
        const reports = harness.requests.filter(request => request.path.endsWith('/diagnostics'));
        assert.deepEqual(reports.map(request => request.body), expected ? [
            { stage: 'setup', outcome: 'started', detail: '' },
            { stage: 'push_manager_subscribe', outcome: 'started', detail: '' },
            { stage: 'setup', outcome: 'succeeded', detail: '' }
        ] : [], userAgent);
    }
});

test('closing the notification permission card snoozes it for one week and expired snoozes are cleared', () => {
    const localStorage = createSessionStorage();
    const harness = createHarness('https://example.test/community?tab=notification', { localStorage, notifications: [] });
    assert.equal(harness.notificationPermissionPrompt.hidden, false);
    harness.notificationPermissionClose.click();
    assert.equal(harness.notificationPermissionPrompt.hidden, true);

    const snoozeKey = 'community-notification-permission-prompt-snoozed-until-v1';
    const snoozedUntil = Number(localStorage.getItem(snoozeKey));
    const oneWeek = 7 * 24 * 60 * 60 * 1000;
    assert.ok(snoozedUntil - Date.now() > oneWeek - 1000 && snoozedUntil - Date.now() <= oneWeek);

    const snoozedHarness = createHarness('https://example.test/community?tab=notification', { localStorage, notifications: [] });
    assert.equal(snoozedHarness.notificationPermissionPrompt.hidden, true, 'the card should stay hidden during the one-week snooze');
    localStorage.setItem(snoozeKey, String(Date.now() - 1));
    const expiredHarness = createHarness('https://example.test/community?tab=notification', { localStorage, notifications: [] });
    assert.equal(expiredHarness.notificationPermissionPrompt.hidden, false, 'the card should return after the snooze expires');
    assert.equal(localStorage.getItem(snoozeKey), null, 'expired localStorage values should be removed');
});

test('notification permission card remains available until this device has a saved push subscription', async () => {
    const grantedHarness = createHarness('https://example.test/community?tab=notification', {
        notificationPermission: 'granted', notifications: []
    });
    await waitFor(() => !grantedHarness.notificationPermissionPrompt.hidden, 'granted permission without a device subscription should still allow setup');

    let subscriptionChecks = 0;
    const subscribedHarness = createHarness('https://example.test/community?tab=notification', {
        notificationPermission: 'granted', notifications: [],
        communityWebPush: {
            async subscribe() { return {}; },
            async syncExistingSubscription() { return ++subscriptionChecks === 1; }
        }
    });
    await new Promise(resolve => setImmediate(resolve));
    await waitFor(() => subscribedHarness.notificationPermissionPrompt.hidden, 'a saved device subscription should hide the setup prompt');
    subscribedHarness.window.Notification.permission = 'default';
    subscribedHarness.notificationButton.click();
    assert.equal(subscribedHarness.notificationPermissionPrompt.hidden, false, 'reset permission must not leave the saved subscription card hidden');
    subscribedHarness.window.Notification.permission = 'granted';
    subscribedHarness.notificationButton.click();
    await waitFor(() => subscriptionChecks === 2 && !subscribedHarness.notificationPermissionPrompt.hidden,
        'after regranting permission the previous subscription must be checked again');

    const deniedHarness = createHarness('https://example.test/community?tab=notification', {
        notificationPermission: 'denied', notifications: []
    });
    assert.equal(deniedHarness.notificationPermissionPrompt.hidden, false, 'blocked permission should leave the prompt visible');
    assert.equal(deniedHarness.notificationPermissionStatus.hidden, false);
    deniedHarness.notificationPermissionAllow.click();
    assert.equal(deniedHarness.notificationPermissionPrompt.hidden, false, 'a blocked permission must not silently dismiss the prompt');

    const unsupportedHarness = createHarness('https://example.test/community?tab=notification', {
        notificationUnsupported: true, notifications: []
    });
    assert.equal(unsupportedHarness.notificationPermissionPrompt.hidden, false, 'unsupported browsers should still see the card and its options');
    assert.equal(unsupportedHarness.notificationPermissionStatus.hidden, false);
    unsupportedHarness.notificationPermissionAllow.click();
    assert.equal(unsupportedHarness.notificationPermissionPrompt.hidden, false, 'unsupported browsers should not silently dismiss the prompt');
    assert.deepEqual(unsupportedHarness.notificationPermissionRequests, []);
});

test('an incoming friend notification can be accepted without changing its label and appears in the friend list', async () => {
    const harness = createHarness('https://example.test/community?tab=notification', {
        notifications: [{
            id: 'request-1', type: 'incoming_request', status: 'pending', username: 'alice',
            handle: 'alice', displayName: 'Alice', createdAt: '2026-12-20T12:00:00.000Z'
        }],
        deferFriendRequestResponses: true
    });
    await waitFor(() => harness.notificationList.children.length === 1, 'incoming friend request did not render');

    const acceptButton = harness.notificationList.querySelector('.community-notification-accept');
    acceptButton.click();
    await waitFor(() => harness.requests.some(request => request.method === 'POST' && request.path === '/community-api/friend-requests'), 'accept action was not submitted');
    const pendingAcceptButton = harness.notificationList.querySelector('.community-notification-accept');
    assert.equal(pendingAcceptButton.textContent, 'Accept request', 'the accept label should remain unchanged while the request is pending');
    assert.equal(pendingAcceptButton.disabled, true, 'the in-flight action should be disabled without replacing its label');
    harness.pendingFriendRequestResponses[0]({ status: 200, response: { success: true, status: 'accepted', outcome: 'accepted' } });
    await waitFor(() => !harness.notificationList.querySelector('.community-notification-accept'), 'accepted notification did not update');
    assert.match(harness.notificationList.children[0].querySelector('.community-notification-message').textContent, /Alice/);
    assert.equal(harness.friendList.children.length, 3, 'service, pinned, and communication sections should appear');
    assert.equal(harness.friendList.children[0].children[0].getAttribute('data-i18n'), 'communityFriendSectionService');
    assert.equal(harness.friendList.children[0].children[1].children[0].querySelector('.community-friend-name').textContent, 'Echo Platforms');
    assert.equal(harness.friendList.children[1].children[0].getAttribute('data-i18n'), 'communityFriendSectionPinned');
    assert.equal(harness.friendList.children[1].children[1].children.length, 0, 'the pinned section should contain no friends for now');
    assert.equal(harness.friendList.children[1].children[2].getAttribute('data-i18n'), 'communityFriendPinnedEmpty');
    assert.equal(harness.friendList.children[2].children[0].getAttribute('data-i18n'), 'communityFriendSectionContacts');
    assert.equal(communicationFriendCards(harness)[0].querySelector('.community-friend-name').textContent, 'Alice');
    assert.equal(communicationFriendCards(harness)[0].querySelector('.community-friend-handle').textContent, '@alice');
    const acceptRequest = harness.requests.find(request => request.method === 'POST' && request.path === '/community-api/friend-requests');
    assert.ok(acceptRequest, 'accept action should call the existing friend-request endpoint');
    assert.deepEqual(acceptRequest.body, { recipientHandle: 'alice' });
});

test('declining an incoming friend request removes it from notifications', async () => {
    const harness = createHarness('https://example.test/community?tab=notification', {
        notifications: [{
            id: 'request-2', type: 'incoming_request', status: 'pending', username: 'carol',
            handle: 'carol-handle', displayName: 'Carol', createdAt: '2026-12-20T12:00:00.000Z'
        }],
        friendRequestResponse: { status: 200, response: { success: true, status: 'declined', outcome: 'declined' } }
    });
    await waitFor(() => harness.notificationList.children.length === 1, 'incoming friend request did not render');

    harness.notificationList.querySelector('.community-notification-reject').click();
    await waitFor(() => harness.notificationList.children.length === 0, 'declined request remained in notifications');
    assert.equal(harness.notificationEmpty.hidden, false, 'the empty state should appear when the last request is declined');
    const declineRequest = harness.requests.find(request => request.method === 'POST' && request.path === '/community-api/friend-requests');
    assert.ok(declineRequest, 'decline action should use the friend-request endpoint');
    assert.deepEqual(declineRequest.body, { recipientHandle: 'carol-handle', action: 'decline' });
});

test('Echo Platforms is always rendered as a support entry, not as a saved friendship', async () => {
    const harness = createHarness('https://example.test/community?tab=friend', { friends: [] });
    assert.equal(harness.friendPanel.hidden, false, 'the Friend route should reveal its list panel');
    assert.equal(harness.friendList.children.length, 3, 'all three friend sections should render before friend data loads');
    const serviceItems = harness.friendList.children[0].children[1];
    const supportCard = serviceItems.children[0];
    assert.equal(supportCard.tagName, 'A');
    assert.equal(supportCard.classList.contains('community-friend-item-platform'), true);
    assert.equal(supportCard.getAttribute('role'), 'listitem');
    assert.equal(supportCard.getAttribute('href'), 'mailto:wkjasdkayeah@yeah.net?subject=Echo%20Platforms%20Support');
    assert.equal(supportCard.querySelector('.community-friend-name').textContent, 'Echo Platforms');
    assert.equal(supportCard.querySelector('.community-friend-handle').getAttribute('data-i18n'), 'communityPlatformSupportDescription');
    assert.equal(supportCard.getAttribute('data-i18n-aria-label'), 'communityPlatformSupportLink');
    await waitFor(() => harness.friendStatus.hidden && harness.requests.some(request => request.method === 'GET' && request.path === '/community-api/friend-requests'), 'the empty friend list did not finish loading');
    assert.equal(serviceItems.children.length, 1, 'the service section should keep its platform entry');
    assert.equal(harness.friendList.children[1].children[1].children.length, 0, 'the pinned section should not contain friend cards');
    assert.equal(harness.friendList.children[1].children[2].getAttribute('data-i18n'), 'communityFriendPinnedEmpty');
    assert.equal(communicationFriendCards(harness).length, 0, 'the communication section should be empty when there are no accepted friends');
    assert.equal(harness.document.getElementById('communityFriendEmpty'), null, 'an empty friend response should not create an empty-state card');
    assert.equal(harness.requests.some(request => request.method === 'POST' && request.body?.recipientHandle === 'echo-platforms'), false);
});

test('the friend tab renders accepted friendships from either side of the relationship', async () => {
    const harness = createHarness('https://example.test/community?tab=friend', {
        friends: [{ id: 'friend-1', username: 'david', handle: 'david-handle', displayName: 'David' }]
    });
    await waitFor(() => communicationFriendCards(harness).length === 1, 'accepted friendships did not load in the communication section');
    assert.equal(harness.friendList.children[0].children[1].children[0].querySelector('.community-friend-name').textContent, 'Echo Platforms');
    assert.equal(communicationFriendCards(harness)[0].querySelector('.community-friend-name').textContent, 'David');
    assert.equal(communicationFriendCards(harness)[0].querySelector('.community-friend-handle').textContent, '@david-handle');
    assert.equal(harness.document.getElementById('communityFriendEmpty'), null);
    assert.ok(harness.requests.some(request => request.method === 'GET' && request.path === '/community-api/friend-requests'));
});

test('the friend list groups and sorts contacts by displayed nickname A to Z and keeps Echo Platforms first', async () => {
    const harness = createHarness('https://example.test/community?tab=friend', {
        friends: [
            { id: 'friend-z', username: 'alpha-account', handle: 'zulu', displayName: 'Aiden' },
            { id: 'friend-b', username: 'zulu-account', handle: 'bravo', displayName: 'Zoe' },
            { id: 'friend-a', username: 'bravo-account', handle: 'Alpha', displayName: 'Mia' }
        ]
    });
    await waitFor(() => communicationFriendCards(harness).length === 3, 'accepted friendships did not load in the communication section');
    assert.equal(harness.friendList.children[0].children[1].children[0].querySelector('.community-friend-name').textContent, 'Echo Platforms');
    assert.deepEqual(
        communicationFriendGroups(harness).map(group => group.querySelector('.community-friend-letter-heading').textContent),
        ['A', 'M', 'Z']
    );
    assert.deepEqual(
        communicationFriendCards(harness).map(card => card.querySelector('.community-friend-name').textContent),
        ['Aiden', 'Mia', 'Zoe'],
        'friend ordering should follow displayed nicknames'
    );
    assert.deepEqual(
        communicationFriendCards(harness).map(card => card.querySelector('.community-friend-handle').textContent),
        ['@zulu', '@Alpha', '@bravo'],
        'handles should remain visible while nickname initials determine ordering'
    );
});

test('@wkjasdkaqwq sees only server-provided friends and no local demo friends', async () => {
    const harness = createHarness('https://example.test/community?tab=friend', {
        viewerUsername: 'wkjasdkaqwq',
        friends: [
            { username: 'real-friend', handle: 'real-friend', displayName: 'Real Friend' }
        ]
    });
    harness.window.dispatchEvent({
        type: 'community:profile-snapshot-change',
        detail: { success: true, isOwnProfile: true, username: 'wkjasdkaqwq', handle: '@wkjasdkaqwq', nickname: 'cwkjasdka' }
    });
    await waitFor(
        () => communicationFriendCards(harness).some(card => card.querySelector('.community-friend-handle')?.textContent === '@real-friend'),
        'the server-provided friend did not render'
    );
    assert.equal(communicationFriendCards(harness).length, 1, 'the account should show only its server-provided friend');
    assert.equal(communicationFriendCards(harness).some(card => card.classList.contains('community-friend-item-demo')), false);
    assert.equal(communicationFriendGroups(harness).length, 1, 'the alphabet groups should reflect only real friends');
});

test('the Friend requests option shows only incoming pending friend-request notifications', async () => {
    const harness = createHarness('https://example.test/community?tab=friend&option=request', {
        notifications: [
            { id: 'incoming-1', type: 'incoming_request', status: 'pending', username: 'alice', handle: 'alice', displayName: 'Alice', createdAt: '2026-12-20T10:00:00Z' },
            { id: 'accepted-1', type: 'friend_accepted', status: 'accepted', username: 'bob', handle: 'bob', displayName: 'Bob', createdAt: '2026-12-19T10:00:00Z' }
        ]
    });
    await waitFor(() => harness.friendRequestsList.children.length === 1, 'incoming request was not rendered in the Request option');
    assert.equal(harness.friendRequestsPanel.hidden, false);
    assert.equal(harness.friendPanel.hidden, true, 'the friend list should not appear in the Request option');
    assert.equal(harness.friendRequestsList.children[0].querySelector('.community-notification-message'), null, 'the request explanation should not appear in the Request option');
    assert.equal(harness.friendRequestsList.children[0].querySelector('.community-friend-request-name').textContent, 'Alice');
    assert.equal(harness.friendRequestsList.children[0].querySelector('.community-friend-request-handle').textContent, '@alice');
    assert.ok(harness.friendRequestsList.children[0].querySelector('.community-friend-request-time'));
    assert.equal(harness.friendRequestsList.querySelectorAll('.community-notification-item').length, 1, 'accepted-friend notifications must not appear in the Request option');
    const requestItemCss = homeHtml.match(/#communityFriendRequestsList\s+\.community-notification-item\s*\{([^}]*)\}/)?.[1] || '';
    assert.match(requestItemCss, /border:\s*0\b/);
    assert.match(requestItemCss, /background:\s*transparent\b/);
    assert.match(requestItemCss, /box-shadow:\s*none\b/);
    assert.equal(harness.friendRequestsList.querySelector('.community-notification-accept').querySelector('img').getAttribute('src'), '/resource/icon/bootstrap-icons/check2.svg');
    assert.equal(harness.friendRequestsList.querySelector('.community-notification-reject').querySelector('img').getAttribute('src'), '/resource/icon/bootstrap-icons/x.svg');
    assert.ok(harness.friendRequestsList.querySelector('.community-notification-accept').getAttribute('aria-label'));
    assert.ok(harness.friendRequestsList.querySelector('.community-notification-reject').getAttribute('aria-label'));
    assert.match(homeHtml, /#communityFriendRequestsList \.community-friend-request-actions button \{[^}]*width: 25px; min-width: 25px; min-height: 25px; height: 25px;/);
    assert.match(homeHtml, /#communityFriendRequestsList \.community-friend-request-actions button img \{[^}]*width: 22px; height: 22px;/);
    assert.match(homeHtml, /#communityFriendRequestsList \.community-friend-request-actions button:active:not\(:disabled\) \{[^}]*transform: translate\(2px, 2px\);[^}]*background: transparent !important;/);
    assert.match(homeHtml, /#communityFriendRequestsList \.community-friend-request-actions button \{[^}]*-webkit-tap-highlight-color: transparent;/);
});

test('the Friend requests option stays clear when there are no pending requests', async () => {
    const harness = createHarness('https://example.test/community?tab=friend&option=request', {
        notifications: [
            { id: 'accepted-only', type: 'friend_accepted', status: 'accepted', username: 'bob', handle: 'bob', displayName: 'Bob' }
        ]
    });
    await waitFor(() => harness.friendRequestsPanel.hidden === false, 'the Request option did not open');
    assert.equal(harness.friendRequestsList.children.length, 0, 'accepted-friend updates do not count as requests');
    assert.equal(harness.friendRequestsPanel.querySelector('.community-tab-empty-state'), null, 'no empty-state card should be added');
});

test('the Search option opens a search box inside the Friend tab', async () => {
    const harness = createHarness('https://example.test/community?tab=friend&option=search', { notifications: [] });
    await waitFor(() => harness.friendSearchPanel.hidden === false, 'the Friend Search option panel did not open');
    assert.equal(harness.friendPage.hidden, false);
    assert.equal(harness.friendPanel.hidden, true);
    assert.equal(harness.friendRequestsPanel.hidden, true);
    assert.equal(harness.friendSearchInput.getAttribute('type'), 'search');
    assert.equal(harness.friendSearchInput.getAttribute('data-i18n-placeholder'), 'communityFriendSearchPlaceholder');
});

test('the target account receives twenty virtual null-identity requests removable by either action', async () => {
    const harness = createHarness('https://example.test/community?tab=friend&option=request', {
        authenticatedUsername: 'wkjasdkaqwq', notifications: []
    });
    await waitFor(() => harness.friendRequestsList.children.length === 20, 'the target account did not receive twenty virtual requests');
    const first = harness.friendRequestsList.children[0];
    assert.equal(first.querySelector('.community-friend-request-handle').textContent, '@');
    assert.equal(first.querySelector('.community-friend-request-name').textContent, 'Community member');
    first.querySelector('.community-notification-accept').click();
    assert.equal(harness.friendRequestsList.children.length, 19, 'accept should remove a virtual request without calling the API');
    harness.friendRequestsList.children[0].querySelector('.community-notification-reject').click();
    assert.equal(harness.friendRequestsList.children.length, 18, 'decline should remove a virtual request without calling the API');
    assert.equal(harness.requests.filter(request => request.path === '/community-api/friend-requests' && request.method === 'POST').length, 0);
    const other = createHarness('https://example.test/community?tab=friend&option=request', {
        authenticatedUsername: 'another-user', notifications: []
    });
    await waitFor(() => other.friendRequestsPanel.hidden === false, 'the other account request panel did not open');
    assert.equal(other.friendRequestsList.children.length, 0, 'virtual requests must not leak to other accounts');
});

test('other viewers do not see local demo friends', async () => {
    const harness = createHarness('https://example.test/community?tab=friend', {
        viewerUsername: 'another-viewer',
        friends: []
    });
    harness.window.dispatchEvent({
        type: 'community:profile-snapshot-change',
        detail: { success: true, isOwnProfile: true, username: 'another-viewer', handle: 'another-viewer', nickname: 'Another Viewer' }
    });
    await waitFor(
        () => harness.viewerAvatar.href === '/community/profile/@another-viewer'
            && harness.friendStatus.hidden,
        'the non-owner viewer identity was not loaded'
    );
    const demoFriends = communicationFriendCards(harness)
        .filter(card => card.classList.contains('community-friend-item-demo'));
    assert.equal(demoFriends.length, 0);
});

test('reopening the Friend tab refreshes accepted friendships after the cached list changes', async () => {
    const acceptedFriend = { id: 'friend-new', username: 'david', handle: 'david-handle', displayName: 'David' };
    const harness = createHarness('https://example.test/community?tab=friend', {
        notificationResponses: [
            { status: 200, response: { success: true, notifications: [], friends: [] } },
            { status: 200, response: { success: true, notifications: [], friends: [acceptedFriend] } }
        ]
    });
    await waitFor(() => harness.friendStatus.hidden && harness.requests.filter(request => request.path === '/community-api/friend-requests' && request.method === 'GET').length === 1, 'the initial empty friend list did not load');
    assert.equal(communicationFriendCards(harness).length, 0);
    assert.equal(harness.document.getElementById('communityFriendEmpty'), null);

    harness.tabLinks.feed.click();
    assert.equal(harness.window.location.searchParams.get('tab'), 'feed');
    harness.tabLinks.friend.click();
    await waitFor(
        () => harness.requests.filter(request => request.path === '/community-api/friend-requests' && request.method === 'GET').length === 2,
        'reopening the Friend tab did not refresh its cached relationship list'
    );
    await waitFor(() => communicationFriendCards(harness).length === 1, 'the newly accepted friend did not appear in the communication section');
    assert.equal(communicationFriendCards(harness)[0].querySelector('.community-friend-name').textContent, 'David');
});

test('the notification page shows its empty state when there are no friend events', async () => {
    const harness = createHarness('https://example.test/community?tab=notification', { notifications: [] });
    await waitFor(() => !harness.notificationStatus.hidden, 'notification page should show its initial loading status');
    await waitFor(() => harness.notificationEmpty.hidden === false, 'empty notification state did not appear');
    assert.equal(harness.notificationList.children.length, 0);
    assert.equal(harness.notificationRetry.hidden, true);
    assert.equal(harness.notificationStatus.hidden, true);
});

test('notification loading errors expose retry and a successful retry restores the empty state', async () => {
    const harness = createHarness('https://example.test/community?tab=notification', {
        notificationResponses: [
            { status: 503, response: { success: false, message: 'temporarily unavailable' } },
            { status: 200, response: { success: true, notifications: [] } }
        ]
    });
    await waitFor(() => !harness.notificationRetry.hidden, 'failed notification load should expose retry');
    assert.equal(harness.notificationEmpty.hidden, true);

    harness.notificationRetry.click();
    await waitFor(() => harness.notificationEmpty.hidden === false, 'successful retry should show the empty state');
    assert.equal(harness.notificationRetry.hidden, true);
    assert.equal(harness.requests.filter(request => request.method === 'GET' && request.path === '/community-api/friend-requests').length, 2);
});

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

test('profile Badge panel renders the API-authorized 2026 Sponsor badge with localized names', async () => {
    const verified = createHarness('https://example.test/community/profile/@wkjasdkaqwq?tag=badge', {
        profileResponse: { username: 'wkjasdkaqwq', nickname: 'cwkjasdka', hasSponsorBadge: true }
    });
    const verifiedBadge = verified.main.querySelector('.community-profile-badge-official');
    assert.ok(verifiedBadge, 'the verified user should receive an official badge');
    await waitFor(() => verified.main.querySelector('.community-profile-name')?.textContent === 'cwkjasdka', 'the verified account nickname did not load');
    const identityGroup = verified.main.querySelector('.community-profile-identity-group');
    const organizationLogoContainer = verified.main.querySelector('.community-profile-organization-logo-container');
    assert.ok(organizationLogoContainer, 'the Echo organization logo should be shown for the target account');
    assert.ok(identityGroup.classList.contains('has-organization-badge'));
    assert.equal(organizationLogoContainer.dataset.organizationBadge, 'echo');
    assert.equal(organizationLogoContainer.querySelector('.community-profile-organization-logo').getAttribute('src'), '/resource/echo%20logo.png');
    const profileNameRow = verified.main.querySelector('.community-profile-name-row');
    assert.equal(organizationLogoContainer.parentElement, profileNameRow);
    assert.ok(profileNameRow.children.indexOf(organizationLogoContainer) < profileNameRow.children.indexOf(verified.main.querySelector('.community-profile-name')));
    const profileMembershipBadge = profileNameRow.querySelector('.community-profile-badge-membership-name');
    assert.ok(profileMembershipBadge, 'the membership badge should appear beside the profile nickname');
    assert.ok(profileNameRow.children.indexOf(organizationLogoContainer) < profileNameRow.children.indexOf(profileMembershipBadge));
    assert.ok(profileNameRow.children.indexOf(profileMembershipBadge) < profileNameRow.children.indexOf(verified.main.querySelector('.community-profile-name')));
    assert.equal([...profileNameRow.children].filter(child => child.classList.contains('community-profile-organization-logo-container') || child.classList.contains('community-profile-badge')).length, 2, 'the profile identity should show at most two nickname badges');
    assert.equal(profileNameRow.querySelector('.community-profile-badge-community-name'), null, 'the third-priority community badge should be omitted from the nickname row');
    const avatarBadgeSlot = verified.main.querySelector('.community-profile-avatar-badge-slot');
    assert.ok(avatarBadgeSlot, 'the avatar should have a fixed badge slot');
    assert.equal(avatarBadgeSlot.hidden, false);
    assert.equal(avatarBadgeSlot.querySelectorAll('.community-profile-badge-official').length, 1);
    assert.equal(verifiedBadge.dataset.badgeCategory, 'official');
    assert.equal(verifiedBadge.getAttribute('role'), 'img');
    assert.equal(verifiedBadge.getAttribute('aria-label'), 'Officially verified');
    const badgeIcon = verifiedBadge.querySelector('.community-profile-badge-icon');
    assert.ok(badgeIcon, 'the official badge should contain its icon');
    assert.equal(badgeIcon.style.maskImage, 'url("/resource/icon/bootstrap-icons/patch-check-fill.svg")');
    assert.equal(badgeIcon.style.webkitMaskImage, badgeIcon.style.maskImage);
    assert.equal(verified.main.querySelector('.community-profile-badges-empty'), null);
    const badgesPanel = verified.main.querySelector('.community-profile-badges-panel');
    assert.ok(badgesPanel.classList.contains('has-badges'), 'a populated badge list should use its horizontal layout');
    assert.equal(badgesPanel.children[0].dataset.badgeCategory, 'organization');
    assert.equal(badgesPanel.children[0].querySelector('.community-profile-organization-logo-container').dataset.organizationBadge, 'echo');
    assert.equal(badgesPanel.children[1].dataset.badgeCategory, 'official');
    assert.equal(badgesPanel.children[1].className.includes('community-profile-badge-official'), true);
    assert.equal(badgesPanel.querySelectorAll('.community-profile-badge-official').length, 1, 'the Badge tab should retain its official badge entry');
    const communityBadgeRow = badgesPanel.children[2];
    assert.equal(communityBadgeRow.className, 'community-profile-badges-community-row', 'the community series should remain below the official series');
    const membershipBadge = communityBadgeRow.children[0];
    assert.equal(membershipBadge.classList.contains('community-profile-badge-membership'), true, 'the membership badge should be first within the community series');
    assert.equal(membershipBadge.dataset.badgeCategory, 'community');
    assert.equal(membershipBadge.getAttribute('aria-label'), 'Membership badge');
    assert.equal(membershipBadge.querySelector('.community-profile-badge-membership-icon').style.maskImage, 'url("/resource/icon/bootstrap-icons/gem.svg")');
    assert.equal(communityBadgeRow.children.length, 2, 'membership and community care badges should share the community row');
    const communityBadge = communityBadgeRow.children[1];
    assert.equal(communityBadge.dataset.badgeCategory, 'community');
    assert.equal(communityBadge.getAttribute('role'), 'button');
    assert.equal(communityBadge.getAttribute('tabindex'), '0');
    assert.equal(communityBadge.getAttribute('aria-label'), '2026 Sponsor');
    const communityBadgeIcon = communityBadge.querySelector('.community-profile-badge-community-icon');
    assert.ok(communityBadgeIcon, 'the community badge should contain the Font Awesome icon');
    assert.equal(communityBadgeIcon.style.maskImage, 'url("/resource/icon/fontawesome/hand-holding-heart.svg")');
    assert.equal(communityBadgeIcon.style.webkitMaskImage, communityBadgeIcon.style.maskImage);

    verified.window.SiteI18n = {
        locale: 'zh-cn',
        translate(key) {
            return key === 'communityProfileBadgeOfficialVerified' ? '官方认证'
                : key === 'communityProfileBadgeCommunityCare' ? '2026 赞助者'
                    : key === 'communityProfileBadgeMembership' ? '会员徽章' : key;
        }
    };
    verified.window.dispatchEvent({ type: 'site:languagechange' });
    assert.equal(verifiedBadge.getAttribute('aria-label'), '官方认证');
    assert.equal(verifiedBadge.title, '官方认证');
    assert.equal(communityBadge.getAttribute('aria-label'), '2026 赞助者');
    assert.equal(communityBadge.title, '2026 赞助者');
    assert.equal(membershipBadge.getAttribute('aria-label'), '会员徽章');
    assert.equal(membershipBadge.title, '会员徽章');

    const regular = createHarness('https://example.test/community/profile/@author?tag=badge');
    assert.equal(regular.main.querySelector('.community-profile-badge-official'), null);
    assert.equal(regular.main.querySelector('.community-profile-badge-community'), null);
    assert.equal(regular.main.querySelector('.community-profile-badge-membership'), null);
    assert.equal(regular.main.querySelector('.community-profile-organization-logo-container'), null);
    assert.equal(regular.main.querySelector('.community-profile-avatar-badge-slot').hidden, true);
    assert.equal(regular.main.querySelector('.community-profile-badges-empty').textContent, 'No badges yet.');

    const formerTarget = createHarness('https://example.test/community/profile/@wkjasdka?tag=badge');
    assert.equal(formerTarget.main.querySelector('.community-profile-badge-official'), null, 'the previously mistyped username must not receive the badge');
    assert.equal(formerTarget.main.querySelector('.community-profile-badge-community'), null, 'the previously mistyped username must not receive the community award');
    assert.equal(formerTarget.main.querySelector('.community-profile-badge-membership'), null, 'the previously mistyped username must not receive the membership badge');
    assert.equal(formerTarget.main.querySelector('.community-profile-organization-logo-container'), null, 'the previously mistyped username must not receive the Echo organization logo');
    assert.equal(formerTarget.main.querySelector('.community-profile-avatar-badge-slot').hidden, true);
    assert.equal(formerTarget.main.querySelector('.community-profile-badges-empty').textContent, 'No badges yet.');

    const targetPost = { ...post('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Target account outside its profile'), username: 'wkjasdkaqwq', handle: 'wkjasdkaqwq', author: 'cwkjasdka' };
    const regularPost = { ...post('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Regular account'), username: 'author', author: 'A community member' };
    const outsideProfile = createHarness('https://example.test/community?tab=feed', { feedPosts: [targetPost, regularPost] });
    await waitFor(() => outsideProfile.feedIds().length === 2, 'the external feed did not render both fixture posts');
    const targetCard = outsideProfile.postsElement.querySelectorAll('.community-home-post').find(card => card.dataset.postId === targetPost.id);
    const targetNameRow = targetCard.querySelector('.community-home-post-name-row');
    const inlineOrganization = targetNameRow.querySelector('.community-inline-organization-badge');
    const inlineMembership = targetNameRow.querySelector('.community-inline-membership-badge');
    assert.equal(targetNameRow.classList.contains('has-membership-nickname'), true, 'member nickname rows receive the animated name style hook');
    assert.equal(targetNameRow.querySelector('.community-inline-official-badge'), null, 'the verified badge should no longer be beside the author name');
    assert.ok(inlineOrganization, 'the Echo organization logo should remain beside the target author outside their profile');
    assert.ok(inlineMembership, 'the membership badge should appear beside the target author outside their profile');
    assert.ok(targetNameRow.children.indexOf(inlineOrganization) < targetNameRow.children.indexOf(inlineMembership), 'organization should precede membership on the feed');
    assert.ok(targetNameRow.children.indexOf(inlineMembership) < targetNameRow.children.indexOf(targetNameRow.querySelector('.community-home-post-author')), 'membership should precede the nickname on the feed');
    assert.equal([...targetNameRow.children].filter(child => ['community-inline-organization-badge', 'community-inline-employee-badge', 'community-inline-membership-badge', 'community-inline-community-badge'].some(className => child.classList.contains(className))).length, 2, 'the feed author row should show no more than two badge icons');
    assert.equal(targetNameRow.querySelector('.community-inline-community-badge'), null, 'the lower-priority community badge should be omitted when two higher-priority icons are present');
    const targetAvatarLink = targetCard.querySelector('.community-home-post-avatar-link');
    const targetAvatarBadgeSlot = targetAvatarLink.querySelector('.community-home-avatar-badge-slot');
    assert.ok(targetAvatarBadgeSlot?.querySelector('.community-profile-badge-official'), 'the verified badge should appear at the target avatar corner');
    assert.equal(targetCard.querySelector('.community-profile-badge-community'), null, 'the community award must not appear on feed posts');
    assert.ok(targetCard.querySelector('.community-inline-membership-badge'), 'the membership badge should appear inline on feed posts');
    const regularCard = outsideProfile.postsElement.querySelectorAll('.community-home-post').find(card => card.dataset.postId === regularPost.id);
    assert.equal(regularCard.querySelector('.community-home-post-name-row').classList.contains('has-membership-nickname'), false, 'non-member nickname rows keep their normal color');
    assert.equal(regularCard.querySelector('.community-home-avatar-badge-slot'), null);
    assert.equal(regularCard.querySelector('.community-inline-organization-badge'), null);

    const targetProfile = createHarness('https://example.test/community/profile/@wkjasdkaqwq?tag=feed', {
        profileResponse: { username: 'wkjasdkaqwq', nickname: 'cwkjasdka', hasSponsorBadge: true },
        profilePages: { wkjasdkaqwq: { '': profilePage([targetPost]) } }
    });
    await waitFor(() => targetProfile.profileIds().length === 1, 'the target account profile dynamic did not render');
    const profileCard = targetProfile.profileList().querySelector('.community-home-post');
    const postAvatarBadgeSlot = profileCard.querySelector('.community-home-post-avatar-link').querySelector('.community-home-avatar-badge-slot');
    assert.ok(postAvatarBadgeSlot?.querySelector('.community-profile-badge-official'), 'verified users should retain their badge on each profile post avatar');
    assert.equal(profileCard.querySelector('.community-profile-badge-community'), null, 'the community award must not appear on profile posts');
    const profilePostNameRow = profileCard.querySelector('.community-home-post-name-row');
    const profilePostOrganization = profilePostNameRow.querySelector('.community-inline-organization-badge');
    const profilePostMembership = profilePostNameRow.querySelector('.community-inline-membership-badge');
    assert.ok(profilePostOrganization, 'the organization logo should precede the profile post nickname');
    assert.ok(profilePostMembership, 'the membership badge should appear on the target profile post');
    assert.ok(profilePostNameRow.children.indexOf(profilePostOrganization) < profilePostNameRow.children.indexOf(profilePostMembership));
    assert.ok(profilePostNameRow.children.indexOf(profilePostMembership) < profilePostNameRow.children.indexOf(profilePostNameRow.querySelector('.community-home-post-author')));
    assert.equal([...profilePostNameRow.children].filter(child => ['community-inline-organization-badge', 'community-inline-employee-badge', 'community-inline-membership-badge', 'community-inline-community-badge'].some(className => child.classList.contains(className))).length, 2);
    const profileAvatarBadgeSlot = targetProfile.main.querySelector('.community-profile-avatar-badge-slot');
    assert.ok(profileAvatarBadgeSlot?.querySelector('.community-profile-badge-official'), 'the profile identity should retain its verified badge');
    const targetProfileNameRow = targetProfile.main.querySelector('.community-profile-name-row');
    const targetProfileOrganization = targetProfileNameRow?.querySelector('.community-profile-organization-logo-container');
    const targetProfileMembership = targetProfileNameRow?.querySelector('.community-profile-badge-membership-name');
    assert.ok(targetProfileOrganization, 'the profile identity should retain its organization logo');
    assert.ok(targetProfileMembership, 'the profile identity should show the membership badge beside the nickname');
    assert.equal(targetProfileNameRow.classList.contains('has-membership-nickname'), true, 'the profile nickname row receives the membership style hook');
    assert.ok(targetProfileNameRow.children.indexOf(targetProfileOrganization) < targetProfileNameRow.children.indexOf(targetProfileMembership));
    assert.equal([...targetProfileNameRow.children].filter(child => child.classList.contains('community-profile-organization-logo-container') || child.classList.contains('community-profile-badge')).length, 2);
    const targetBadgePanel = targetProfile.main.querySelector('.community-profile-badges-panel');
    assert.equal(targetBadgePanel.querySelectorAll('.community-profile-badge-community').length, 1, 'the community award should be contained in the Badge panel');
    assert.equal(targetBadgePanel.querySelectorAll('.community-profile-badge-membership').length, 1, 'the membership badge should be contained in the Badge panel');
    const targetFeedPanel = targetProfile.main.querySelector('.community-profile-posts-section');
    const targetInfoPanel = targetProfile.main.querySelector('.community-profile-info-panel');
    const tabs = targetProfile.main.querySelectorAll('.community-profile-example-button');
    assert.equal(targetBadgePanel.hidden, true, 'the entire badge panel should be hidden when the profile feed is active');
    assert.equal(targetFeedPanel.hidden, false);
    assert.equal(targetInfoPanel.hidden, true);
    tabs.find(button => button.dataset.profileTag === 'badge').click();
    assert.equal(targetBadgePanel.hidden, false, 'all badges should be visible in the Badge tab');
    assert.equal(targetFeedPanel.hidden, true);
    tabs.find(button => button.dataset.profileTag === 'description').click();
    assert.equal(targetBadgePanel.hidden, true, 'the entire badge panel should also be hidden in the Description tab');
    assert.equal(targetInfoPanel.hidden, false);
    tabs.find(button => button.dataset.profileTag === 'feed').click();
    assert.equal(targetBadgePanel.hidden, true, 'switching back to the profile feed must hide the badge panel again');
    assert.equal(targetFeedPanel.hidden, false);
    assert.ok(targetProfile.profileList().querySelector('.community-home-avatar-badge-slot')?.querySelector('.community-profile-badge-official'), 'the post avatar badge should remain after tab switches');
    targetProfile.window.dispatchEvent({ type: 'site:languagechange' });
    const rebuiltCard = targetProfile.profileList().querySelector('.community-home-post');
    assert.ok(rebuiltCard.querySelector('.community-home-avatar-badge-slot')?.querySelector('.community-profile-badge-official'), 'the verified badge should survive language-triggered card recreation');
    assert.ok(rebuiltCard.querySelector('.community-inline-organization-badge'), 'the organization logo should survive language-triggered card recreation');
    assert.ok(rebuiltCard.querySelector('.community-inline-membership-badge'), 'the membership badge should survive language-triggered card recreation');
    assert.equal(targetBadgePanel.hidden, true, 'language changes should not expose the badge panel on the feed');

    const regularProfile = createHarness('https://example.test/community/profile/@author?tag=feed', {
        profilePages: { author: { '': profilePage([regularPost]) } }
    });
    await waitFor(() => regularProfile.profileIds().length === 1, 'the regular account profile dynamic did not render');
    assert.equal(regularProfile.profileList().querySelector('.community-home-avatar-badge-slot'), null, 'users without an award must not receive an avatar badge');
    assert.equal(regularProfile.profileList().querySelector('.community-inline-organization-badge'), null, 'users without an organization badge must not receive its logo');

    const outsideComment = createHarness(`https://example.test/community?post=${outsidePost.id}`, {
        outsidePost: { ...outsidePost, commentCount: 1 },
        commentsResponse: {
            success: true,
            comments: [{ id: 'comment-echo', username: 'wkjasdkaqwq', author: 'cwkjasdka', content: 'A community comment', createdAt: '2026-12-18T12:00:00Z' }],
            hasMore: false,
            commentCount: 1
        }
    });
    await waitFor(() => Boolean(outsideComment.main.querySelector('.community-home-comment')), 'the target account comment did not render');
    const commentMeta = outsideComment.main.querySelector('.community-home-comment-meta');
    assert.equal(commentMeta.querySelector('.community-inline-official-badge'), null);
    const commentMembership = commentMeta.querySelector('.community-inline-membership-badge');
    assert.ok(commentMembership, 'the target membership badge should appear beside their comment name');
    assert.equal(commentMeta.classList.contains('has-membership-nickname'), true, 'member comment names receive the membership style hook');
    assert.ok(commentMeta.querySelector('.community-inline-organization-badge'));
    assert.ok(commentMeta.children.indexOf(commentMeta.querySelector('.community-inline-organization-badge')) < commentMeta.children.indexOf(commentMembership));
    assert.ok(commentMeta.children.indexOf(commentMembership) < commentMeta.children.indexOf(commentMeta.querySelector('.community-home-comment-author')));
    assert.equal([...commentMeta.children].filter(child => ['community-inline-organization-badge', 'community-inline-employee-badge', 'community-inline-membership-badge', 'community-inline-community-badge'].some(className => child.classList.contains(className))).length, 2);
    assert.equal(commentMeta.querySelector('.community-inline-community-badge'), null);
    const commentAvatarWrap = outsideComment.main.querySelector('.community-home-comment-avatar-wrap');
    const commentAvatarBadgeSlot = commentAvatarWrap.querySelector('.community-home-avatar-badge-slot');
    assert.ok(commentAvatarBadgeSlot?.querySelector('.community-profile-badge-official'));
});

test('@h and @channgal receive the official wrench badge before their nickname and in the Badge tab', () => {
    for (const username of ['h', 'channgal']) {
        const profile = createHarness(`https://example.test/community/profile/@${username}?tag=badge`, {
            profileResponse: { username, nickname: username }
        });
        const panel = profile.main.querySelector('.community-profile-badges-panel');
        const badge = panel.querySelector('.community-profile-badge-employee');
        assert.ok(badge, `@${username} should receive the official employee badge`);
        assert.equal(badge.parentElement, panel, `@${username}'s badge should appear in the Badge panel`);
        assert.equal(badge.dataset.badgeCategory, 'official');
        assert.equal(badge.getAttribute('role'), 'button');
        assert.equal(badge.getAttribute('tabindex'), '0');
        assert.equal(badge.getAttribute('aria-label'), 'Official tester badge');
        const icon = badge.querySelector('.community-profile-badge-employee-icon');
        assert.ok(icon, 'the official employee badge should render its Bootstrap wrench icon');
        assert.equal(icon.style.maskImage, 'url("/resource/icon/bootstrap-icons/wrench-adjustable.svg")');
        assert.equal(icon.style.webkitMaskImage, icon.style.maskImage);
        const nameRow = profile.main.querySelector('.community-profile-name-row');
        const identityBadge = nameRow.querySelector('.community-profile-badge-employee-name');
        const nickname = nameRow.querySelector('.community-profile-name');
        assert.ok(identityBadge, `@${username}'s wrench badge should appear before the nickname`);
        assert.equal(identityBadge.dataset.badgeCategory, 'official');
        assert.ok(nameRow.children.indexOf(identityBadge) < nameRow.children.indexOf(nickname));
        assert.equal(nameRow.children.indexOf(identityBadge), 0, 'without an organization badge, the wrench badge should lead the name row');
        assert.equal(profile.main.querySelectorAll('.community-profile-badge-employee').length, 2, 'show one wrench badge by the nickname and one in the Badge tab');
        const avatarBadgeSlot = profile.main.querySelector('.community-profile-avatar-badge-slot');
        assert.equal(avatarBadgeSlot.hidden, true, 'employee icons should not occupy the verified avatar slot');
        assert.equal(avatarBadgeSlot.querySelector('.community-profile-badge-employee'), null);
        profile.window.SiteI18n = {
            locale: 'zh-cn',
            translate(key) { return key === 'communityProfileBadgeOfficialEmployee' ? '官方测试员徽标' : key; }
        };
        profile.window.dispatchEvent({ type: 'site:languagechange' });
        assert.equal(badge.getAttribute('aria-label'), '官方测试员徽标');
        assert.equal(badge.title, '官方测试员徽标');
    }

    const other = createHarness('https://example.test/community/profile/@another-user?tag=badge');
    assert.equal(other.main.querySelector('.community-profile-badge-employee'), null, 'other accounts must not receive the employee badge');
});

test('employee wrench badges appear wherever @h and @channgal names appear in Community', async () => {
    for (const username of ['h', 'channgal']) {
        const employeePost = {
            ...post(`${username === 'h' ? '55555555-5555-4555-8555-555555555555' : '66666666-6666-4666-8666-666666666666'}`, `A post by @${username}`),
            username,
            handle: username,
            author: `Employee ${username}`
        };

        const feedHarness = createHarness('https://example.test/community?tab=feed', { feedPosts: [employeePost] });
        await waitFor(() => feedHarness.feedIds().length === 1, `@${username}'s feed post did not render`);
        const feedCard = feedHarness.postsElement.querySelector('.community-home-post');
        const feedNameRow = feedCard.querySelector('.community-home-post-name-row');
        const feedEmployeeBadge = feedNameRow.querySelector('.community-inline-employee-badge');
        const feedNickname = feedNameRow.querySelector('.community-home-post-author');
        assert.ok(feedEmployeeBadge, `@${username}'s employee badge should appear on a feed post`);
        assert.ok(feedNameRow.children.indexOf(feedEmployeeBadge) < feedNameRow.children.indexOf(feedNickname));
        const feedAvatarSlot = feedCard.querySelector('.community-home-avatar-badge-slot');
        assert.equal(feedAvatarSlot?.querySelector('.community-profile-badge-employee') ?? null, null, 'the employee badge should remain beside the name rather than overlaying the avatar');

        const profileHarness = createHarness(`https://example.test/community/profile/@${username}?tag=feed`, {
            profileResponse: { username, nickname: `Employee ${username}` },
            profilePages: { [username]: { '': profilePage([employeePost]) } }
        });
        await waitFor(() => profileHarness.profileIds().length === 1, `@${username}'s profile post did not render`);
        const profileNameRow = profileHarness.profileList().querySelector('.community-home-post-name-row');
        assert.ok(profileNameRow.querySelector('.community-inline-employee-badge'), `@${username}'s badge should appear on their profile post`);
        assert.ok(profileNameRow.children.indexOf(profileNameRow.querySelector('.community-inline-employee-badge')) < profileNameRow.children.indexOf(profileNameRow.querySelector('.community-home-post-author')));

        const commentHarness = createHarness(`https://example.test/community?post=${outsidePost.id}`, {
            outsidePost: { ...outsidePost, commentCount: 1 },
            commentsResponse: {
                success: true,
                comments: [{ id: `employee-${username}`, username, author: `Employee ${username}`, content: 'A comment', createdAt: '2026-12-18T12:00:00Z' }],
                hasMore: false,
                commentCount: 1
            }
        });
        await waitFor(() => Boolean(commentHarness.main.querySelector('.community-home-comment')), `@${username}'s comment did not render`);
        const commentMeta = commentHarness.main.querySelector('.community-home-comment-meta');
        const commentEmployeeBadge = commentMeta.querySelector('.community-inline-employee-badge');
        const commentAuthor = commentMeta.querySelector('.community-home-comment-author');
        assert.ok(commentEmployeeBadge, `@${username}'s badge should appear beside their comment name`);
        assert.ok(commentMeta.children.indexOf(commentEmployeeBadge) < commentMeta.children.indexOf(commentAuthor));
    }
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

const legacyFeedUrl = 'https://example.test/community?tab=feed';
const legacyProfileUrl = tag => `https://example.test/community/profile/@author?tag=${tag}`;
const legacyProfileState = () => ({
    communityView: 'profile',
    communityProfileReturnScroll: { windowX: 0, windowY: 0, mainContentScrollTop: 0 }
});
// These are already-existing entries, not tab clicks in the current version:
// every old profile tab was pushed with communityView === 'profile'.
const legacyProfileEntries = () => [
    { url: legacyFeedUrl, state: { communityView: 'feed' } },
    ...['feed', 'badge', 'description'].map(tag => ({ url: legacyProfileUrl(tag), state: legacyProfileState() }))
];

async function loadedProfileHarness(historyEntries, options = {}) {
    const harness = createHarness(historyEntries.at(-1).url, { ...options, historyEntries });
    await waitFor(() => harness.profileIds().length === feed.length, 'legacy profile did not load');
    return harness;
}

async function assertFeedReturned(harness, message) {
    await waitFor(() => harness.window.location.pathname === '/community'
        && harness.window.location.searchParams.get('tab') === 'feed'
        && harness.postsElement.isConnected && harness.feedIds().length === feed.length, message);
    assert.deepEqual(harness.feedIds(), feedIds);
    assert.equal(harness.main.querySelector('.community-profile-layout'), null);
    assert.deepEqual(harness.navigations, [], 'return should remain in the SPA without a reload or external navigation');
}

test('without Navigation API, one browser back from an old profile tab stack safely replaces the reached tab with feed', async () => {
    const harness = await loadedProfileHarness(legacyProfileEntries());
    assert.equal(harness.window.navigation, undefined);
    assert.equal(harness.window.location.href, legacyProfileUrl('description'));
    assert.deepEqual(harness.historyEntries.slice(1).map(entry => entry.state.communityView), ['profile', 'profile', 'profile']);

    harness.window.history.back();
    await assertFeedReturned(harness, 'browser back left the old badge tab visible instead of returning to feed');
    assert.equal(harness.historyIndex(), 2, 'the fallback must replace the reached entry rather than assume it can inspect the stack');
    assert.equal(harness.historyEntries[0].url, legacyFeedUrl, 'the original feed entry must remain intact');
    assert.equal(harness.historyEntries[1].url, legacyProfileUrl('feed'));
    assert.equal(harness.historyEntries[2].url, legacyFeedUrl, 'the reached legacy badge entry becomes feed');
    assert.equal(harness.historyEntries[3].url, legacyProfileUrl('description'));
    assert.equal(harness.window.history.state?.communityView, 'feed');
    // replaceState may also update scroll metadata without changing navigation.
    assert.deepEqual(harness.historyCalls.filter(call => call !== 'replaceState'), ['back']);
    assert.equal(harness.historyEntries.length, 4, 'return must not add a history entry');
});

test('without Navigation API, Logo at the top of an old profile tab stack returns to the rendered feed', async () => {
    const harness = await loadedProfileHarness(legacyProfileEntries(), { withLogo: true });
    assert.equal(harness.window.navigation, undefined);
    assert.equal(harness.logoImage.click(), false, 'Logo should be handled in-page');
    await assertFeedReturned(harness, 'Logo left an old profile tab visible instead of returning to feed');
    assert.equal(harness.historyEntries.length, 4, 'returning to feed should not push an extra entry');
    assert.equal(harness.historyCalls.includes('pushState'), false);
    assertNoRefresh(harness);
});

test('without Navigation API, back to the same profile and same tag is not mistaken for an old tab change', async () => {
    const entries = [legacyProfileEntries()[0], ...['badge', 'badge'].map(tag => ({
        url: legacyProfileUrl(tag), state: legacyProfileState()
    }))];
    const harness = await loadedProfileHarness(entries);
    harness.window.history.back();
    await settle();
    assert.equal(harness.historyIndex(), 1);
    assert.equal(harness.window.location.href, legacyProfileUrl('badge'));
    assert.ok(harness.main.querySelector('.community-profile-layout'));
    assert.deepEqual(harness.historyCalls.filter(call => call !== 'replaceState'), ['back']);
    assert.equal(harness.historyEntries[1].url, legacyProfileUrl('badge'), 'same-tag traversal must keep the profile entry');
});

test('without Navigation API, a different profile query is not mistaken for a tab switch', async () => {
    const previous = 'https://example.test/community/profile/@author?source=other&tag=badge';
    const harness = await loadedProfileHarness([
        legacyProfileEntries()[0],
        { url: previous, state: legacyProfileState() },
        { url: legacyProfileUrl('description'), state: legacyProfileState() }
    ]);
    harness.window.history.back();
    await waitFor(() => harness.window.location.href === previous, 'back should preserve the previous query');
    assert.ok(harness.main.querySelector('.community-profile-layout'));
    assert.deepEqual(harness.historyCalls.filter(call => call !== 'replaceState'), ['back']);
    assert.equal(harness.historyEntries[1].url, previous, 'the previous profile query must remain in history');
});

test('without Navigation API, back to a different author remains a profile navigation', async () => {
    const entries = [legacyProfileEntries()[0],
        { url: 'https://example.test/community/profile/@other?tag=badge', state: legacyProfileState() },
        { url: legacyProfileUrl('description'), state: legacyProfileState() }];
    const harness = await loadedProfileHarness(entries);
    harness.window.history.back();
    await waitFor(() => harness.main.querySelector('.community-profile-username')?.textContent === '@other', 'previous author profile did not render');
    assert.equal(harness.window.location.href, entries[1].url);
    assert.deepEqual(harness.historyCalls.filter(call => call !== 'replaceState'), ['back']);
    assert.equal(harness.historyEntries[1].url, entries[1].url, 'a different profile must not be replaced with feed');
});

for (const navigationApi of [false, true]) {
    for (const priorEntry of [null, { url: 'https://outside.test/referrer', state: null }]) {
        for (const state of [null, legacyProfileState()]) {
            const label = `${navigationApi ? 'with' : 'without'} Navigation API, ${priorEntry ? 'external previous entry' : 'no previous entry'}, ${state ? 'legacy profile state' : 'null state'}`;
            test(`Logo on a directly opened profile uses SPA replace rather than back: ${label}`, async () => {
                const historyEntries = [
                    ...(priorEntry ? [priorEntry] : []),
                    { url: legacyProfileUrl('description'), state }
                ];
                const harness = await loadedProfileHarness(historyEntries, { withLogo: true, navigationApi });
                const originalIndex = harness.historyIndex();
                assert.equal(harness.logoImage.click(), false, 'Logo should be handled in-page');
                assert.equal(harness.historyCalls.includes('back'), false, 'an unknown referrer must never be navigated back to');
                await assertFeedReturned(harness, 'direct profile Logo did not render the feed');
                assert.equal(harness.historyCalls.includes('back'), false, 'an unknown referrer must never be navigated back to');
                assert.equal(harness.historyCalls.includes('pushState'), false, 'use replace, not an additional history entry');
                assert.equal(harness.historyIndex(), originalIndex);
                assert.equal(harness.historyEntries.length, historyEntries.length);
                assert.equal(harness.historyEntries[originalIndex].url, legacyFeedUrl);
                assert.equal(harness.window.history.state?.communityView, 'feed');
                assert.deepEqual(harness.navigationCalls, []);
                if (priorEntry) assert.equal(harness.historyEntries[0].url, priorEntry.url);
                assertNoRefresh(harness);
            });
        }
    }
}

test('Navigation API skips the proven old profile chain only on one-step back, not forward', async () => {
    const harness = await loadedProfileHarness(legacyProfileEntries(), { navigationApi: true });
    const before = harness.historyEntries.map(({ url, state }) => ({ url, state: structuredClone(state) }));
    const feedKey = harness.window.navigation.entries()[0].key;
    assert.equal(harness.window.navigation.currentEntry.index, 3);
    assert.equal(harness.window.navigation.currentEntry.getState(), undefined, 'History state is distinct from Navigation API state');

    harness.window.history.back();
    await assertFeedReturned(harness, 'one back did not skip the proven old profile chain');
    assert.equal(harness.historyIndex(), 0, 'the original feed entry should be reached, not a replacement');
    assert.deepEqual(harness.navigationCalls, [{ type: 'traverseTo', key: feedKey, url: legacyFeedUrl }]);
    assert.deepEqual(harness.historyEntries.map(({ url, state }) => ({ url, state: structuredClone(state) })), before, 'traversal must not rewrite the legacy entries');

    for (const tag of ['feed', 'badge', 'description']) {
        harness.window.history.forward();
        await waitFor(() => harness.window.location.href === legacyProfileUrl(tag)
            && harness.main.querySelectorAll('.community-profile-example-button')
                .some(button => button.dataset.profileTag === tag && button.getAttribute('aria-selected') === 'true'),
        `forward should restore the ${tag} profile entry`);
    }
    assert.equal(harness.historyIndex(), 3);
    assert.equal(harness.navigationCalls.length, 1, 'forward traversal must not trigger a skip back to feed');
});

test('Navigation API does not skip an otherwise identical same-tag profile entry', async () => {
    const entries = [legacyProfileEntries()[0], ...['badge', 'badge'].map(tag => ({
        url: legacyProfileUrl(tag), state: legacyProfileState()
    }))];
    const harness = await loadedProfileHarness(entries, { navigationApi: true });
    harness.window.history.back();
    await waitFor(() => harness.historyIndex() === 1, 'same-tag back did not finish');
    assert.equal(harness.window.location.href, legacyProfileUrl('badge'));
    assert.deepEqual(harness.navigationCalls, []);
});

test('Navigation API lets Logo traverse directly to the proven feed entry before an old profile chain', async () => {
    const harness = await loadedProfileHarness(legacyProfileEntries(), { navigationApi: true, withLogo: true });
    const before = harness.historyEntries.map(({ url, state }) => ({ url, state: structuredClone(state) }));
    const feedKey = harness.window.navigation.entries()[0].key;
    assert.equal(harness.logoImage.click(), false);
    await assertFeedReturned(harness, 'Logo did not skip the proven old profile chain');
    assert.equal(harness.historyIndex(), 0);
    assert.deepEqual(harness.navigationCalls, [{ type: 'traverseTo', key: feedKey, url: legacyFeedUrl }]);
    assert.deepEqual(harness.historyEntries.map(({ url, state }) => ({ url, state: structuredClone(state) })), before);
    assertNoRefresh(harness);
});

test('Logo falls back to the feed when a proven history traversal fails', async () => {
    const harness = await loadedProfileHarness(legacyProfileEntries(), { navigationApi: true, withLogo: true });
    harness.window.navigation.traverseTo = () => {
        const failed = Promise.reject(new Error('traversal failed'));
        return { committed: failed, finished: failed };
    };
    harness.logoImage.click();
    await assertFeedReturned(harness, 'a failed Logo traversal should fall back to feed');
});

test('a failed Logo traversal does not overwrite a newer user navigation', async () => {
    const harness = await loadedProfileHarness(legacyProfileEntries(), { navigationApi: true, withLogo: true });
    let rejectTraversal;
    const pending = new Promise((_resolve, reject) => { rejectTraversal = reject; });
    harness.window.navigation.traverseTo = () => ({ committed: pending, finished: pending });
    harness.logoImage.click();
    harness.window.history.pushState({ communityView: 'group' }, '', '/community?tab=group');
    harness.window.dispatchEvent({ type: 'popstate', bubbles: false });
    rejectTraversal(new Error('traversal was interrupted'));
    await settle();
    assert.equal(harness.window.location.href, 'https://example.test/community?tab=group');
    assert.equal(harness.window.history.state.communityView, 'group');
});

test('Navigation API does not interpret a multi-entry traversal as one browser back', async () => {
    const harness = await loadedProfileHarness(legacyProfileEntries(), { navigationApi: true });
    const firstProfile = harness.window.navigation.entries()[1];
    await harness.window.navigation.traverseTo(firstProfile.key).finished;
    await waitFor(() => harness.window.location.href === legacyProfileUrl('feed')
        && harness.main.querySelectorAll('.community-profile-example-button')
            .some(button => button.dataset.profileTag === 'feed' && button.getAttribute('aria-selected') === 'true'),
    'explicit non-adjacent traversal should show its requested profile entry');
    assert.equal(harness.historyIndex(), 1);
    assert.deepEqual(harness.navigationCalls, [{ type: 'traverseTo', key: firstProfile.key, url: firstProfile.url }]);
});

for (const [boundary, entry] of [
    ['another author', { url: 'https://example.test/community/profile/@other?tag=feed', state: legacyProfileState() }],
    ['post detail', { url: `https://example.test/community?tab=feed&post=${feed[0].id}`, state: { communityView: 'detail' } }],
    ['different profile query', { url: 'https://example.test/community/profile/@author?source=other&tag=feed', state: legacyProfileState() }],
    ['cross-document profile', { url: legacyProfileUrl('feed'), state: legacyProfileState(), sameDocument: false }]
]) {
    for (const control of ['browser back', 'Logo']) {
        test(`Navigation API never jumps across ${boundary} when using ${control}`, async () => {
            const historyEntries = [legacyProfileEntries()[0], entry, ...legacyProfileEntries().slice(1)];
            const harness = await loadedProfileHarness(historyEntries, { navigationApi: true, withLogo: true });
            if (control === 'browser back') {
                harness.window.history.back();
                await waitFor(() => harness.window.location.href === legacyProfileUrl('badge')
                    && harness.main.querySelectorAll('.community-profile-example-button')
                        .some(button => button.dataset.profileTag === 'badge' && button.getAttribute('aria-selected') === 'true'),
                'back across an unproven profile chain should show the immediately preceding tab');
                assert.equal(harness.historyIndex(), 3);
            } else {
                assert.equal(harness.logoImage.click(), false);
                await assertFeedReturned(harness, 'Logo should safely replace the current profile with feed');
                assert.equal(harness.historyIndex(), 4);
                assert.equal(harness.historyCalls.includes('back'), false);
            }
            assert.deepEqual(harness.navigationCalls, [], 'do not traverse past the intervening route');
            assert.equal(harness.historyEntries[1].url, entry.url);
        });
    }
}

test('Navigation API preserves clean feed to profile back and forward navigation', async () => {
    const harness = createHarness(legacyFeedUrl, { navigationApi: true });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    harness.postsElement.querySelectorAll('.community-home-post-avatar-link')[0].click();
    await waitFor(() => harness.profileIds().length === feed.length, 'profile did not load');
    assert.equal(harness.window.location.href, legacyProfileUrl('feed'));
    harness.window.history.back();
    await assertFeedReturned(harness, 'clean single-step back did not return to feed');
    harness.window.history.forward();
    await waitFor(() => harness.window.location.href === legacyProfileUrl('feed')
        && harness.main.querySelector('.community-profile-layout'), 'clean forward did not restore the profile');
    assert.equal(harness.historyIndex(), 1);
    assert.deepEqual(harness.navigationCalls, [], 'normal back/forward should not require a skip');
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

test('direct profile refresh reapplies personal information after SiteI18n becomes ready', async () => {
    const harness = createHarness('https://example.test/community/profile/@author?tag=description', {
        noInitialI18n: true,
        profileResponse: { birthDate: '1995-06-17', gender: 'female' }
    });
    const panel = harness.main.querySelector('.community-profile-info-panel');
    const birthdayLabel = panel.querySelectorAll('dt')[0];
    const birthDate = panel.querySelector('[data-profile-info="birthDate"]');
    const gender = panel.querySelector('[data-profile-info="gender"]');
    await waitFor(() => birthDate.dataset.profileValue === '1995-06-17', 'profile personal information did not load');

    const translations = {
        communityProfileBirthday: '生日',
        communityProfileGender: '性别',
        communityProfileGenderFemale: '女',
        communityProfileNotProvided: '未提供'
    };
    harness.document.documentElement.lang = 'zh-CN';
    harness.window.SiteI18n = {
        locale: 'zh-cn',
        translate(key) { return translations[key] || key; },
        apply(root) {
            for (const element of root.querySelectorAll('dt')) {
                element.textContent = translations[element.getAttribute('data-i18n')] || element.textContent;
            }
        }
    };
    harness.window.dispatchEvent({ type: 'site:languagechange' });

    assert.equal(birthdayLabel.textContent, '生日');
    assert.equal(gender.textContent, '女');
    assert.equal(birthDate.textContent, new Date('1995-06-17T00:00:00Z').toLocaleDateString('zh-CN', {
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
    link.click();
    const profileAvatar = harness.main.querySelector('.community-profile-avatar');
    assert.equal(profileAvatar.querySelector('img'), image, 'the already rendered image must be moved, not recreated');
    assert.equal(harness.main.querySelector('.community-profile-name').textContent, 'A community member');
    await waitFor(() => harness.main.querySelector('.community-profile-description')?.textContent === 'Profile loaded', 'profile response did not arrive');
    await waitFor(() => harness.profileIds().length === feed.length, 'profile posts did not load');
    assert.equal(profileAvatar.querySelector('img'), image, 'new signature for same avatar must not reset the image');
    const renderedImages = harness.profileList().querySelectorAll('.community-home-avatar').map(avatar => avatar.querySelector('img'));
    assert.equal(renderedImages.length, feed.length);
    assert.ok(renderedImages.every(item => item && item.src === image.src),
        'each card should already display the loaded profile avatar without a separate load event or a default-initial flash');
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
    await waitFor(() => harness.profileIds().length === feed.length, 'profile posts did not load');
    const newImage = harness.images.find(item => item.src === newUrl);
    assert.ok(newImage, 'changed avatar should load in the background');
    assert.equal(profileAvatar.querySelector('img'), image, 'do not clear the visible image while loading');
    for (const avatar of harness.profileList().querySelectorAll('.community-home-avatar')) {
        assert.equal(avatar.querySelector('img')?.src, oldUrl, 'posts should retain the visible old avatar while its replacement loads');
    }
    newImage.dispatchEvent({ type: 'load' });
    assert.equal(profileAvatar.querySelector('img'), newImage, 'replace only after the changed avatar finishes loading');
    await settle();
    for (const avatar of harness.profileList().querySelectorAll('.community-home-avatar')) {
        assert.equal(avatar.querySelector('img')?.src, newUrl, 'rendered posts should follow the new profile avatar without waiting for another load');
    }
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
    await waitFor(() => harness.profileIds().length === feed.length, 'profile posts did not load');
    const newImage = harness.images.find(item => item.src === newUrl);
    assert.ok(newImage);
    newImage.dispatchEvent({ type: 'error' });
    assert.equal(profileAvatar.querySelector('img'), image, 'failed replacement should leave the visible avatar intact');
    await settle();
    for (const avatar of harness.profileList().querySelectorAll('.community-home-avatar')) {
        assert.equal(avatar.querySelector('img')?.src, oldUrl, 'a failed replacement must not erase the avatar already shown by a post');
    }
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
    const externalPost = { ...outsidePost, username: 'outside', handle: 'outside', author: 'Outside Nickname', avatarUrl };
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
    assert.deepEqual(harness.historyCalls.filter(call => call !== 'replaceState'), ['pushState']);
    assert.equal(harness.historyEntries.length, 2, 'return must replace the detail entry, not add another entry');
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
    assert.deepEqual(harness.historyCalls.filter(call => call !== 'replaceState'), ['pushState']);
    assert.equal(harness.historyEntries.length, 2);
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
    assert.ok(harness.historyCalls.includes('replaceState'), 'replace the shared detail entry');
    assert.deepEqual(harness.historyCalls.filter(call => call !== 'replaceState'), [], 'do not go back to the external referrer');
    assert.equal(harness.historyEntries.length, 1, 'return must not add a history entry');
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
    assert.ok(harness.historyCalls.includes('replaceState'));
    assert.deepEqual(harness.historyCalls.filter(call => call !== 'replaceState'), []);
    assert.equal(harness.historyEntries.length, 1);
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
    const historyCallCount = harness.historyCalls.length;
    harness.document.documentElement.classList.add('community-interaction-locked');
    assert.equal(harness.logoImage.click(), false);
    await settle();
    assert.equal(harness.detail.hidden, false);
    assert.equal(harness.window.location.searchParams.get('post'), feed[0].id);
    assert.equal(harness.historyCalls.length, historyCallCount, 'a locked Logo must not change history');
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
const profileOnly = { ...post('55555555-5555-4555-8555-555555555555', 'Only in this profile'), username: 'author', handle: 'author' };
const profileSecond = { ...post('66666666-6666-4666-8666-666666666666', 'Another profile post'), username: 'author', handle: 'author' };
const otherAuthorPost = { ...post('77777777-7777-4777-8777-777777777777', 'Different author'), username: 'other', handle: 'other', author: 'Other' };
const ownPost = { ...post('88888888-8888-4888-8888-888888888888', 'My update'), username: 'viewer', handle: 'viewer', author: 'Viewer' };
const ownSecond = { ...post('99999999-9999-4999-8999-999999999999', 'My other update'), username: 'viewer', handle: 'viewer', author: 'Viewer' };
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

test('a profile avatar loaded after its posts is propagated without waiting for any post image to load', async () => {
    const avatarUrl = 'https://avatar.test/avatars/zoe.webp';
    const first = { ...profileOnly, author: 'Zoe', avatarUrl: null };
    const second = { ...profileSecond, author: 'Zoe', avatarUrl: null };
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: [first], deferProfileResponses: true,
        profilePages: { author: { '': profilePage([first, second]) } }
    });
    await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
    cardIn(harness.postsElement, first.id).querySelector('.community-home-post-avatar-link').click();
    await waitFor(() => harness.profileIds().length === 2 && harness.pendingProfileResponses.length === 1, 'profile posts did not arrive before the profile');
    const header = harness.main.querySelector('.community-profile-avatar');
    assert.equal(header.textContent, 'Z');
    for (const id of [first.id, second.id]) {
        const avatar = profileCard(harness, id).querySelector('.community-home-avatar');
        assert.equal(avatar.textContent, 'Z', 'use the author initial while the profile avatar has not loaded');
        assert.equal(avatar.querySelector('img'), null);
    }

    harness.pendingProfileResponses[0]({ success: true, username: 'author', nickname: 'Zoe', avatarUrl });
    await waitFor(() => harness.images.some(image => image.src === avatarUrl), 'profile avatar was not requested');
    const headerImage = harness.images.find(image => image.src === avatarUrl);
    assert.equal(header.querySelector('img'), null, 'keep the initial until the header image actually loads');
    headerImage.dispatchEvent({ type: 'load' });
    assert.equal(header.querySelector('img'), headerImage);
    await settle();
    for (const id of [first.id, second.id]) {
        assert.equal(profileCard(harness, id).querySelector('.community-home-avatar').querySelector('img')?.src, avatarUrl,
            'already-rendered cards should show the loaded header avatar without firing their own load events');
    }
});

for (const hasBrokenAvatar of [false, true]) {
    test(`profile posts retain the author's initial when the avatar is ${hasBrokenAvatar ? 'unavailable' : 'unset'}, not another user's image`, async () => {
        const otherUrl = 'https://avatar.test/avatars/other.webp';
        const viewerUrl = 'https://avatar.test/avatars/viewer.webp';
        const brokenUrl = 'https://avatar.test/avatars/missing.webp';
        const zoe = { ...profileOnly, author: 'Zoe', avatarUrl: null };
        const other = { ...otherAuthorPost, avatarUrl: otherUrl };
        const harness = createHarness('https://example.test/community?tab=feed', {
            feedPosts: [zoe, other], viewerAvatarUrl: viewerUrl,
            profileResponse: { nickname: 'Zoe', avatarUrl: hasBrokenAvatar ? brokenUrl : null, description: 'Profile loaded' },
            profilePages: { author: { '': profilePage([zoe, other]) } }
        });
        await waitFor(() => harness.feedIds().length === 2, 'feed did not load');
        for (const url of [otherUrl, viewerUrl]) {
            const image = harness.images.find(item => item.src === url);
            assert.ok(image, `expected another user's ${url} image`);
            image.dispatchEvent({ type: 'load' });
        }
        cardIn(harness.postsElement, zoe.id).querySelector('.community-home-post-avatar-link').click();
        await waitFor(() => harness.profileIds().length === 1 && harness.main.querySelector('.community-profile-description')?.textContent === 'Profile loaded', 'profile did not load');
        assert.deepEqual(harness.profileIds(), [zoe.id], 'a different author must not enter this profile list');
        const header = harness.main.querySelector('.community-profile-avatar');
        const avatar = profileCard(harness, zoe.id).querySelector('.community-home-avatar');
        assert.equal(header.textContent, 'Z');
        assert.equal(avatar.textContent, 'Z');
        assert.equal(avatar.querySelector('img'), null, 'another user’s previously loaded image must not be used');
        if (hasBrokenAvatar) {
            const image = harness.images.find(item => item.src === brokenUrl);
            assert.ok(image, 'the profile avatar should be attempted');
            image.dispatchEvent({ type: 'error' });
            await settle();
            assert.equal(header.textContent, 'Z');
            assert.equal(profileCard(harness, zoe.id).querySelector('.community-home-avatar').textContent, 'Z');
            assert.equal(profileCard(harness, zoe.id).querySelector('.community-home-avatar').querySelector('img'), null);
        }
    });
}

test('direct profile posts with no avatar keep the post author initial even when the username starts differently', async () => {
    const zoe = { ...profileOnly, author: 'Zoe', avatarUrl: null };
    const harness = createHarness('https://example.test/community/profile/@author', {
        profileResponse: { nickname: 'Zoe', avatarUrl: null },
        profilePages: { author: { '': profilePage([zoe]) } }
    });
    await waitFor(() => harness.profileIds().length === 1 && harness.main.querySelector('.community-profile-name')?.textContent === 'Zoe', 'profile did not load');
    const avatar = profileCard(harness, zoe.id).querySelector('.community-home-avatar');
    assert.equal(avatar.querySelector('img'), null);
    assert.equal(avatar.textContent, 'Z', 'the fallback must use the displayed post author, not the unrelated username initial');
});

for (const profileResult of ['temporary signing failure', 'failure response', 'network failure']) {
    for (const imageResult of ['load', 'error']) {
        test(`direct profile uses a post avatar when profile data has ${profileResult}; image ${imageResult} does not trigger repeated loads`, async () => {
            const avatarUrl = 'https://avatar.test/avatars/alice.webp';
            const first = { ...profileOnly, author: 'Alice', avatarUrl };
            const second = { ...profileSecond, author: 'Alice', avatarUrl };
            const harness = createHarness('https://example.test/community/profile/@author', {
                profileRequestError: profileResult === 'network failure',
                profileResponse: profileResult === 'failure response'
                    ? { success: false, avatarUrl: null }
                    : { nickname: 'Alice', avatarUrl: null, avatarPresent: true },
                profilePages: { author: { '': profilePage([first], 'next'), next: profilePage([second]) } }
            });
            const sourceImages = () => harness.images.filter(image => image.src === avatarUrl);
            await waitFor(() => harness.profileIds().length === 1 && sourceImages().length > 0, 'profile did not try the post avatar');
            const header = harness.main.querySelector('.community-profile-avatar');
            assert.equal(sourceImages().length, 1, 'the post avatar should be loaded once for the profile, not separately per card');
            assert.equal(header.querySelector('img'), null);
            const sourceImage = sourceImages()[0];
            sourceImage.dispatchEvent({ type: imageResult });
            await settle();
            if (imageResult === 'load') {
                assert.equal(header.querySelector('img'), sourceImage, 'a post-provided image should become the profile avatar');
                assert.equal(profileCard(harness, first.id).querySelector('.community-home-avatar').querySelector('img')?.src, avatarUrl,
                    'already-rendered cards should immediately follow the loaded profile avatar');
            } else {
                assert.equal(header.querySelector('img'), null);
                assert.equal(profileCard(harness, first.id).querySelector('.community-home-avatar').textContent, 'A');
            }

            profileMore(harness).click();
            await waitFor(() => harness.profileIds().length === 2, 'profile pagination did not finish');
            harness.window.dispatchEvent({ type: 'site:languagechange' });
            await settle();
            for (const id of [first.id, second.id]) {
                const avatar = profileCard(harness, id).querySelector('.community-home-avatar');
                if (imageResult === 'load') assert.equal(avatar.querySelector('img')?.src, avatarUrl);
                else {
                    assert.equal(avatar.querySelector('img'), null);
                    assert.equal(avatar.textContent, 'A');
                }
            }
            if (imageResult === 'error') {
                assert.equal(sourceImages().length, 1, 'a failed URL must not be retried on pagination or rerender');
            }
        });
    }
}

test('a previous profile avatar finishing late cannot change another profile or its posts', async () => {
    const firstUrl = 'https://avatar.test/avatars/first.webp';
    const secondUrl = 'https://avatar.test/avatars/second.webp';
    const first = { ...profileOnly, author: 'Alice', avatarUrl: null };
    const second = { ...otherAuthorPost, author: 'Bella', avatarUrl: null };
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: [first, second], deferProfileResponses: true,
        profilePages: { author: { '': profilePage([first]) }, other: { '': profilePage([second]) } }
    });
    await waitFor(() => harness.feedIds().length === 2, 'feed did not load');
    cardIn(harness.postsElement, first.id).querySelector('.community-home-post-avatar-link').click();
    await waitFor(() => harness.profileIds().includes(first.id) && harness.pendingProfileResponses.length === 1, 'first profile did not load');
    harness.pendingProfileResponses[0]({ success: true, username: 'author', nickname: 'Alice', avatarUrl: firstUrl });
    await waitFor(() => harness.images.some(image => image.src === firstUrl), 'first avatar request did not start');
    const firstImage = harness.images.find(image => image.src === firstUrl);
    harness.window.history.back();
    await waitFor(() => harness.window.location.pathname === '/community' && harness.postsElement.isConnected, 'feed did not return');
    cardIn(harness.postsElement, second.id).querySelector('.community-home-post-avatar-link').click();
    await waitFor(() => harness.profileIds().includes(second.id) && harness.pendingProfileResponses.length === 2, 'second profile did not load');
    harness.pendingProfileResponses[1]({ success: true, username: 'other', nickname: 'Bella', avatarUrl: secondUrl });
    await waitFor(() => harness.images.some(image => image.src === secondUrl), 'second avatar request did not start');
    const secondImage = harness.images.find(image => image.src === secondUrl);
    secondImage.dispatchEvent({ type: 'load' });
    await settle();
    assert.equal(profileCard(harness, second.id).querySelector('.community-home-avatar').querySelector('img')?.src, secondUrl);
    firstImage.dispatchEvent({ type: 'load' });
    await settle();
    assert.equal(harness.window.location.pathname, '/community/profile/@other');
    assert.equal(harness.main.querySelector('.community-profile-avatar').querySelector('img')?.src, secondUrl);
    assert.equal(profileCard(harness, second.id).querySelector('.community-home-avatar').querySelector('img')?.src, secondUrl,
        'a stale load must not leak the first author’s avatar into the active profile');
});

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

test('a short dislike press only shows the hint and never submits a reaction', async () => {
    const harness = createHarness('https://example.test/community?tab=feed');
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const card = harness.postsElement.querySelectorAll('.community-home-post')[0];
    const dislike = action(card, 'dislike');
    tapDislike(dislike);
    await settle();

    assert.equal(harness.requests.some(request => request.path.endsWith('/reaction')), false, 'a short press must not submit a reaction');
    assert.equal(harness.runTimer(200), false, 'pointerup must cancel the pending long-press timer');
    assert.equal(harness.dislikeHintCard.hidden, false, 'the first short press should reveal the hint');
    assert.equal(harness.dislikeHintCard.classList.contains('is-visible'), true);
    assert.equal(harness.dislikeHintCard.parentElement.className, 'community-home-post-footer', 'the hint should be anchored to the post action area');
    assert.equal(harness.dislikeHintCard.parentElement.parentElement, card, 'the hint should remain inside the post that was tapped');
    assert.equal(harness.document.getElementById('communityDislikeHintMessage').textContent, 'Long-press interaction');
    assert.equal(card.querySelector('.community-home-post-action-status').hidden, true, 'showing guidance is not an action error');
});

test('a dislike reaction is submitted exactly once only after the 200 ms threshold', async () => {
    const harness = createHarness('https://example.test/community?tab=feed');
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const card = harness.postsElement.querySelectorAll('.community-home-post')[0];
    const dislike = action(card, 'dislike');
    const pointer = { bubbles: true, pointerId: 8, pointerType: 'touch', isPrimary: true, button: 0, clientX: 20, clientY: 20 };

    dislike.dispatchEvent({ type: 'pointerdown', ...pointer });
    assert.equal(harness.requests.some(request => request.path.endsWith('/reaction')), false, 'the reaction must not submit before the threshold');
    assert.equal(harness.runTimer(200), true, 'the long-press timer should be scheduled for 200 ms');
    await waitFor(() => harness.requests.some(request => request.path.endsWith('/reaction')), 'the long press did not submit a reaction');
    assert.deepEqual(harness.requests.find(request => request.path.endsWith('/reaction')).body, { reaction: 'dislike' });

    dislike.dispatchEvent({ type: 'pointerup', ...pointer });
    dislike.dispatchEvent({ type: 'click', bubbles: true, detail: 1 });
    await settle();
    assert.equal(harness.requests.filter(request => request.path.endsWith('/reaction')).length, 1, 'the compatibility click must not submit a second reaction');
    assert.equal(harness.dislikeHintCard.hidden, true, 'a completed long press should not display the short-press hint');
});

test('a successful long press dismisses an open hint with its closing animation', async () => {
    const harness = createHarness('https://example.test/community?tab=feed');
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const card = harness.postsElement.querySelectorAll('.community-home-post')[0];
    const dislike = action(card, 'dislike');
    tapDislike(dislike, 7);
    await settle();
    assert.equal(harness.dislikeHintCard.classList.contains('is-visible'), true, 'a short tap should open the hint first');

    const pointer = { bubbles: true, pointerId: 8, pointerType: 'touch', isPrimary: true, button: 0, clientX: 20, clientY: 20 };
    dislike.dispatchEvent({ type: 'pointerdown', ...pointer });
    assert.equal(harness.runTimer(200), true, 'the long-press threshold should trigger the reaction');
    await waitFor(() => harness.requests.some(request => request.path.endsWith('/reaction')), 'the long press did not submit a reaction');
    dislike.dispatchEvent({ type: 'pointerup', ...pointer });
    await waitFor(() => !harness.dislikeHintCard.classList.contains('is-visible'), 'a successful reaction should start the hint close animation');

    assert.equal(harness.dislikeHintCard.hidden, false, 'the hint should remain mounted while its close animation runs');
    assert.equal(harness.dislikeHintCard.getAttribute('aria-hidden'), 'true');
    assert.equal(harness.runTimer(180), true, 'the close animation timer should complete');
    assert.equal(harness.dislikeHintCard.hidden, true, 'the hint should be hidden after the close animation');
});

test('the dislike hint closes with its animation when pointer interaction leaves the bubble', async () => {
    const harness = createHarness('https://example.test/community?tab=feed');
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const card = harness.postsElement.querySelectorAll('.community-home-post')[0];
    const dislike = action(card, 'dislike');
    const like = action(card, 'like');
    tapDislike(dislike);
    await settle();
    assert.equal(harness.dislikeHintCard.classList.contains('is-visible'), true);

    harness.dislikeHintCard.dispatchEvent({ type: 'pointerdown', bubbles: true });
    assert.equal(harness.dislikeHintCard.classList.contains('is-visible'), true, 'interaction inside the bubble should keep it open');
    like.dispatchEvent({ type: 'pointerdown', bubbles: true });
    assert.equal(harness.dislikeHintCard.classList.contains('is-visible'), false, 'pointer interaction outside should start the closing animation');
    assert.equal(harness.dislikeHintCard.hidden, false, 'the bubble should remain mounted during the animation');
    assert.equal(harness.runTimer(180), true);
    assert.equal(harness.dislikeHintCard.hidden, true);
});

test('the dislike hint closes with its animation when keyboard focus leaves the bubble', async () => {
    const harness = createHarness('https://example.test/community?tab=feed');
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const card = harness.postsElement.querySelectorAll('.community-home-post')[0];
    const dislike = action(card, 'dislike');
    const like = action(card, 'like');
    tapDislike(dislike);
    await settle();

    harness.dislikeHintCard.dispatchEvent({ type: 'focusin', bubbles: true });
    assert.equal(harness.dislikeHintCard.classList.contains('is-visible'), true, 'focus within the bubble should keep it open');
    like.dispatchEvent({ type: 'focusin', bubbles: true });
    assert.equal(harness.dislikeHintCard.classList.contains('is-visible'), false, 'focus moving outside should start the closing animation');
    assert.equal(harness.runTimer(180), true);
    assert.equal(harness.dislikeHintCard.hidden, true);
});

test('cancelling a dislike press does not submit or show the hint', async () => {
    const harness = createHarness('https://example.test/community?tab=feed');
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const dislike = action(harness.postsElement.querySelectorAll('.community-home-post')[0], 'dislike');
    const pointer = { bubbles: true, pointerId: 9, pointerType: 'touch', isPrimary: true, button: 0, clientX: 20, clientY: 20 };
    dislike.dispatchEvent({ type: 'pointerdown', ...pointer });
    dislike.dispatchEvent({ type: 'pointercancel', ...pointer });
    assert.equal(harness.runTimer(200), false, 'pointercancel must clear the long-press timer');
    dislike.dispatchEvent({ type: 'pointerdown', ...pointer, pointerId: 10 });
    dislike.dispatchEvent({ type: 'pointermove', ...pointer, pointerId: 10, clientX: 40 });
    assert.equal(harness.runTimer(200), false, 'a deliberate movement must clear the long-press timer');
    assert.equal(harness.requests.some(request => request.path.endsWith('/reaction')), false);
    assert.equal(harness.dislikeHintCard.hidden, true, 'a cancelled gesture is not a short tap');
});

test('the hint X closes only the current card and “do not show again” persists safely', async () => {
    const harness = createHarness('https://example.test/community?tab=feed');
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const dislike = action(harness.postsElement.querySelectorAll('.community-home-post')[0], 'dislike');
    const close = harness.document.getElementById('communityDislikeHintClose');
    const dontShowAgain = harness.document.getElementById('communityDislikeHintDontShowAgain');

    tapDislike(dislike);
    await settle();
    close.click();
    assert.equal(harness.dislikeHintCard.classList.contains('is-visible'), false, 'X should close the visible card');
    assert.equal(harness.localStorage.getItem('community-dislike-long-press-hint-dismissed-v1'), null, 'X must not persist the choice');

    tapDislike(dislike, 10);
    await settle();
    assert.equal(harness.dislikeHintCard.classList.contains('is-visible'), true, 'the hint should be available again after an X dismissal');
    dontShowAgain.click();
    assert.equal(harness.localStorage.getItem('community-dislike-long-press-hint-dismissed-v1'), '1');
    assert.equal(harness.dislikeHintCard.classList.contains('is-visible'), false);

    tapDislike(dislike, 11);
    await settle();
    assert.equal(harness.dislikeHintCard.classList.contains('is-visible'), false, 'the persistent choice should suppress later hints');
    assert.equal(harness.requests.some(request => request.path.endsWith('/reaction')), false, 'short presses remain non-submitting after dismissal');
});

test('own profile post dislikes remain disabled with no save-error prompt, while likes remain available', async () => {
    const url = 'https://example.test/community/profile/@viewer';
    for (const ownReaction of [null, 'dislike']) {
        const ownPostWithReaction = { ...ownPost, viewerReaction: ownReaction, dislikeCount: ownReaction === 'dislike' ? 1 : 0 };
        const harness = createHarness(url, {
            profilePages: { viewer: { '': profilePage([ownPostWithReaction]) } }
        });
        await waitFor(() => harness.profileIds().length === 1, 'own profile post did not load');
        const card = profileCard(harness, ownPost.id);
        const dislike = action(card, 'dislike');
        assert.equal(dislike.disabled, true, `own-post dislike must be disabled for reaction ${ownReaction}`);
        assert.equal(action(card, 'like').disabled, false, 'liking an own post remains available');
        dislike.click();
        dislike.dispatchEvent({ type: 'pointerdown', bubbles: true, pointerId: 12, pointerType: 'touch', isPrimary: true, button: 0 });
        dislike.dispatchEvent({ type: 'pointerup', bubbles: true, pointerId: 12, pointerType: 'touch', isPrimary: true, button: 0 });
        assert.equal(harness.requests.some(request => request.path.endsWith('/reaction')), false, 'disabled own-post dislike must not send a request');
        assert.equal(harness.dislikeHintCard.hidden, true, 'an own-post dislike remains disabled without showing the hint');
        assert.equal(card.querySelector('.community-home-post-action-status').hidden, true, 'a blocked own-post dislike must not show a save error');
    }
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
    assert.equal(menu.querySelector('.community-home-post-add-friend'), null, 'own posts must not offer adding yourself as a friend');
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

test('every feed post has a three-dot menu with an add-friend item for other authors', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', { feedPosts: [post('55555555-5555-4555-8555-555555555555', 'Friend request target')] });
    await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
    const cards = harness.postsElement.querySelectorAll('.community-home-post');
    assert.equal(cards.length, 1);
    for (const card of cards) {
        assert.ok(card.querySelector('.community-home-post-menu-toggle'), 'each post should show its options button');
        const menu = card.querySelector('.community-home-post-menu');
        assert.ok(menu, 'each post should contain an options menu');
        const addFriend = menu.querySelector('.community-home-post-add-friend');
        assert.ok(addFriend, 'another author’s post should offer the add-friend item');
        assert.equal(addFriend.getAttribute('role'), 'menuitem');
        assert.equal(addFriend.textContent, 'Add friend');
        assert.equal(menu.querySelectorAll('[role="menuitem"]').length, 1, 'other-author menus currently contain only Add friend');
    }

    const toggle = cards[0].querySelector('.community-home-post-menu-toggle');
    toggle.click();
    const firstMenu = cards[0].querySelector('.community-home-post-menu');
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(firstMenu.hidden, false);
    firstMenu.querySelector('.community-home-post-add-friend').click();
    assert.equal(harness.requests.some(request => request.path === '/community-api/friend-requests'), false, 'the request must wait for the countdown');
    assert.equal(harness.friendRequestToast.hidden, false, 'the toast should appear immediately');
    assert.equal(harness.friendRequestToastMessage.textContent, 'Your friend request will be sent shortly.');
    assert.equal(harness.runTimer(5000), true, 'the countdown should schedule a five-second send');
    await waitFor(() => harness.requests.some(request => request.path === '/community-api/friend-requests'), 'friend request was not submitted');
    await waitFor(() => cards[0].querySelector('.community-home-post-add-friend').getAttribute('aria-busy') === 'false', 'friend request did not finish');
    const request = harness.requests.find(item => item.path === '/community-api/friend-requests');
    assert.equal(request.method, 'POST');
    assert.equal(request.credentials, 'include');
    assert.equal(request.cache, 'no-store');
    assert.deepEqual(request.body, { recipientHandle: 'author' });
    assert.equal(toggle.getAttribute('aria-expanded'), 'false', 'selecting the item should close its menu');
    assert.equal(harness.document.activeElement, toggle, 'focus should return to the options button');
    assert.equal(cards[0].querySelector('.community-home-post-add-friend').disabled, false);
    assert.equal(cards[0].querySelector('.community-home-post-add-friend-label').textContent, 'Cancel friend request');
    assert.equal(cards[0].querySelector('.community-home-post-action-status').hidden, true, 'successful requests should not display a result notice');
    assert.equal(cards[0].querySelector('.community-home-post-action-status').textContent, '');
});

test('closing the friend-request toast hides it but does not cancel the countdown', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', { feedPosts: [post('56565656-5656-4565-8565-565656565656', 'Toast close target')] });
    await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
    const card = harness.postsElement.querySelector('.community-home-post');
    card.querySelector('.community-home-post-menu-toggle').click();
    card.querySelector('.community-home-post-add-friend').click();
    assert.equal(harness.requests.some(request => request.path === '/community-api/friend-requests'), false);
    harness.friendRequestToastClose.click();
    assert.equal(harness.friendRequestToast.classList.contains('is-visible'), false, 'X should only close the toast');
    assert.equal(harness.runTimer(5000), true, 'the countdown should remain active after closing the toast');
    await waitFor(() => harness.requests.some(request => request.path === '/community-api/friend-requests'), 'closing the toast should not stop the send');
    assert.equal(harness.requests.find(request => request.path === '/community-api/friend-requests').body.recipientHandle, 'author');
});

test('hovering the friend-request toast pauses and resets progress before a fresh five-second countdown', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', { feedPosts: [post('58585858-5858-4585-8585-585858585858', 'Toast hover target')] });
    await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
    const card = harness.postsElement.querySelector('.community-home-post');
    card.querySelector('.community-home-post-menu-toggle').click();
    card.querySelector('.community-home-post-add-friend').click();

    harness.friendRequestToast.dispatchEvent({ type: 'pointerenter', pointerType: 'mouse' });
    assert.equal(harness.friendRequestToast.classList.contains('is-paused'), true);
    assert.equal(harness.friendRequestToast.style.backgroundSize, '0% 100%', 'hover should reset the visual progress');
    assert.equal(harness.runTimer(5000), false, 'the send timer must pause while hovered');
    assert.equal(harness.runTimer(150), true, 'the progress reset should settle after 150ms');
    harness.friendRequestToast.dispatchEvent({ type: 'pointerleave', pointerType: 'mouse' });
    assert.equal(harness.friendRequestToast.classList.contains('is-paused'), false);
    assert.equal(harness.runTimer(5000), true, 'leaving should restart a full five-second countdown');
    await waitFor(() => harness.requests.some(request => request.path === '/community-api/friend-requests' && request.method === 'POST'), 'friend request was not sent after hover resume');
});

test('selecting text in the friend-request toast pauses and resets its progress until the selection clears', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', { feedPosts: [post('61616161-6161-4616-8616-616161616161', 'Toast selection target')] });
    await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
    const card = harness.postsElement.querySelector('.community-home-post');
    card.querySelector('.community-home-post-menu-toggle').click();
    card.querySelector('.community-home-post-add-friend').click();

    harness.setSelection({ isCollapsed: false, rangeCount: 1, getRangeAt: () => ({ intersectsNode: node => node === harness.friendRequestToast }) });
    harness.document.dispatchEvent({ type: 'selectionchange' });
    assert.equal(harness.friendRequestToast.classList.contains('is-paused'), true);
    assert.equal(harness.runTimer(5000), false, 'selected text should suspend the send timer');
    assert.equal(harness.runTimer(150), true, 'selection should reset the progress after 150ms');
    harness.setSelection({ isCollapsed: true, rangeCount: 0 });
    harness.document.dispatchEvent({ type: 'selectionchange' });
    assert.equal(harness.friendRequestToast.classList.contains('is-paused'), false);
    assert.equal(harness.runTimer(5000), true, 'clearing the selection should start a fresh countdown');
    await waitFor(() => harness.requests.some(request => request.path === '/community-api/friend-requests' && request.method === 'POST'), 'friend request was not sent after selection cleared');
});

test('touch swipe follows the finger in real time and dismisses only the toast, not the scheduled request', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', { feedPosts: [post('59595959-5959-4595-8595-595959595959', 'Toast swipe target')] });
    await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
    const card = harness.postsElement.querySelector('.community-home-post');
    card.querySelector('.community-home-post-menu-toggle').click();
    card.querySelector('.community-home-post-add-friend').click();

    harness.friendRequestToast.dispatchEvent({ type: 'pointerdown', pointerType: 'touch', pointerId: 7, clientX: 100, clientY: 30, bubbles: true });
    assert.equal(harness.friendRequestToast.classList.contains('is-paused'), true, 'touch should pause and reset progress');
    harness.document.dispatchEvent({ type: 'pointermove', pointerId: 7, clientX: 150, clientY: 32, bubbles: true });
    assert.equal(harness.friendRequestToast.classList.contains('is-swiping'), true);
    assert.equal(harness.friendRequestToast.style['--friend-request-toast-drag-x'], '50px', 'toast position should track the current pointer delta');
    harness.document.dispatchEvent({ type: 'pointermove', pointerId: 7, clientX: 210, clientY: 34, bubbles: true });
    assert.equal(harness.friendRequestToast.style['--friend-request-toast-drag-x'], '110px', 'drag position should update continuously');
    harness.document.dispatchEvent({ type: 'pointerup', pointerId: 7, clientX: 210, clientY: 34, bubbles: true });
    assert.equal(harness.friendRequestToast.classList.contains('is-visible'), false, 'right swipe should dismiss the toast');
    assert.equal(harness.friendRequestToast.classList.contains('is-swipe-dismissing'), true);
    assert.equal(harness.runTimer(5000), true, 'swipe dismissal must leave the friend-request send countdown running');
    await waitFor(() => harness.requests.some(request => request.path === '/community-api/friend-requests' && request.method === 'POST'), 'swiping the toast should not cancel the request');
    assert.equal(harness.requests.find(request => request.path === '/community-api/friend-requests' && request.method === 'POST').body.recipientHandle, 'author');
});

test('pointercancel ends touch pause and resumes a fresh countdown after progress reset', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', { feedPosts: [post('60606060-6060-4606-8606-606060606060', 'Toast cancel target')] });
    await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
    const card = harness.postsElement.querySelector('.community-home-post');
    card.querySelector('.community-home-post-menu-toggle').click();
    card.querySelector('.community-home-post-add-friend').click();

    harness.friendRequestToast.dispatchEvent({ type: 'pointerdown', pointerType: 'touch', pointerId: 9, clientX: 40, clientY: 20, bubbles: true });
    harness.document.dispatchEvent({ type: 'pointercancel', pointerId: 9, clientX: 42, clientY: 21, bubbles: true });
    assert.equal(harness.friendRequestToast.style['--friend-request-toast-drag-x'], undefined);
    assert.equal(harness.runTimer(150), true, 'pointer cancellation should finish the progress reset');
    assert.equal(harness.friendRequestToast.classList.contains('is-paused'), false);
    assert.equal(harness.runTimer(5000), true, 'pointer cancellation should resume the full send countdown');
    await waitFor(() => harness.requests.some(request => request.path === '/community-api/friend-requests' && request.method === 'POST'), 'friend request was not sent after pointer cancellation');
});

test('undoing a scheduled friend request cancels it before it is sent', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', { feedPosts: [post('57575757-5757-4575-8575-575757575757', 'Undo target')] });
    await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
    const card = harness.postsElement.querySelector('.community-home-post');
    card.querySelector('.community-home-post-menu-toggle').click();
    card.querySelector('.community-home-post-add-friend').click();
    assert.equal(harness.requests.some(request => request.path === '/community-api/friend-requests'), false);
    harness.friendRequestToastUndo.click();
    assert.equal(harness.runTimer(5000), false, 'Undo should clear the scheduled send timer');
    assert.equal(harness.requests.some(request => request.path === '/community-api/friend-requests' && request.method === 'POST'), false);
    assert.equal(card.querySelector('.community-home-post-add-friend-label').textContent, 'Add friend');
});

test('sending a friend request disables matching actions until the response settles', async () => {
    const first = post('66666666-6666-4666-8666-666666666666', 'First author post');
    const second = { ...post('77777777-7777-4777-8777-777777777777', 'Second author post'), friendRequestStatus: 'none' };
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: [first, second], deferFriendRequestResponses: true
    });
    await waitFor(() => harness.feedIds().length === 2, 'feed did not load');
    const cards = harness.postsElement.querySelectorAll('.community-home-post');
    cards[0].querySelector('.community-home-post-menu-toggle').click();
    const button = cards[0].querySelector('.community-home-post-add-friend');
    button.click();
    assert.equal(harness.requests.some(request => request.path === '/community-api/friend-requests'), false, 'the network request should wait for the toast countdown');
    harness.runTimer(5000);
    await waitFor(() => harness.requests.some(request => request.path === '/community-api/friend-requests'), 'friend request was not submitted');
    assert.equal(button.disabled, true);
    assert.equal(button.getAttribute('aria-busy'), 'true');
    assert.equal(button.querySelector('.community-home-post-add-friend-label').textContent, 'Add friend');
    assert.equal(cards[1].querySelector('.community-home-post-add-friend').disabled, true, 'duplicate author actions should also be locked');
    harness.pendingFriendRequestResponses[0]({ status: 201, response: { success: true, status: 'pending', outcome: 'sent' } });
    await waitFor(() => button.getAttribute('aria-busy') === 'false', 'friend request did not finish');
    assert.equal(button.getAttribute('aria-busy'), 'false');
});

test('an incoming friend request is accepted through the same Add friend action', async () => {
    const target = { ...post('88888888-8888-4888-8888-888888888888', 'Incoming request'), friendRequestStatus: 'incoming_pending' };
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: [target],
        friendRequestResponse: { status: 200, response: { success: true, status: 'accepted', outcome: 'accepted' } }
    });
    await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
    const card = harness.postsElement.querySelector('.community-home-post');
    const button = card.querySelector('.community-home-post-add-friend');
    assert.equal(button.disabled, false);
    assert.equal(button.querySelector('.community-home-post-add-friend-label').textContent, 'Accept request');
    button.click();
    await waitFor(() => button.querySelector('.community-home-post-add-friend-label').textContent === 'Remove friend', 'accepted relationship state was not applied');
    assert.equal(button.disabled, false);
    assert.equal(button.querySelector('.community-home-post-add-friend-icon').classList.contains('is-remove-friend'), true);
    assert.equal(card.querySelector('.community-home-post-action-status').hidden, true, 'successful acceptance should not display a result notice');
    assert.equal(card.querySelector('.community-home-post-action-status').textContent, '');
});

test('accepted relationships display the removable-friend action and person-dash icon', async () => {
    const target = { ...post('99999999-9999-4999-8999-999999999999', 'Existing relationship'), friendRequestStatus: 'accepted' };
    const harness = createHarness('https://example.test/community?tab=feed', { feedPosts: [target] });
    await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
    const button = harness.postsElement.querySelector('.community-home-post-add-friend');
    const icon = button.querySelector('.community-home-post-add-friend-icon');
    assert.equal(button.disabled, false);
    assert.equal(button.querySelector('.community-home-post-add-friend-label').textContent, 'Remove friend');
    assert.equal(icon.classList.contains('is-remove-friend'), true);
});

test('an outgoing pending request can be withdrawn from the three-dot menu', async () => {
    const target = { ...post('99999999-9999-4999-8999-999999999999', 'Existing relationship'), friendRequestStatus: 'outgoing_pending' };
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: [target], friendRequestResponse: { status: 200, response: { success: true, status: 'removed', outcome: 'removed' } }
    });
    await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
    const card = harness.postsElement.querySelector('.community-home-post');
    const button = card.querySelector('.community-home-post-add-friend');
    assert.equal(button.disabled, false);
    assert.equal(button.querySelector('.community-home-post-add-friend-label').textContent, 'Cancel friend request');
    button.click();
    await waitFor(() => button.querySelector('.community-home-post-add-friend-label').textContent === 'Add friend', 'pending request was not withdrawn');
    const request = harness.requests.find(item => item.path === '/community-api/friend-requests' && item.method === 'POST');
    assert.deepEqual(request.body, { recipientHandle: 'author', action: 'remove' });
});

test('removing a friend resets the menu state without a success notice', async () => {
    const target = { ...post('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Remove target'), friendRequestStatus: 'accepted' };
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: [target], friendRequestResponse: { status: 200, response: { success: true, status: 'removed', outcome: 'removed' } }
    });
    await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
    const card = harness.postsElement.querySelector('.community-home-post');
    const button = card.querySelector('.community-home-post-add-friend');
    button.click();
    await waitFor(() => button.querySelector('.community-home-post-add-friend-label').textContent === 'Add friend', 'removed relationship state was not applied');
    const request = harness.requests.find(item => item.path === '/community-api/friend-requests' && item.method === 'POST');
    assert.deepEqual(request.body, { recipientHandle: 'author', action: 'remove' });
    assert.equal(button.disabled, false);
    assert.equal(button.querySelector('.community-home-post-add-friend-label').textContent, 'Add friend');
    assert.equal(button.querySelector('.community-home-post-add-friend-icon').classList.contains('is-remove-friend'), false);
    assert.equal(card.querySelector('.community-home-post-action-status').hidden, true, 'successful removal should not display a result notice');
    assert.equal(card.querySelector('.community-home-post-action-status').textContent, '');
});

test('friend removal disables duplicate actions while the request is pending', async () => {
    const target = { ...post('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'Pending removal'), friendRequestStatus: 'accepted' };
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: [target], deferFriendRequestResponses: true
    });
    await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
    const card = harness.postsElement.querySelector('.community-home-post');
    const button = card.querySelector('.community-home-post-add-friend');
    button.click();
    await waitFor(() => harness.requests.some(request => request.path === '/community-api/friend-requests'), 'friend removal was not submitted');
    assert.equal(button.disabled, true);
    assert.equal(button.getAttribute('aria-busy'), 'true');
    assert.equal(button.querySelector('.community-home-post-add-friend-label').textContent, 'Remove friend');
    button.click();
    assert.equal(harness.requests.filter(request => request.path === '/community-api/friend-requests' && request.method === 'POST').length, 1);
    harness.pendingFriendRequestResponses[0]({ status: 200, response: { success: true, status: 'removed', outcome: 'removed' } });
    await waitFor(() => button.querySelector('.community-home-post-add-friend-label').textContent === 'Add friend', 'removed state was not applied');
    assert.equal(button.disabled, false);
    assert.equal(button.getAttribute('aria-busy'), 'false');
});

test('failed friend removal remains retryable and displays localized error feedback', async () => {
    const target = { ...post('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'Retry removal'), friendRequestStatus: 'accepted' };
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: [target], friendRequestResponse: { status: 503, response: { success: false, message: 'simulated failure' } }
    });
    await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
    const card = harness.postsElement.querySelector('.community-home-post');
    const button = card.querySelector('.community-home-post-add-friend');
    button.click();
    await waitFor(() => !card.querySelector('.community-home-post-action-status').hidden, 'removal error feedback was not shown');
    assert.equal(card.querySelector('.community-home-post-action-status').textContent, 'Could not remove this friend. Please try again.');
    assert.equal(button.disabled, false);
    assert.equal(button.querySelector('.community-home-post-add-friend-label').textContent, 'Remove friend');
    assert.equal(button.querySelector('.community-home-post-add-friend-icon').classList.contains('is-remove-friend'), true);
});

test('friend-request failures preserve retryability and show session, rate-limit, and generic feedback', async () => {
    for (const [status, expected] of [
        [401, 'Your session has expired. Please sign in again.'],
        [429, 'Too many friend requests. Please try again later.'],
        [503, 'Could not send the friend request. Please try again.']
    ]) {
        const target = post('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Retry target');
        const harness = createHarness('https://example.test/community?tab=feed', {
            feedPosts: [target], friendRequestResponse: { status, response: { success: false, message: 'simulated failure' } }
        });
        await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
        const card = harness.postsElement.querySelector('.community-home-post');
        const button = card.querySelector('.community-home-post-add-friend');
        button.click();
        harness.runTimer(5000);
        await waitFor(() => !card.querySelector('.community-home-post-action-status').hidden, `HTTP ${status} feedback was not shown`);
        assert.equal(card.querySelector('.community-home-post-action-status').textContent, expected);
        assert.equal(button.disabled, false, `HTTP ${status} should leave the action retryable`);
        assert.equal(button.querySelector('.community-home-post-add-friend-label').textContent, 'Add friend');
    }
});

test('another author’s profile posts show add-friend and no owner-only actions', async () => {
    const harness = createHarness('https://example.test/community/profile/@author', {
        profilePages: { author: { '': profilePage([profileOnly]) } }
    });
    await waitFor(() => harness.profileIds().length === 1, 'other author posts did not load');
    const card = profileCard(harness, profileOnly.id);
    assert.ok(card.querySelector('.community-home-post-menu-toggle'));
    const menu = card.querySelector('.community-home-post-menu');
    assert.ok(menu);
    assert.ok(menu.querySelector('.community-home-post-add-friend'));
    assert.equal(menu.querySelector('.community-home-post-visibility-toggle'), null);
    assert.equal(menu.querySelector('.community-home-post-delete'), null);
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

 test('own profile posts reuse the composer avatar immediately, including later pages, and return it to the composer', async () => {
    const avatarUrl = 'https://avatar.test/avatars/viewer.webp?X-Amz-Signature=unchanged';
    const harness = createHarness('https://example.test/community?tab=feed', {
        viewerAvatarUrl: avatarUrl,
        profileResponse: { username: 'viewer', nickname: 'Viewer', avatarUrl },
        profilePages: { viewer: { '': profilePage([ownPost], 'next'), next: profilePage([ownSecond]) } }
    });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load');
    const image = harness.images.find(item => item.src === avatarUrl);
    assert.ok(image, 'composer avatar should be requested');
    image.dispatchEvent({ type: 'load' });
    assert.equal(harness.viewerAvatar.querySelector('img'), image);
    harness.viewerAvatar.click();
    assert.equal(harness.main.querySelector('.community-profile-avatar').querySelector('img'), image);
    await waitFor(() => harness.profileIds().includes(ownPost.id), 'own profile posts did not finish loading');
    assert.equal(harness.main.querySelector('.community-profile-avatar').querySelector('img'), image, 'profile keeps the borrowed composer image after the list response');
    assert.equal(profileCard(harness, ownPost.id).querySelector('.community-home-avatar').querySelector('img')?.src, avatarUrl,
        'a post without an avatar URL should show the loaded profile avatar immediately');
    profileMore(harness).click();
    await waitFor(() => harness.profileIds().includes(ownSecond.id), 'the next page did not load');
    for (const id of [ownPost.id, ownSecond.id]) {
        assert.equal(profileCard(harness, id).querySelector('.community-home-avatar').querySelector('img')?.src, avatarUrl,
            'all pages should display the profile avatar without per-card load events');
    }
    harness.window.history.back();
    await waitFor(() => harness.window.location.pathname === '/community' && harness.viewerAvatar.isConnected, 'feed did not return');
    await settle();
    assert.equal(harness.viewerAvatar.querySelector('img'), image, 'the original image node must return to the composer');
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

// Recreate a document while retaining the tab's real history state and storage.
// The old document generated the snapshots by navigating, not by fabricating
// a particular implementation's storage format.
function reopenCommunityDocument(previous, options = {}) {
    const historyIndex = options.historyIndex ?? previous.historyIndex();
    assert.ok(previous.historyEntries[historyIndex], 'the reconstructed entry must exist in the tab history');
    return createHarness(previous.historyEntries[historyIndex].url, {
        withLogo: true,
        ...options,
        historyEntries: previous.historyEntries.map(entry => ({
            url: entry.url,
            state: entry.state == null ? null : structuredClone(entry.state),
            sameDocument: entry.sameDocument
        })),
        historyIndex,
        sessionStorage: previous.sessionStorage
    });
}

function setScroll(harness, position) {
    harness.window.scrollX = position.windowX ?? 0;
    harness.window.scrollY = position.windowY ?? 0;
    harness.main.scrollTop = position.main ?? 0;
}

function browserScrollSnapshot(harness) {
    return { windowX: harness.window.scrollX, windowY: harness.window.scrollY, main: harness.main.scrollTop };
}

function assertScroll(harness, position, message) {
    assert.deepEqual({
        windowX: harness.window.scrollX,
        windowY: harness.window.scrollY,
        main: harness.main.scrollTop
    }, { windowX: position.windowX ?? 0, windowY: position.windowY ?? 0, main: position.main ?? 0 }, message);
}

const scrollLayouts = [
    ['window', { windowX: 0, windowY: 537, main: 0 }, { windowX: 0, windowY: 183, main: 0 }],
    ['mainContent', { windowX: 0, windowY: 0, main: 729 }, { windowX: 0, windowY: 0, main: 241 }]
];
const scrollTop = { windowX: 0, windowY: 0, main: 0 };

async function openScrolledProfile(position, options = {}) {
    const harness = createHarness('https://example.test/community?tab=feed', { withLogo: true, ...options });
    await waitFor(() => harness.feedIds().length === feed.length, 'feed did not load before entering profile');
    setScroll(harness, position);
    assert.equal(harness.postsElement.querySelectorAll('.community-home-post-avatar-link')[0].click(), false);
    await waitFor(() => harness.profileIds().length === feed.length, 'profile did not load');
    assert.equal(harness.window.location.pathname, '/community/profile/@author');
    return harness;
}

async function returnWith(harness, control, arrived, message) {
    if (control === 'browser') {
        harness.window.history.back();
    } else if (control === 'arrow') {
        assert.equal(harness.back.click(), false, 'detail arrow must handle navigation in-page');
    } else {
        // The Logo intentionally scrolls a scrolled current page first; only
        // the next click at the top performs the actual return navigation.
        if (harness.window.scrollY > 0 || harness.main.scrollTop > 0) {
            const route = harness.window.location.href;
            assert.equal(harness.logoImage.click(), false);
            assert.equal(harness.window.location.href, route, 'first Logo click only scrolls the current view');
        }
        assert.equal(harness.logoImage.click(), false, 'Logo must handle return in-page');
    }
    try {
        await waitFor(arrived, message);
    } catch (error) {
        throw new Error(`${message}; url=${harness.window.location.href}; index=${harness.historyIndex()}; feedConnected=${harness.postsElement.isConnected}; feedCount=${harness.feedIds().length}`, { cause: error });
    }
    await settle(); // Include deferred feed loading and requestAnimationFrame scroll restoration.
    assertNoRefresh(harness);
}

function atFeed(harness) {
    return harness.window.location.pathname === '/community'
        && harness.window.location.searchParams.get('tab') === 'feed'
        && !harness.window.location.searchParams.has('post')
        && harness.postsElement.isConnected && harness.feedIds().length === feed.length;
}

function atProfile(harness) {
    return harness.window.location.pathname === '/community/profile/@author'
        && Boolean(harness.main.querySelector('.community-profile-layout'))
        && harness.profileIds().length === feed.length;
}

test('a cached feed document discards pre-reload scroll once when restored from BFCache', async () => {
    const storage = createSessionStorage();
    const cached = createHarness('https://example.test/community?tab=feed', { sessionStorage: storage });
    await waitFor(() => atFeed(cached), 'cached feed did not load');
    setScroll(cached, { windowY: 540, main: 230 });
    const refreshed = createHarness('https://example.test/community/profile/@author?tag=feed', {
        navigationType: 'reload', sessionStorage: storage
    });
    await waitFor(() => atProfile(refreshed), 'refreshed profile did not load');
    cached.window.dispatchEvent({ type: 'pageshow', persisted: true });
    await settle();
    assertScroll(cached, scrollTop, 'an earlier document must not restore pre-reload scroll');
    setScroll(cached, { windowY: 170, main: 90 });
    cached.window.dispatchEvent({ type: 'pageshow', persisted: true });
    await settle();
    assertScroll(cached, { windowY: 170, main: 90 }, 'the same epoch must not repeatedly reset new scroll');
});

test('storage failure does not prevent a non-feed reload from resetting its local return scroll', async () => {
    const storage = {
        getItem() { throw new Error('storage blocked'); },
        setItem() { throw new Error('storage blocked'); }
    };
    const before = await openScrolledProfile({ windowY: 420 }, { sessionStorage: storage });
    const refreshed = reopenCommunityDocument(before, { navigationType: 'reload', initialScroll: { windowY: 120 } });
    await waitFor(() => atProfile(refreshed), 'profile did not load with blocked storage');
    await returnWith(refreshed, 'browser', () => atFeed(refreshed), 'return did not reach feed with blocked storage');
    assertScroll(refreshed, scrollTop, 'the current document should still discard stale scroll');
});

test('a reloaded old history document discards profile scroll from an earlier epoch', async () => {
    const old = await openScrolledProfile({ windowY: 540 });
    createHarness('https://example.test/community?tab=group', {
        navigationType: 'reload', sessionStorage: old.sessionStorage
    });
    const restored = reopenCommunityDocument(old, { navigationType: 'back_forward', initialScroll: { windowY: 170 } });
    await waitFor(() => atProfile(restored), 'history profile did not load');
    restored.window.dispatchEvent({ type: 'pageshow', persisted: false });
    await settle();
    assertScroll(restored, scrollTop, 'a re-created history document should discard old profile scroll');
    await returnWith(restored, 'browser', () => atFeed(restored), 'history profile did not return to feed');
    assertScroll(restored, scrollTop, 'the prior feed snapshot must also remain invalid');
});

for (const [layout, oldFeedScroll, currentScroll] of scrollLayouts) {
    for (const control of ['browser', 'logo']) {
        test(`profile reload invalidates old ${layout} feed scroll on ${control} return`, async () => {
            const before = await openScrolledProfile(oldFeedScroll);
            before.sessionStorage.setItem('unrelated-preference', 'keep');
            const refreshed = reopenCommunityDocument(before, { navigationType: 'reload', initialScroll: currentScroll });
            await waitFor(() => atProfile(refreshed), 'refreshed profile did not load');
            await returnWith(refreshed, control, () => atFeed(refreshed), 'profile return did not reach feed');
            assertScroll(refreshed, scrollTop, 'a pre-reload feed snapshot must not restore on return');
            assert.equal(refreshed.sessionStorage.getItem('unrelated-preference'), 'keep');
        });
    }

    for (const navigationType of ['navigate', 'back_forward', 'prerender', null]) {
        test(`profile document with ${navigationType ?? 'no'} navigation timing keeps ${layout} feed scroll`, async () => {
            const before = await openScrolledProfile(oldFeedScroll);
            const reopened = reopenCommunityDocument(before, { navigationType, initialScroll: currentScroll });
            await waitFor(() => atProfile(reopened), 'profile document did not load');
            await returnWith(reopened, 'browser', () => atFeed(reopened), 'profile return did not reach feed');
            assertScroll(reopened, oldFeedScroll, 'only a reload may invalidate the earlier feed snapshot');
        });
    }

    for (const navigationType of [null, '']) {
        test(`legacy reload indicator clears old ${layout} scroll when modern timing is unavailable (${navigationType === null ? 'missing' : 'empty'} entry)`, async () => {
            const before = await openScrolledProfile(oldFeedScroll);
            const reopened = reopenCommunityDocument(before, {
                navigationType, legacyNavigationType: 1, initialScroll: currentScroll
            });
            await waitFor(() => atProfile(reopened), 'profile document did not load');
            await returnWith(reopened, 'browser', () => atFeed(reopened), 'profile return did not reach feed');
            assertScroll(reopened, scrollTop, 'the legacy navigation timing API should identify a reload when modern timing is unavailable');
        });
    }

    for (const control of ['arrow', 'browser', 'logo']) {
        test(`feed post reload returns to feed top via ${control} with ${layout} scrolling`, async () => {
            const before = createHarness('https://example.test/community?tab=feed', { withLogo: true });
            await waitFor(() => before.feedIds().length === feed.length, 'feed did not load');
            setScroll(before, oldFeedScroll);
            clickPost(before, feed[1].id);
            await waitFor(() => before.detailIds().includes(feed[1].id), 'feed post did not open');
            const refreshed = reopenCommunityDocument(before, { navigationType: 'reload', initialScroll: currentScroll });
            await waitFor(() => refreshed.detailIds().includes(feed[1].id) && !refreshed.detail.hidden, 'refreshed detail did not load');
            await settle();
            // A user may scroll the reloaded detail before returning. The
            // destination must still be top, not that scroll or the old feed.
            setScroll(refreshed, currentScroll);
            await returnWith(refreshed, control, () => atFeed(refreshed), 'detail return did not reach feed');
            assertScroll(refreshed, scrollTop, 'feed must open at top after a detail reload');
        });
    }

    for (const detailControl of ['arrow', 'browser', 'logo']) {
        for (const profileControl of ['browser', 'logo']) {
            test(`profile post reload: ${detailControl} returns to profile top, then ${profileControl} to feed top (${layout})`, async () => {
                const before = await openScrolledProfile(oldFeedScroll);
                setScroll(before, currentScroll);
                assert.equal(profileCard(before, feed[0].id).querySelector('.community-home-post-open').click(), false);
                await waitFor(() => before.detailIds().includes(feed[0].id) && !before.detail.hidden, 'profile post did not open');
                assert.equal(before.window.history.state.communityDetailFromProfile, true);
                const refreshed = reopenCommunityDocument(before, { navigationType: 'reload', initialScroll: currentScroll });
                await waitFor(() => refreshed.detailIds().includes(feed[0].id) && !refreshed.detail.hidden, 'refreshed profile post did not load');
                await settle();
                setScroll(refreshed, currentScroll);
                await returnWith(refreshed, detailControl, () => atProfile(refreshed), 'post return did not reach its profile');
                assertScroll(refreshed, scrollTop, 'old profile scroll must not survive detail reload');
                await returnWith(refreshed, profileControl, () => atFeed(refreshed), 'profile return did not reach feed');
                assertScroll(refreshed, scrollTop, 'old feed scroll must not survive profile-detail reload');
            });
        }
    }

    for (const tab of ['friend', 'group']) {
        test(`${tab} reload also invalidates the earlier ${layout} profile/feed snapshot`, async () => {
            const before = await openScrolledProfile(oldFeedScroll);
            assert.equal(before.tabLinks[tab].click(), false, 'tab navigation should be handled in-page');
            assert.equal(before.window.location.searchParams.get('tab'), tab);
            const refreshed = reopenCommunityDocument(before, { navigationType: 'reload', initialScroll: currentScroll });
            await returnWith(refreshed, 'browser', () => atProfile(refreshed), 'tab back did not reach the previous profile');
            assertScroll(refreshed, scrollTop, 'profile reached after tab reload should be at top');
            await returnWith(refreshed, 'browser', () => atFeed(refreshed), 'profile back did not reach feed');
            assertScroll(refreshed, scrollTop, 'feed snapshot from before tab reload must be invalid');
        });
    }

    test(`a new ${layout} feed scroll snapshot after reload still restores normally`, async () => {
        const before = await openScrolledProfile(oldFeedScroll);
        const refreshed = reopenCommunityDocument(before, { navigationType: 'reload', initialScroll: currentScroll });
        await waitFor(() => atProfile(refreshed), 'refreshed profile did not load');
        await returnWith(refreshed, 'browser', () => atFeed(refreshed), 'profile did not return to feed');
        assertScroll(refreshed, scrollTop, 'old scroll must first be invalidated');
        setScroll(refreshed, currentScroll);
        clickPost(refreshed, feed[1].id);
        await waitFor(() => refreshed.detailIds().includes(feed[1].id) && !refreshed.detail.hidden, 'new post did not open');
        await returnWith(refreshed, 'arrow', () => atFeed(refreshed), 'new post did not return to feed');
        assertScroll(refreshed, currentScroll, 'newly captured scroll must restore despite the earlier reload');
    });

    test(`a profile scroll captured after its reload is restored after opening a new post (${layout})`, async () => {
        const before = await openScrolledProfile(oldFeedScroll);
        const refreshed = reopenCommunityDocument(before, { navigationType: 'reload' });
        await waitFor(() => atProfile(refreshed), 'refreshed profile did not load');
        setScroll(refreshed, currentScroll);
        profileCard(refreshed, feed[0].id).querySelector('.community-home-post-open').click();
        await waitFor(() => refreshed.detailIds().includes(feed[0].id) && !refreshed.detail.hidden, 'new profile post did not open');
        await returnWith(refreshed, 'browser', () => atProfile(refreshed), 'new profile post did not return');
        assertScroll(refreshed, currentScroll, 'only pre-reload scroll should be discarded');
    });

    test(`a new ${layout} profile return snapshot after reload still restores normally`, async () => {
        const before = await openScrolledProfile(oldFeedScroll);
        const refreshed = reopenCommunityDocument(before, { navigationType: 'reload', initialScroll: currentScroll });
        await waitFor(() => atProfile(refreshed), 'refreshed profile did not load');
        await returnWith(refreshed, 'browser', () => atFeed(refreshed), 'profile did not return to feed');
        assertScroll(refreshed, scrollTop, 'old scroll must first be invalidated');
        setScroll(refreshed, currentScroll);
        assert.equal(refreshed.postsElement.querySelectorAll('.community-home-post-avatar-link')[0].click(), false);
        await waitFor(() => atProfile(refreshed), 'new profile visit did not load');
        await returnWith(refreshed, 'browser', () => atFeed(refreshed), 'new profile visit did not return');
        assertScroll(refreshed, currentScroll, 'newly captured profile return scroll must restore after reload');
    });

    test(`reload on feed home preserves the current ${layout} scroll and session data`, async () => {
        const before = await openScrolledProfile(oldFeedScroll);
        const afterProfileReload = reopenCommunityDocument(before, { navigationType: 'reload' });
        await waitFor(() => atProfile(afterProfileReload), 'refreshed profile did not load');
        await returnWith(afterProfileReload, 'browser', () => atFeed(afterProfileReload), 'profile did not return to feed');
        setScroll(afterProfileReload, oldFeedScroll);
        afterProfileReload.postsElement.querySelectorAll('.community-home-post-avatar-link')[0].click();
        await waitFor(() => atProfile(afterProfileReload), 'second profile did not load');
        await returnWith(afterProfileReload, 'browser', () => atFeed(afterProfileReload), 'second profile did not return to feed');
        assertScroll(afterProfileReload, oldFeedScroll, 'a fresh post-reload snapshot should already restore');
        afterProfileReload.sessionStorage.setItem('unrelated-preference', 'keep');
        const storageBefore = Array.from({ length: afterProfileReload.sessionStorage.length }, (_, index) => {
            const key = afterProfileReload.sessionStorage.key(index);
            return [key, afterProfileReload.sessionStorage.getItem(key)];
        });
        const refreshedFeed = reopenCommunityDocument(afterProfileReload, { navigationType: 'reload', initialScroll: oldFeedScroll });
        await waitFor(() => atFeed(refreshedFeed), 'refreshed feed did not load');
        await settle();
        assertScroll(refreshedFeed, oldFeedScroll, 'feed home reload must not force a scroll reset');
        const storageAfter = Array.from({ length: refreshedFeed.sessionStorage.length }, (_, index) => {
            const key = refreshedFeed.sessionStorage.key(index);
            return [key, refreshedFeed.sessionStorage.getItem(key)];
        });
        assert.deepEqual(storageAfter, storageBefore, 'feed home reload must not invalidate existing session snapshots');
    });
}
// A non-BFCache traversal creates a new document at an existing entry. Copy
// the history from the *current* document: the intervening reload/navigation
// may have updated the destination entry's state since it was first visited.
async function reconstructHistoryEntry(previous, historyIndex, browserRestoredScroll, arrived, message) {
    const restored = reopenCommunityDocument(previous, {
        historyIndex,
        navigationType: 'back_forward',
        initialScroll: browserRestoredScroll
    });
    await waitFor(() => arrived(restored), message);
    restored.window.dispatchEvent({ type: 'pageshow', persisted: false });
    await settle();
    return restored;
}

function atDetail(harness, id) {
    return harness.window.location.pathname === '/community'
        && harness.window.location.searchParams.get('post') === id
        && !harness.detail.hidden && harness.detailIds().includes(id);
}

function makeGroupScrollable(harness, layout) {
    // The miniature DOM has no layout engine. Add enough content to represent
    // a scrollable group view, then set its corresponding scroll offset as a
    // browser/user would; the test must not accidentally use an empty tab.
    const content = harness.document.createElement('div');
    content.style.height = '2400px';
    harness.groupPage.append(content);
    if (layout === 'mainContent') {
        harness.main.style.height = '400px';
        harness.main.style.overflowY = 'auto';
    }
    assert.equal(harness.groupPage.hidden, false, 'the group tab should be visible before scrolling');
    assert.equal(harness.groupPage.isConnected, true);
}

for (const [layout, oldFeedScroll, newScroll] of scrollLayouts) {
    test(`regression: non-BFCache feed entry without profile return scroll discards an old ${layout} epoch`, async () => {
        const before = createHarness('https://example.test/community?tab=feed', { withLogo: true });
        await waitFor(() => atFeed(before), 'initial feed did not load');
        const feedIndex = before.historyIndex();
        setScroll(before, oldFeedScroll);
        const browserSavedFeedScroll = browserScrollSnapshot(before);
        clickPost(before, feed[0].id);
        await waitFor(() => atDetail(before, feed[0].id), 'feed detail did not open');
        // This path never visits a profile: the original feed entry genuinely
        // has no profile return snapshot, rather than one removed by the test.
        assert.equal(before.historyEntries[feedIndex].state?.communityProfileReturnScroll ?? null, null);

        const refreshed = reopenCommunityDocument(before, { navigationType: 'reload' });
        await waitFor(() => atDetail(refreshed, feed[0].id), 'detail reload did not finish');
        await settle();
        const returned = await reconstructHistoryEntry(refreshed, feedIndex, browserSavedFeedScroll, atFeed, 'feed history entry did not reload');
        assertScroll(returned, scrollTop, 'an older feed entry must reset even without profile return scroll');
        assertNoRefresh(returned);
    });

    test(`regression: detail scroll made after reload survives profile return, but feed stays at top (${layout})`, async () => {
        const before = createHarness('https://example.test/community?tab=feed', { withLogo: true });
        await waitFor(() => atFeed(before), 'initial feed did not load');
        setScroll(before, oldFeedScroll);
        clickPost(before, feed[0].id);
        await waitFor(() => atDetail(before, feed[0].id), 'feed detail did not open');
        const refreshed = reopenCommunityDocument(before, { navigationType: 'reload' });
        await waitFor(() => atDetail(refreshed, feed[0].id), 'detail reload did not finish');
        await settle();
        setScroll(refreshed, newScroll);
        assert.equal(refreshed.detail.querySelector('.community-home-post-avatar-link').click(), false);
        await waitFor(() => atProfile(refreshed), 'detail author profile did not load');
        await returnWith(refreshed, 'browser', () => atDetail(refreshed, feed[0].id), 'profile did not return to detail');
        assertScroll(refreshed, newScroll, 'return to detail should restore the scroll made after its reload');
        await returnWith(refreshed, 'arrow', () => atFeed(refreshed), 'detail did not return to feed');
        assertScroll(refreshed, scrollTop, 'the pre-reload feed scroll must remain invalid');
    });

    test(`regression: non-BFCache profile entry keeps new ${layout} scroll after profile reload and detail visit`, async () => {
        const before = await openScrolledProfile(oldFeedScroll);
        const refreshed = reopenCommunityDocument(before, { navigationType: 'reload' });
        await waitFor(() => atProfile(refreshed), 'profile reload did not finish');
        await settle();
        const profileIndex = refreshed.historyIndex();
        setScroll(refreshed, newScroll);
        const browserSavedProfileScroll = browserScrollSnapshot(refreshed);
        assert.equal(profileCard(refreshed, feed[0].id).querySelector('.community-home-post-open').click(), false);
        await waitFor(() => atDetail(refreshed, feed[0].id), 'profile post did not open');
        // Simulate the browser restoring the profile's most recent position on
        // a non-BFCache history load, using the entry state left by this visit.
        const returned = await reconstructHistoryEntry(refreshed, profileIndex, browserSavedProfileScroll, atProfile, 'profile history entry did not reload');
        assertScroll(returned, newScroll, 'the current-epoch profile scroll must not be mistaken for an old feed snapshot');
        await returnWith(returned, 'browser', () => atFeed(returned), 'profile did not return to feed');
        assertScroll(returned, scrollTop, 'the old feed scroll must still be invalid after profile reconstruction');
    });

    test(`regression: group ${layout} scroll after profile reload is never saved as feed scroll`, async () => {
        const before = await openScrolledProfile(oldFeedScroll);
        const refreshed = reopenCommunityDocument(before, { navigationType: 'reload' });
        await waitFor(() => atProfile(refreshed), 'profile reload did not finish');
        await settle();
        assert.equal(refreshed.tabLinks.group.click(), false, 'group navigation should be handled in-page');
        assert.equal(refreshed.window.location.pathname, '/community');
        assert.equal(refreshed.window.location.searchParams.get('tab'), 'group');
        makeGroupScrollable(refreshed, layout);
        setScroll(refreshed, newScroll);
        assertScroll(refreshed, newScroll, 'the group page is scrolled before returning');
        await returnWith(refreshed, 'browser', () => atProfile(refreshed), 'group did not return to profile');
        await returnWith(refreshed, 'browser', () => atFeed(refreshed), 'profile did not return to feed');
        assertScroll(refreshed, scrollTop, 'neither the group scroll nor the stale feed scroll belongs to the feed');
    });

    test(`regression: without reload, detail-to-profile return preserves ${layout} detail and feed scroll`, async () => {
        const harness = createHarness('https://example.test/community?tab=feed', { withLogo: true });
        await waitFor(() => atFeed(harness), 'initial feed did not load');
        setScroll(harness, oldFeedScroll);
        clickPost(harness, feed[0].id);
        await waitFor(() => atDetail(harness, feed[0].id), 'feed detail did not open');
        await settle();
        setScroll(harness, newScroll);
        assert.equal(harness.detail.querySelector('.community-home-post-avatar-link').click(), false);
        await waitFor(() => atProfile(harness), 'detail author profile did not load');
        await returnWith(harness, 'browser', () => atDetail(harness, feed[0].id), 'profile did not return to detail');
        assertScroll(harness, newScroll, 'normal profile return should restore detail scroll');
        await returnWith(harness, 'arrow', () => atFeed(harness), 'detail did not return to feed');
        assertScroll(harness, oldFeedScroll, 'normal detail return should restore feed scroll');
    });

    test(`regression: without reload, profile-to-detail return preserves ${layout} profile and feed scroll`, async () => {
        const harness = await openScrolledProfile(oldFeedScroll);
        await settle();
        setScroll(harness, newScroll);
        assert.equal(profileCard(harness, feed[0].id).querySelector('.community-home-post-open').click(), false);
        await waitFor(() => atDetail(harness, feed[0].id), 'profile post did not open');
        await returnWith(harness, 'browser', () => atProfile(harness), 'detail did not return to profile');
        assertScroll(harness, newScroll, 'normal detail return should restore profile scroll');
        await returnWith(harness, 'browser', () => atFeed(harness), 'profile did not return to feed');
        assertScroll(harness, oldFeedScroll, 'normal profile return should restore feed scroll');
    });
}

for (const [layout, feedScroll, profileScroll] of scrollLayouts) {
    for (const reloadAfterHide of [false, true]) {
        test(`WebKit-style pagehide preserves the source entry without overwriting the target (${layout}, ${reloadAfterHide ? 'stale' : 'current'} epoch)`, async () => {
            const source = await openScrolledProfile(feedScroll);
            const profileIndex = source.historyIndex();
            const feedEntry = source.historyEntries[profileIndex - 1];
            const profileEntry = source.historyEntries[profileIndex];
            const expectedFeedState = structuredClone(feedEntry.state);
            const expectedProfileState = structuredClone(profileEntry.state);
            setScroll(source, profileScroll);

            // WebKit can expose the destination's history.state during the
            // outgoing document's pagehide, before its location changes.
            const descriptor = Object.getOwnPropertyDescriptor(source.window.history, 'state');
            Object.defineProperty(source.window.history, 'state', { configurable: true, get: () => feedEntry.state });
            source.window.dispatchEvent({ type: 'pagehide', persisted: false });
            Object.defineProperty(source.window.history, 'state', descriptor);
            assert.deepEqual(structuredClone(feedEntry.state), expectedFeedState, 'pagehide must not overwrite the destination entry');
            assert.deepEqual(structuredClone(profileEntry.state), expectedProfileState, 'source state is stored separately when the browser exposes a different entry');

            if (reloadAfterHide) {
                createHarness('https://example.test/community?tab=group', {
                    navigationType: 'reload', sessionStorage: source.sessionStorage
                });
            }
            const returned = reopenCommunityDocument(source, { navigationType: 'back_forward' });
            await waitFor(() => atProfile(returned), 'profile did not reconstruct');
            returned.window.dispatchEvent({ type: 'pageshow', persisted: false });
            await settle();
            assertScroll(returned, reloadAfterHide ? scrollTop : profileScroll,
                'fallback position must be restored only in its original scroll epoch');
            await returnWith(returned, 'browser', () => atFeed(returned), 'profile did not return to feed');
            assertScroll(returned, reloadAfterHide ? scrollTop : feedScroll,
                'target feed position must remain independently valid');
        });
    }
}

const ownSnapshot = overrides => ({
    success: true, isOwnProfile: true, username: 'viewer', handle: 'viewer', nickname: 'New Name',
    gender: 'female', birthDate: '1995-06-17', description: 'New bio',
    avatarUrl: 'https://example.test/new-avatar.webp', ...overrides
});
const ownFeedPost = { ...feed[0], username: 'viewer', handle: 'viewer', author: 'Old Name', avatarUrl: 'https://example.test/old-avatar.webp' };
const otherFeedPost = { ...feed[1], username: 'other', handle: 'other', author: 'Other Name', avatarUrl: 'https://example.test/other-avatar.webp' };

function dispatchOwnSnapshot(harness, overrides = {}) {
    harness.window.dispatchEvent({ type: 'community:profile-snapshot-change', detail: ownSnapshot(overrides) });
}

function loadImages(harness, url) {
    for (const image of harness.images.filter(item => item.src === url)) image.dispatchEvent({ type: 'load' });
}

test('own snapshot updates feed and detached profile seeds without replacing cards or touching another user', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: [ownFeedPost, otherFeedPost], viewerAvatarUrl: ownFeedPost.avatarUrl,
        profileResponse: { username: 'viewer', handle: 'viewer', isOwnProfile: true, nickname: 'Old Name', avatarUrl: ownFeedPost.avatarUrl }
    });
    await waitFor(() => harness.feedIds().length === 2, 'feed did not load');
    loadImages(harness, ownFeedPost.avatarUrl);
    loadImages(harness, otherFeedPost.avatarUrl);
    const own = harness.postsElement.querySelectorAll('.community-home-post')[0];
    const other = harness.postsElement.querySelectorAll('.community-home-post')[1];
    const menu = own.querySelector('.community-home-post-menu-toggle');
    menu.click();
    const focus = harness.document.activeElement;
    const url = harness.window.location.href;
    harness.main.scrollTop = 257;
    dispatchOwnSnapshot(harness);
    loadImages(harness, ownSnapshot().avatarUrl);
    assert.equal(harness.postsElement.querySelectorAll('.community-home-post')[0], own);
    assert.equal(own.querySelector('.community-home-post-author').textContent, 'New Name');
    assert.equal(own.querySelector('.community-home-avatar').querySelector('img').src, ownSnapshot().avatarUrl);
    assert.equal(harness.viewerAvatar.querySelector('img').src, ownSnapshot().avatarUrl);
    assert.equal(other.querySelector('.community-home-post-author').textContent, 'Other Name');
    assert.equal(other.querySelector('.community-home-avatar').querySelector('img').src, otherFeedPost.avatarUrl);
    assert.equal(menu.getAttribute('aria-expanded'), 'true');
    assert.equal(harness.document.activeElement, focus);
    assert.equal(harness.main.scrollTop, 257);
    assert.equal(harness.window.location.href, url);
    // A forged/mismatched own event must not contaminate existing records.
    dispatchOwnSnapshot(harness, { username: 'other', handle: 'viewer', nickname: 'Wrong' });
    assert.equal(own.querySelector('.community-home-post-author').textContent, 'New Name');
    dispatchOwnSnapshot(harness, { nickname: '', avatarUrl: null, gender: null, birthDate: null });
    assert.equal(own.querySelector('.community-home-post-author').textContent, 'viewer');
    assert.equal(own.querySelector('.community-home-avatar').querySelector('img'), null);
    assert.equal(harness.viewerAvatar.querySelector('img'), null);
    // Late image loads cannot revive cleared images.
    loadImages(harness, ownSnapshot().avatarUrl);
    assert.equal(own.querySelector('.community-home-avatar').querySelector('img'), null);
    own.querySelector('.community-home-post-avatar-link').click();
    assert.equal(harness.main.querySelector('.community-profile-name').textContent, 'viewer');
    assert.equal(harness.main.querySelector('.community-profile-avatar').querySelector('img'), null);
});

test('old in-flight feed and comment responses are overlaid while detail input and other identities stay intact', async () => {
    const oldComment = { id: 'c1', username: 'viewer', handle: 'viewer', author: 'Old Name', avatarUrl: ownFeedPost.avatarUrl,
        content: 'Mine', createdAt: '2026-12-01T12:00:00Z' };
    const otherComment = { ...oldComment, id: 'c2', username: 'other', handle: 'viewer', author: 'Other', content: 'Theirs' };
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: [ownFeedPost, otherFeedPost], deferFeedResponses: true, deferCommentsResponses: true
    });
    await waitFor(() => harness.pendingFeedResponses.length === 1, 'feed request not pending');
    dispatchOwnSnapshot(harness);
    harness.pendingFeedResponses[0]({ success: true, posts: [ownFeedPost, otherFeedPost], nextCursor: null });
    await waitFor(() => harness.feedIds().length === 2, 'feed response did not finish');
    assert.equal(harness.postsElement.querySelector('.community-home-post-author').textContent, 'New Name');
    clickPost(harness, ownFeedPost.id);
    await waitFor(() => harness.pendingCommentsResponses.length === 1, 'comment request not pending');
    const input = harness.commentsSection.querySelector('.community-home-comment-input');
    input.value = 'unsent draft';
    input.dispatchEvent({ type: 'input' });
    input.focus();
    dispatchOwnSnapshot(harness, { nickname: 'Newest', avatarUrl: null });
    harness.pendingCommentsResponses[0]({ success: true, comments: [oldComment, otherComment], hasMore: true, commentCount: 2 });
    await waitFor(() => harness.commentsSection.querySelectorAll('.community-home-comment').length === 2, 'comments not loaded');
    assert.equal(harness.commentsSection.querySelector('.community-home-comment-input'), input, 'loading comments must not detach the in-progress input');
    assert.equal(harness.document.activeElement, input);
    assert.equal(input.value, 'unsent draft');
    const comments = harness.commentsSection.querySelectorAll('.community-home-comment');
    assert.equal(comments[0].querySelector('.community-home-comment-author').textContent, 'Newest');
    assert.equal(comments[0].querySelector('.community-home-comment-avatar').querySelector('img'), null);
    assert.equal(comments[1].querySelector('.community-home-comment-author').textContent, 'Other');
    const detailCard = harness.detail.querySelector('.community-home-post');
    const url = harness.window.location.href;
    harness.main.scrollTop = 181;
    dispatchOwnSnapshot(harness, { nickname: 'Final', avatarUrl: null });
    assert.equal(harness.detail.querySelector('.community-home-post'), detailCard);
    assert.equal(harness.commentsSection.querySelector('.community-home-comment-input'), input);
    assert.equal(input.value, 'unsent draft');
    assert.equal(harness.document.activeElement, input);
    assert.equal(harness.main.scrollTop, 181);
    assert.equal(harness.window.location.href, url);
    assert.equal(comments[0].querySelector('.community-home-comment-author').textContent, 'Final');
    assert.equal(comments[1].querySelector('.community-home-comment-author').textContent, 'Other');
});

test('own profile snapshot beats an older profile response, updates personal fields and survives suspended profile', async () => {
    const harness = createHarness('https://example.test/community/profile/@viewer?tag=description', {
        deferProfileResponses: true, feedPosts: [ownFeedPost],
        profilePages: { viewer: { '': { success: true, posts: [ownFeedPost], nextCursor: null } } }
    });
    await waitFor(() => harness.pendingProfileResponses.length === 1 && harness.profileIds().length === 1, 'profile did not start');
    const layout = harness.main.querySelector('.community-profile-layout');
    const card = harness.profileList().querySelector('.community-home-post');
    const descriptionTab = layout.querySelector('[data-profile-tag="description"]');
    harness.main.scrollTop = 119;
    const url = harness.window.location.href;
    dispatchOwnSnapshot(harness, { avatarUrl: null });
    harness.pendingProfileResponses[0]({ success: true, username: 'viewer', handle: 'viewer', isOwnProfile: true,
        nickname: 'Old', avatarUrl: ownFeedPost.avatarUrl, gender: 'male', birthDate: '2000-01-01' });
    await settle();
    assert.equal(layout.querySelector('.community-profile-name').textContent, 'New Name');
    assert.equal(layout.querySelector('[data-profile-info="gender"]').textContent, 'Female');
    assert.equal(layout.querySelector('[data-profile-info="birthDate"]').dataset.profileValue, '1995-06-17');
    assert.equal(layout.querySelector('.community-profile-avatar').querySelector('img'), null);
    assert.equal(card.querySelector('.community-home-post-author').textContent, 'New Name');
    assert.equal(harness.main.querySelector('.community-profile-layout'), layout);
    assert.equal(descriptionTab.getAttribute('aria-selected'), 'true');
    assert.equal(harness.main.scrollTop, 119);
    assert.equal(harness.window.location.href, url);
    card.querySelector('.community-home-post-open').click();
    await waitFor(() => harness.detailIds().includes(ownFeedPost.id), 'profile detail did not open');
    dispatchOwnSnapshot(harness, { nickname: 'Suspended', gender: null, birthDate: null, avatarUrl: null });
    harness.window.history.back();
    await waitFor(() => harness.main.querySelector('.community-profile-layout') === layout, 'suspended profile did not restore');
    assert.equal(layout.querySelector('.community-profile-name').textContent, 'Suspended');
    assert.equal(layout.querySelector('[data-profile-info="gender"]').textContent, 'Not provided');
    assert.equal(layout.querySelector('[data-profile-info="birthDate"]').textContent, 'Not provided');
});

test('a profile null clears borrowed images and blocks stale post fallback; signing failure retains the image', async () => {
    const old = 'https://example.test/old-avatar.webp';
    for (const avatarPresent of [false, true]) {
        const harness = createHarness('https://example.test/community?tab=feed', {
            feedPosts: [ownFeedPost], deferProfileResponses: true,
            profilePages: { viewer: { '': { success: true, posts: [ownFeedPost], nextCursor: null } } }
        });
        await waitFor(() => harness.feedIds().length === 1, 'feed not loaded');
        loadImages(harness, old);
        const source = harness.postsElement.querySelector('.community-home-avatar');
        source.parentElement.click();
        await waitFor(() => harness.pendingProfileResponses.length === 1 && harness.profileIds().length === 1, 'profile not loaded');
        const avatar = harness.main.querySelector('.community-profile-avatar');
        assert.ok(avatar.querySelector('img'));
        harness.pendingProfileResponses[0]({ success: true, username: 'viewer', handle: 'viewer', nickname: 'Old Name', avatarUrl: null, avatarPresent });
        await settle();
        assert.equal(Boolean(avatar.querySelector('img')), avatarPresent);
        assert.equal(Boolean(harness.profileList().querySelector('.community-home-avatar').querySelector('img')), avatarPresent);
        harness.window.history.back();
        await waitFor(() => source.isConnected, 'feed not restored');
        assert.equal(Boolean(source.querySelector('img')), avatarPresent, 'borrowed avatar must not be resurrected after an authoritative clear');
    }
});

test('display-format and language updates preserve detail DOM and input while changing every date', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', {
        feedPosts: [ownFeedPost], commentsResponse: { success: true, comments: [
            { id: 'c1', username: 'viewer', handle: 'viewer', author: 'Old Name', content: 'Comment', createdAt: '2026-12-01T12:00:00Z' }
        ], commentCount: 1 }
    });
    await waitFor(() => harness.feedIds().length === 1, 'feed did not load');
    clickPost(harness, ownFeedPost.id);
    await waitFor(() => harness.commentsSection.querySelector('.community-home-comment'), 'comment did not load');
    const card = harness.detail.querySelector('.community-home-post');
    const input = harness.commentsSection.querySelector('.community-home-comment-input');
    const times = harness.main.querySelectorAll('time').filter(time => time.dateTime);
    input.value = 'keep this'; input.dispatchEvent({ type: 'input' }); input.focus();
    const url = harness.window.location.href;
    harness.main.scrollTop = 200;
    harness.window.communityDisplayFormatSnapshot = { marker: 'format-2' };
    harness.window.CommunityDisplayFormat = { formatDateTime(date, _locale, snapshot) { return `${snapshot.marker}:${date.toISOString()}`; } };
    harness.window.dispatchEvent({ type: 'community:display-format-change' });
    assert.ok(times.length >= 3);
    assert.ok(times.every(time => time.textContent.startsWith('format-2:')));
    harness.window.dispatchEvent({ type: 'site:languagechange' });
    assert.equal(harness.detail.querySelector('.community-home-post'), card);
    assert.equal(harness.commentsSection.querySelector('.community-home-comment-input'), input);
    assert.equal(input.value, 'keep this');
    assert.equal(harness.document.activeElement, input);
    assert.equal(harness.main.scrollTop, 200);
    assert.equal(harness.window.location.href, url);
});

test('returning to another user profile refreshes only its Community profile without applying the viewer snapshot', async () => {
    const harness = createHarness('https://example.test/community/profile/@other?tag=description', {
        deferProfileResponses: true, feedPosts: [otherFeedPost],
        profilePages: { other: { '': { success: true, posts: [otherFeedPost], nextCursor: null } } }
    });
    await waitFor(() => harness.pendingProfileResponses.length === 1 && harness.profileIds().length === 1, 'other profile did not start');
    harness.pendingProfileResponses[0]({ success: true, username: 'other', handle: 'other', nickname: 'Other Old',
        avatarUrl: null, gender: 'male', birthDate: '2001-01-01' });
    await waitFor(() => harness.main.querySelector('.community-profile-name').textContent === 'Other Old', 'other profile did not load');
    const layout = harness.main.querySelector('.community-profile-layout');
    const url = harness.window.location.href;
    harness.main.scrollTop = 83;
    dispatchOwnSnapshot(harness, { nickname: 'My Name', gender: 'female' });
    assert.equal(layout.querySelector('.community-profile-name').textContent, 'Other Old');
    assert.equal(layout.querySelector('[data-profile-info="gender"]').textContent, 'Male');
    harness.document.visibilityState = 'hidden';
    harness.document.dispatchEvent({ type: 'visibilitychange' });
    harness.document.visibilityState = 'visible';
    harness.document.dispatchEvent({ type: 'visibilitychange' });
    await waitFor(() => harness.pendingProfileResponses.length === 2, 'other profile was not rechecked on return');
    harness.pendingProfileResponses[1]({ success: true, username: 'other', handle: 'other', nickname: 'Other New',
        avatarUrl: null, gender: 'prefer-not-to-say', birthDate: null });
    await waitFor(() => layout.querySelector('.community-profile-name').textContent === 'Other New', 'other profile did not refresh');
    assert.equal(layout.querySelector('[data-profile-info="gender"]').textContent, 'Prefer not to say');
    assert.equal(layout.querySelector('[data-profile-info="birthDate"]').textContent, 'Not provided');
    assert.equal(harness.main.querySelector('.community-profile-layout'), layout);
    assert.equal(harness.window.location.href, url);
    assert.equal(harness.main.scrollTop, 83);
    assert.ok(harness.requests.every(request => request.path.startsWith('/community-api/')), 'must not request Account Centre');
});


test('Android missing-subscription inspection is read-only, once per page, and reports only fixed categories', async () => {
    for (const [userAgent, permission, saved, now, expected] of [
        ['Linux; Android 15 Chrome/131.0.0.0 Mobile Safari/537.36', 'granted', false, Date.parse('2026-12-22T12:00:00Z'), true],
        ['Linux; Android 15 Chrome/131.0.0.0 Mobile Safari/537.36', 'granted', true, Date.parse('2026-12-22T12:00:00Z'), false],
        ['Linux; Android 15 Chrome/131.0.0.0 Mobile Safari/537.36', 'denied', false, Date.parse('2026-12-22T12:00:00Z'), false],
        ['Linux; Android 15 Chrome/131.0.0.0 Mobile Safari/537.36', 'granted', false, Date.parse('2026-12-22T13:00:00Z'), false],
        ['Windows NT 10.0 Chrome/131.0.0.0', 'granted', false, Date.parse('2026-12-22T12:00:00Z'), false],
        ['Linux; Android 15 Chrome/131.0.0.0 SamsungBrowser/28.0', 'granted', false, Date.parse('2026-12-22T12:00:00Z'), false]
    ]) {
        let inspected = 0;
        const harness = createHarness('https://example.test/community?tab=notification', {
            now, userAgent, notificationPermission: permission, notifications: [],
            communityWebPush: {
                async syncExistingSubscription() { return saved; },
                inspectSetup({ onResult }) {
                    inspected++;
                    onResult({ stage: 'android_worker_inspect', outcome: 'succeeded', detail: 'WorkerActiveSameScope', endpoint: 'private-token' });
                    onResult({ stage: 'android_key_inspect', outcome: 'succeeded', detail: 'KeyValid', publicKey: 'private-token' });
                    onResult({ stage: 'android_key_inspect', outcome: 'succeeded', detail: 'private-token' });
                    onResult({ stage: 'android_key_inspect', outcome: 'succeeded', detail: 'WorkerActiveSameScope' });
                    onResult({ stage: 'android_worker_inspect', outcome: 'failed', detail: 'WorkerActiveSameScope' });
                    return Promise.reject(new Error('private-token'));
                }
            }
        });
        await new Promise(resolve => setImmediate(resolve));
        await new Promise(resolve => setImmediate(resolve));
        const reports = harness.requests.filter(request => request.path.endsWith('/diagnostics')).map(request => request.body);
        assert.equal(inspected, expected ? 1 : 0, userAgent);
        assert.deepEqual(reports, expected ? [
            { stage: 'android_worker_inspect', outcome: 'succeeded', detail: 'WorkerActiveSameScope' },
            { stage: 'android_key_inspect', outcome: 'succeeded', detail: 'KeyValid' }
        ] : []);
        assert.doesNotMatch(JSON.stringify(reports), /private-token|endpoint|publicKey/);
        if (expected) {
            harness.notificationButton.click();
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(inspected, 1);
            assert.equal(harness.notificationPermissionPrompt.hidden, false);
        }
    }
});


test('real Android client produces the anonymous read-only snapshot without a new subscription', async () => {
    const harness = createHarness('https://example.test/community?tab=feed', {
        now: Date.parse('2026-12-22T12:00:00Z'),
        userAgent: 'Linux; Android 15 Chrome/131.0.0.0 Mobile Safari/537.36'
    });
    const crypto = require('node:crypto');
    const jwk = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ format: 'jwk' });
    const key = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url');
    const calls = [];
    const root = {
        scope: 'https://example.test/',
        active: { scriptURL: 'https://example.test/service-worker.js?v=1', state: 'activated' },
        pushManager: {
            async getSubscription() { calls.push('getSubscription'); return null; },
            async subscribe() { calls.push('subscribe'); throw new Error('must not subscribe'); }
        }
    };
    harness.window.PushManager = function PushManager() {};
    harness.window.crypto = crypto.webcrypto;
    harness.window.atob = value => Buffer.from(value, 'base64').toString('binary');
    harness.window.navigator.serviceWorker = {
        async getRegistration() { calls.push('getRegistration'); return root; },
        async register() { calls.push('register'); return root; }
    };
    harness.window.fetch = async (url, options) => {
        calls.push(options.method);
        assert.equal(url, '/community-api/push-subscriptions/public-key');
        return { ok: true, async json() { return { publicKey: key }; } };
    };
    const pushScriptPath = path.join(__dirname, '..', 'community-web-push.js');
    vm.runInNewContext(fs.readFileSync(pushScriptPath, 'utf8'), { window: harness.window, URL, Uint8Array }, { filename: pushScriptPath });
    harness.window.Notification.permission = 'granted';
    harness.notificationButton.click();
    await waitFor(() => harness.requests.some(request => request.body?.detail === 'KeyValid'), 'actual key snapshot was not reported');
    const reports = harness.requests.filter(request => request.path.endsWith('/diagnostics')).map(request => request.body);
    assert.ok(reports.some(report => report.detail === 'WorkerActiveSameScope'));
    assert.ok(reports.some(report => report.detail === 'KeyValid'));
    assert.equal(calls.includes('subscribe'), false);
    assert.equal(calls.filter(call => call === 'register').length, 1, 'only the pre-existing sync updates a worker');
    assert.doesNotMatch(JSON.stringify(reports), new RegExp(key));
    assert.equal(harness.notificationPermissionPrompt.hidden, false);
});
