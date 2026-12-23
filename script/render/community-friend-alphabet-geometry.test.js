'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'community-home-feed-footer.js'), 'utf8');
const start = source.indexOf('    function updateCommunityFriendAlphabetHeight() {');
const end = source.indexOf("    window.addEventListener('resize', updateCommunityFriendAlphabetHeight", start);
assert.ok(start >= 0 && end > start, 'production rail height updater must be present');
const updater = source.slice(start, end);

function makeFixture({ top = -1000, bottom = 712, naturalTop = 76, shown = true } = {}) {
    const values = new Map();
    const geometry = { top, bottom, naturalTop, shown };
    const style = {
        setProperty(key, value) { values.set(key, String(value)); },
        getPropertyValue(key) { return values.get(key) || ''; },
        visibility: ''
    };
    const groups = { getBoundingClientRect: () => ({ top: geometry.top, bottom: geometry.bottom }) };
    const rail = {
        hidden: false,
        style,
        getClientRects: () => geometry.shown ? [{}] : [],
        parentElement: {
            querySelector: selector => selector === '.community-friend-contact-groups' ? groups : null,
            getBoundingClientRect: () => ({ right: 320 })
        },
        getBoundingClientRect: () => ({
            top: geometry.naturalTop + (parseFloat(style.getPropertyValue('--community-friend-alphabet-offset-y')) || 0)
        })
    };
    const nodes = {
        '.community-friend-alphabet': rail,
        '.community-home-bottom-nav-inner': { getBoundingClientRect: () => ({ top: 772 }) },
        '.navbar': { getBoundingClientRect: () => ({ bottom: 60 }) }
    };
    let frame;
    const context = {
        communityFriendList: { querySelector: selector => nodes[selector] },
        document: { querySelector: selector => nodes[selector] },
        window: { requestAnimationFrame(callback) { frame = callback; return 1; } }
    };
    vm.runInNewContext(`let communityFriendAlphabetHeightFrame = 0;\n${updater}\nthis.recalculate = updateCommunityFriendAlphabetHeight;`, context);
    return {
        geometry,
        style,
        update() { context.recalculate(); assert.ok(frame); const next = frame; frame = null; next(); },
        height: () => parseFloat(style.getPropertyValue('--community-friend-alphabet-height')),
        top: () => parseFloat(style.top),
        left: () => parseFloat(style.getPropertyValue('--community-friend-alphabet-left'))
    };
}

test('friend rail stays within the actual contact area and navigation bounds during bounce', () => {
    const f = makeFixture({ bottom: 712, naturalTop: 62 });
    f.update();
    assert.equal(f.height(), 636);
    assert.equal(f.top(), 76);
    assert.equal(f.left(), 290);
    assert.equal(f.style.visibility, '');

    // Model an upward rubber-band displacement of both contact content and the
    // viewport-fixed rail. The content moves; the rail stays aligned to viewport bounds.
    f.geometry.bottom = 632;
    f.geometry.naturalTop = 24;
    f.update();
    assert.equal(f.height(), 556);
    assert.equal(f.top(), 76);
    assert.equal(f.top() + f.height(), 632);

    // Returning from the bounce restores the height without cumulative offset.
    f.geometry.bottom = 712;
    f.geometry.naturalTop = 90;
    f.update();
    assert.equal(f.height(), 636);
    assert.equal(f.top(), 76);
});

test('short contact lists use group geometry instead of a rail-inflated grid', () => {
    const f = makeFixture({ top: 362, bottom: 481, naturalTop: 362 });
    f.update();
    assert.equal(f.height(), 119);
    assert.equal(f.top(), 362);
    assert.equal(f.style.visibility, '');
});

test('rail is hidden when its available space is smaller than its padding and border', () => {
    const f = makeFixture({ top: -100, bottom: 85, naturalTop: 60 });
    f.update();
    assert.equal(f.height(), 9);
    assert.equal(f.style.visibility, 'hidden');
    f.geometry.bottom = 120;
    f.update();
    assert.equal(f.height(), 44);
    assert.equal(f.style.visibility, '');
});

test('hidden friend tabs are not measured until they become visible', () => {
    const f = makeFixture({ shown: false });
    f.update();
    assert.equal(f.style.getPropertyValue('--community-friend-alphabet-height'), '');
    f.geometry.shown = true;
    f.update();
    assert.equal(f.height(), 636);
});
