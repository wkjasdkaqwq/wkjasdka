const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const clientPath = path.resolve(__dirname, "../account-language-preferences.js");
const pagePath = path.resolve(__dirname, "../../specialgo-accountcentre.html");
const stylesPath = path.resolve(__dirname, "../../styles/language-picker.css");
const clientSource = fs.readFileSync(clientPath, "utf8");
const pageSource = fs.readFileSync(pagePath, "utf8");
const stylesSource = fs.readFileSync(stylesPath, "utf8");

test("language reorder long-press threshold is 200ms in generated and initial button labels", () => {
    assert.match(clientSource, /const LANGUAGE_DRAG_HOLD_DELAY_MS = 200;/);
    assert.match(clientSource, /\}, LANGUAGE_DRAG_HOLD_DELAY_MS\);/);
    assert.match(clientSource, /Hold for 0\.2 seconds to reorder/);
    assert.match(clientSource, /Hold for 0\.2 seconds to drag/);
    assert.doesNotMatch(clientSource, /Hold for 0\.5 seconds/);
    assert.match(pageSource, /Hold for 0\.2 seconds to reorder English/);
    assert.match(pageSource, /account-language-preferences\.js\?v=20261211-drag-pointer-cleanup-v3/);
    assert.doesNotMatch(pageSource, /Hold for 0\.5 seconds/);
});

test("both language action buttons are tracked and post-gesture clicks are captured before defaults", () => {
    assert.match(clientSource, /closest\('\.language-current-icon-button'\)/);
    assert.match(clientSource, /handle\.classList\.contains\('language-current-icon-button--drag'\)/);
    assert.match(clientSource, /document\.addEventListener\('click', suppressPostLanguageDragClick, true\)/);
    assert.match(clientSource, /state\.cancelledByMovement/);
    assert.match(clientSource, /guardLanguageDragClick\(pointerId, event\)/);
});

test("pointer release and abnormal interruption always clear the language drag state", () => {
    assert.match(clientSource, /document\.addEventListener\(type, event => \{\s*languagePointerFocusPending = false;\s*finishLanguageDrag\(event\.pointerId, type === 'pointerup', event\);\s*\}, true\)/);
    assert.match(clientSource, /handle\.addEventListener\('lostpointercapture', captureEvent => \{\s*finishLanguageDrag\(captureEvent\.pointerId, false, captureEvent\);/);
    assert.match(clientSource, /window\.addEventListener\('blur', cancelLanguageDrag\)/);
    assert.match(clientSource, /function cancelLanguageDrag\(\) \{\s*languagePointerFocusPending = false;\s*if \(languageDragState\) finishLanguageDrag\(languageDragState\.pointerId, false\);/);
    assert.match(clientSource, /if \(document\.hidden\) cancelLanguageDrag\(\)/);

    const start = clientSource.indexOf("    function finishLanguageDrag(pointerId, saveOrder, event = null) {");
    const end = clientSource.indexOf("\n    function cancelLanguageDrag()", start);
    assert.ok(start >= 0 && end > start, "drag finalizer should be available for a direct lifecycle test");
    const declaration = clientSource.slice(start, end).trim();
    const removedClasses = [];
    const removedAttributes = [];
    const savedLocales = [];
    const state = {
        pointerId: 17,
        active: true,
        holdTimer: 99,
        row: { dataset: { locale: "fr" }, classList: { remove(value) { removedClasses.push(value); } } },
        handle: {
            classList: { remove(value) { removedClasses.push(value); } },
            removeAttribute(value) { removedAttributes.push(value); }
        }
    };
    const context = {
        languageDragState: state,
        window: { clearTimeout() {} },
        guardLanguageDragClick() {},
        saveLanguagePreferenceOrder(locale) { savedLocales.push(locale); },
        accountLanguagePreferences: null,
        renderAccountLanguagePreferences() {}
    };
    vm.runInNewContext(`${declaration}\nthis.runFinish = finishLanguageDrag;`, context);
    context.runFinish(17, true, { pointerId: 17, clientX: 10, clientY: 20 });

    assert.equal(context.languageDragState, null);
    assert.deepEqual(removedClasses, ["is-language-dragging", "is-long-press-ready"]);
    assert.deepEqual(removedAttributes, ["aria-grabbed"]);
    assert.deepEqual(savedLocales, ["fr"]);
});

test("language reordering continues when the pointer moves outside the divider/list", () => {
    assert.match(clientSource, /document\.addEventListener\('pointermove', moveLanguageDrag, true\)/);
    assert.doesNotMatch(clientSource, /languageSelectedList\?\.addEventListener\('pointermove'/);

    const start = clientSource.indexOf("    function moveLanguageDrag(event) {");
    const end = clientSource.indexOf("\n    document.addEventListener('pointermove', moveLanguageDrag, true);", start);
    assert.ok(start >= 0 && end > start, "document-level drag movement handler should be available");
    const declaration = clientSource.slice(start, end).trim();
    const draggedRow = { getBoundingClientRect() { return { top: -50, height: 20 }; } };
    const firstRow = { getBoundingClientRect() { return { top: 0, height: 20 }; } };
    const secondRow = { getBoundingClientRect() { return { top: 80, height: 20 }; } };
    const bottomDivider = {};
    const order = [draggedRow, firstRow, secondRow, bottomDivider];
    const languageSelectedList = {
        querySelectorAll() { return order.filter(row => row !== bottomDivider); },
        querySelector() { return bottomDivider; },
        insertBefore(row, reference) {
            order.splice(order.indexOf(row), 1);
            order.splice(order.indexOf(reference), 0, row);
        }
    };
    const state = { pointerId: 17, active: true, row: draggedRow };
    const context = {
        languageDragState: state,
        languageSelectedList,
        window: { clearTimeout() {} },
        Math
    };
    vm.runInNewContext(`${declaration}\nthis.runMove = moveLanguageDrag;`, context);
    const event = {
        pointerId: 17,
        clientX: -500,
        clientY: 85,
        target: {},
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; }
    };

    context.runMove(event);
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual(order, [firstRow, draggedRow, secondRow, bottomDivider]);
});

test("long pressing either language action icon suppresses text selection and native callouts", () => {
    assert.match(stylesSource, /\.language-current-icon-button,\s*\.language-current-icon-button \*\s*\{[^}]*-webkit-user-select:\s*none;[^}]*user-select:\s*none;[^}]*-webkit-touch-callout:\s*none;/s);
    assert.match(clientSource, /document\.addEventListener\('selectstart', event => \{\s*if \(languageDragState\) event\.preventDefault\(\);\s*\}, true\)/);
    assert.match(clientSource, /closest\('\.language-current-icon-button'\)\) event\.preventDefault\(\)/);
});

test("account language preferences do not reload the SpecialGo account-centre page", () => {
    assert.doesNotMatch(clientSource, /window\.location\.reload\(\)/);
});

test("post-drag click guard prevents the default checkbox/selection action for the release gesture", () => {
    const start = clientSource.indexOf("    function suppressPostLanguageDragClick(event) {");
    const end = clientSource.indexOf("\n    document.addEventListener('click', suppressPostLanguageDragClick, true);", start);
    assert.ok(start >= 0 && end > start, "click guard declaration should be present before registration");
    const declaration = clientSource.slice(start, end).trim();

    const context = {
        languageDragClickGuard: { pointerId: 17, clientX: 42, clientY: 88 },
        Math,
        Number,
        clearLanguageDragClickGuard() {
            context.languageDragClickGuard = null;
        }
    };
    vm.runInNewContext(`${declaration}\nthis.runGuard = suppressPostLanguageDragClick;`, context);
    const event = {
        detail: 1,
        pointerId: 17,
        clientX: 42,
        clientY: 88,
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopImmediatePropagation() { this.propagationStopped = true; }
    };

    context.runGuard(event);
    assert.equal(event.defaultPrevented, true);
    assert.equal(event.propagationStopped, true);
    assert.equal(context.languageDragClickGuard, null);
});

test("clicks elsewhere and keyboard activation are not swallowed by the drag guard", () => {
    const start = clientSource.indexOf("    function suppressPostLanguageDragClick(event) {");
    const end = clientSource.indexOf("\n    document.addEventListener('click', suppressPostLanguageDragClick, true);", start);
    const declaration = clientSource.slice(start, end).trim();
    const context = {
        languageDragClickGuard: { pointerId: 17, clientX: 42, clientY: 88 },
        Math,
        Number,
        clearLanguageDragClickGuard() { context.languageDragClickGuard = null; }
    };
    vm.runInNewContext(`${declaration}\nthis.runGuard = suppressPostLanguageDragClick;`, context);

    const elsewhere = {
        detail: 1, pointerId: 18, clientX: 130, clientY: 220,
        prevented: false,
        preventDefault() { this.prevented = true; },
        stopImmediatePropagation() { this.prevented = true; }
    };
    context.runGuard(elsewhere);
    assert.equal(elsewhere.prevented, false);
    assert.ok(context.languageDragClickGuard);

    const keyboard = {
        detail: 0, pointerId: 17, clientX: 42, clientY: 88,
        prevented: false,
        preventDefault() { this.prevented = true; },
        stopImmediatePropagation() { this.prevented = true; }
    };
    context.runGuard(keyboard);
    assert.equal(keyboard.prevented, false);
    assert.ok(context.languageDragClickGuard);
});
