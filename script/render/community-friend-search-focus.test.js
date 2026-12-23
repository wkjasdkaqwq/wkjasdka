const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../community-home-feed-footer.js'), 'utf8');
const start = source.indexOf("    const communityFriendSearchInput = document.getElementById('communityFriendSearchInput');");
const end = source.indexOf("    const communityFriendRequestsList = document.getElementById('communityFriendRequestsList');", start);
assert.ok(start >= 0 && end > start, 'search focus handler must be present');
const focusCode = source.slice(start, end);

function createHarness() {
    const documentListeners = new Map();
    const windowListeners = new Map();
    const inputListeners = new Map();
    const underline = { hidden: true };
    const outside = {};
    const control = { contains(target) { return target === this || target === input; } };
    const document = {
        activeElement: null,
        getElementById(id) {
            return {
                communityFriendSearchInput: input,
                communityFriendSearchControl: control,
                communityFriendSearchUnderline: underline
            }[id] || null;
        },
        addEventListener(type, callback, options) {
            documentListeners.set(type, { callback, options });
        }
    };
    let hiddenBeforeBlur = null;
    let blurCount = 0;
    const input = {
        addEventListener(type, callback) { inputListeners.set(type, callback); },
        focus() {
            if (document.activeElement === this) return;
            document.activeElement = this;
            inputListeners.get('focus')?.();
        },
        blur() {
            if (document.activeElement !== this) return;
            hiddenBeforeBlur = underline.hidden;
            blurCount += 1;
            document.activeElement = null;
            inputListeners.get('blur')?.();
        }
    };
    const window = {
        addEventListener(type, callback) { windowListeners.set(type, callback); }
    };
    vm.runInNewContext(focusCode, { document, window }, { filename: 'community-home-feed-footer.js' });
    function documentEvent(type, target) {
        const event = { target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
        documentListeners.get(type).callback(event);
        return event;
    }
    return { document, windowListeners, documentListeners, documentEvent, input, control, underline, outside,
        get hiddenBeforeBlur() { return hiddenBeforeBlur; }, get blurCount() { return blurCount; } };
}

test('keyboard dismissed with DOM focus retained: outside pointer hides line before blurring', () => {
    const h = createHarness();
    h.input.focus();
    assert.equal(h.underline.hidden, false);
    // Closing a mobile keyboard can leave activeElement unchanged and fire no blur.
    assert.equal(h.document.activeElement, h.input);
    const event = h.documentEvent('pointerdown', h.outside);
    assert.equal(h.hiddenBeforeBlur, true);
    assert.equal(h.blurCount, 1);
    assert.equal(h.document.activeElement, null);
    assert.equal(h.underline.hidden, true);
    assert.equal(event.defaultPrevented, false);
    assert.equal(h.documentListeners.get('pointerdown').options, true);
    h.documentEvent('pointerdown', h.input);
    h.input.focus();
    assert.equal(h.underline.hidden, false, 'tapping the input again must show the line');
});

test('touch-only outside press follows the same safe order without blocking a target action', () => {
    const h = createHarness();
    h.input.focus();
    const event = h.documentEvent('touchstart', h.outside);
    assert.equal(h.hiddenBeforeBlur, true);
    assert.equal(h.document.activeElement, null);
    assert.equal(h.underline.hidden, true);
    assert.equal(event.defaultPrevented, false);
    const options = h.documentListeners.get('touchstart').options;
    assert.equal(options.capture, true);
    assert.equal(options.passive, true);
    // Simulate the outside target's normal action/focus after the capture handler.
    h.document.activeElement = h.outside;
    assert.equal(h.document.activeElement, h.outside);
    assert.equal(h.underline.hidden, true);
});

test('pointer and touch events together do not blur twice or make the line reappear', () => {
    const h = createHarness();
    h.input.focus();
    h.documentEvent('pointerdown', h.outside);
    h.documentEvent('touchstart', h.outside);
    assert.equal(h.blurCount, 1);
    assert.equal(h.underline.hidden, true);
});

test('retapping a still-focused input restores its line after a window blur', () => {
    const h = createHarness();
    h.input.focus();
    h.windowListeners.get('blur')();
    assert.equal(h.underline.hidden, true);
    assert.equal(h.document.activeElement, h.input);
    h.documentEvent('pointerdown', h.input);
    assert.equal(h.underline.hidden, false);
    assert.equal(h.blurCount, 0);
});

test('keyboard focus and blur keep the line synchronized without pointer events', () => {
    const h = createHarness();
    h.input.focus();
    assert.equal(h.underline.hidden, false);
    h.input.blur();
    assert.equal(h.underline.hidden, true);
    h.input.focus();
    assert.equal(h.underline.hidden, false);
    h.windowListeners.get('pagehide')();
    assert.equal(h.underline.hidden, true);
});
