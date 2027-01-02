'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'community-home-feed-footer.js'), 'utf8');
const start = source.indexOf('    function isCommunityFriendScrollOverscrolling() {');
const end = source.indexOf('    function updateCommunityFriendAlphabetHeight() {', start);
assert.ok(start >= 0 && end > start);
const tracking = source.slice(start, end);

function fixture() {
    const frames = [];
    const mainContent = { scrollTop: 90, scrollHeight: 400, clientHeight: 300 };
    const communityFriendListPanel = { scrollTop: 0, scrollHeight: 400, clientHeight: 300 };
    const documentScroller = { scrollTop: 0, scrollHeight: 800, clientHeight: 800 };
    const groups = [
        { id: 'a', top: 0, getBoundingClientRect() { return { top: this.top }; } },
        { id: 'b', top: 120, getBoundingClientRect() { return { top: this.top }; } }
    ];
    const scrollCalls = [];
    const buttonRects = [{ top: 110, bottom: 130 }, { top: 132, bottom: 152 }];
    let rail;
    const buttons = groups.map((group, index) => {
        const classes = new Set();
        const attrs = new Map([['aria-controls', group.id]]);
        return {
            disabled: false, offsetHeight: 20,
            classList: { contains: name => classes.has(name), toggle(name, force) { force ? classes.add(name) : classes.delete(name); } },
            closest: () => rail,
            setAttribute: (name, value) => attrs.set(name, value),
            removeAttribute: name => attrs.delete(name),
            getAttribute: name => attrs.get(name) || null,
            getBoundingClientRect: () => buttonRects[index]
        };
    });
    rail = {
        scrollTop: 40, scrollHeight: 1000, clientHeight: 300, clientTop: 1,
        getBoundingClientRect: () => ({ top: 100, bottom: 400 }),
        scrollTo: options => scrollCalls.push(options),
        querySelectorAll: () => buttons,
        querySelector(selector) {
            if (selector === '.community-friend-alphabet-indicator') return { style: { setProperty() {} } };
            return buttons.find(button => selector === `[aria-controls="${button.getAttribute('aria-controls')}"]`) || null;
        }
    };
    const communityFriendList = {
        querySelector: () => rail,
        querySelectorAll: () => groups
    };
    const document = { scrollingElement: documentScroller, querySelector: () => ({ getBoundingClientRect: () => ({ bottom: 60 }) }) };
    const window = { requestAnimationFrame(callback) { frames.push(callback); return 1; } };
    const context = { mainContent, communityFriendListPanel, communityFriendList, document, window };
    vm.runInNewContext(`let communityFriendActiveLetterFrame=0,communityFriendPendingActiveGroupId='',communityFriendPendingActiveDeadline=0,communityFriendAlphabetOverscrolling=false;${tracking}\nthis.update = updateCommunityFriendActiveLetter;this.isOverscrolling = isCommunityFriendScrollOverscrolling;this.selectManually = setCommunityFriendActiveLetter;`, context);
    return {
        mainContent, communityFriendListPanel, documentScroller, groups, buttons, buttonRects, scrollCalls, isOverscrolling: () => context.isOverscrolling(),
        selectManually(index) { context.selectManually(buttons[index]); },
        update() { context.update(); const callback = frames.shift(); assert.ok(callback); callback(); },
        current: () => buttons.findIndex(button => button.getAttribute('aria-current') === 'location')
    };
}

test('elastic overscroll pauses friend alphabet tracking and ordinary scrolling resumes it', () => {
    const f = fixture();
    f.update();
    assert.equal(f.current(), 0);
    f.mainContent.scrollTop = 140; // max is 100
    f.groups[1].top = 60; // bounce crosses the activation line
    f.update();
    assert.equal(f.current(), 0, 'a transient bounce must not switch to B');
    assert.deepEqual(JSON.parse(JSON.stringify(f.scrollCalls)), [{ top: 40, behavior: 'instant' }], 'an in-progress rail animation should be stopped once');
    f.mainContent.scrollTop = 125;
    f.update();
    assert.equal(f.scrollCalls.length, 1, 'do not repeatedly restart internal scrolling during the bounce');
    f.groups[1].top = 120;
    f.mainContent.scrollTop = 100;
    f.update();
    assert.equal(f.current(), 0, 'returning to the boundary keeps the actual current letter');
    f.mainContent.scrollTop = 90;
    f.groups[1].top = 60;
    f.update();
    assert.equal(f.current(), 1, 'normal in-range scrolling must still select B');
});

test('both top and bottom overscroll are detected on the active scroll surfaces', () => {
    const f = fixture();
    assert.equal(f.isOverscrolling(), false);
    f.mainContent.scrollTop = -20;
    assert.equal(f.isOverscrolling(), true);
    f.mainContent.scrollTop = 101;
    assert.equal(f.isOverscrolling(), false, 'one subpixel/pixel of rounding at the boundary is tolerated');
    f.mainContent.scrollTop = 102;
    assert.equal(f.isOverscrolling(), true);
    f.mainContent.scrollTop = 50;
    f.documentScroller.scrollTop = -5;
    assert.equal(f.isOverscrolling(), true);
    f.documentScroller.scrollTop = 0;
    assert.equal(f.isOverscrolling(), false);
});

test('friend rail panel overscroll is detected when the left-column list is scrolled', () => {
    const f = fixture();
    f.communityFriendListPanel.scrollTop = -20;
    assert.equal(f.isOverscrolling(), true);
    f.communityFriendListPanel.scrollTop = 101;
    assert.equal(f.isOverscrolling(), false, 'rounding at the panel scroll boundary is tolerated');
    f.communityFriendListPanel.scrollTop = 102;
    assert.equal(f.isOverscrolling(), true);
});

test('after bounce a clipped current letter becomes visible again with the normal three-row offset', () => {
    const f = fixture();
    f.update();
    f.mainContent.scrollTop = 130;
    f.update();
    f.buttonRects[0] = { top: 410, bottom: 430 };
    f.mainContent.scrollTop = 100;
    f.update();
    assert.equal(f.current(), 0);
    assert.deepEqual(JSON.parse(JSON.stringify(f.scrollCalls)), [
        { top: 40, behavior: 'instant' },
        { top: 136, behavior: 'smooth' }
    ]);
});

test('a manually selected letter remains immediately selected while bounce tracking is paused', () => {
    const f = fixture();
    f.update();
    f.mainContent.scrollTop = 130;
    f.update();
    f.selectManually(1);
    assert.equal(f.current(), 1, 'click selection should remain immediate');
    f.update();
    assert.equal(f.current(), 1, 'overscroll tracking should not overwrite a manual selection');
});
