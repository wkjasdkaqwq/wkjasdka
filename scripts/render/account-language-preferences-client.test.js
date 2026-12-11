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
    assert.match(pageSource, /account-language-preferences\.js\?v=20261211-appearance-selection-motion-v8/);
    assert.match(pageSource, /language-picker\.css\?v=20261211-language-drag-zoom-v2/);
    assert.doesNotMatch(pageSource, /Hold for 0\.5 seconds/);
});

test("appearance press sinks icon and text together, then the icon jumps directly from pressed state", () => {
    assert.match(pageSource, /class="appearance-choice-content"/);
    assert.doesNotMatch(pageSource, /appearance-choice-content::before/);
    assert.doesNotMatch(pageSource, /\.appearance-options::before|\.appearance-options:has\([^}]+\)::before/);
    assert.match(pageSource, /\.appearance-choice-title \{[^}]*background-image: linear-gradient\(to right, var\(--accent\) 0 50%, var\(--text\) 50% 100%\); background-size: 200% 100%; background-position: 100% 0;[^}]*background-clip: text;[^}]*transition: font-weight 220ms ease, transform/s);
    assert.match(pageSource, /\.appearance-choice:has\(input:checked\) \.appearance-choice-title \{ font-weight: 700; \}/);
    assert.match(pageSource, /\.appearance-choice:has\(input:checked\) \.appearance-choice-title:not\(\.is-selecting-ltr\):not\(\.is-selecting-rtl\):not\(\.is-selection-pending\) \{ background-position: 0 0; \}/);
    assert.match(pageSource, /@keyframes appearance-text-fill-ltr \{ from \{ background-position: 100% 0; \} to \{ background-position: 0 0; \} \}/);
    assert.match(pageSource, /@keyframes appearance-text-fill-rtl \{ from \{ background-position: 0 0; \} to \{ background-position: 100% 0; \} \}/);
    assert.match(pageSource, /@keyframes appearance-text-wipe-ltr \{ from \{ background-position: 100% 0; \} to \{ background-position: 0 0; \} \}/);
    assert.match(pageSource, /@keyframes appearance-text-wipe-rtl \{ from \{ background-position: 0 0; \} to \{ background-position: 100% 0; \} \}/);
    assert.match(pageSource, /@keyframes appearance-text-pass-ltr \{[\s\S]*50% \{[^}]*background-position: 0 0; \}[\s\S]*50\.01% \{[^}]*background-position: 100% 0;/);
    assert.match(pageSource, /@keyframes appearance-text-pass-rtl \{[\s\S]*50% \{[^}]*background-position: 100% 0; \}[\s\S]*50\.01% \{[^}]*background-position: 0 0;/);
    assert.match(pageSource, /@keyframes appearance-text-pass-ltr \{\s*0% \{[^}]*background-position: 100% 0; \}\s*49\.99%, 50% \{[^}]*background-position: 0 0;/);
    assert.match(pageSource, /@keyframes appearance-text-pass-rtl \{\s*0% \{[^}]*background-position: 0 0; \}\s*49\.99%, 50% \{[^}]*background-position: 100% 0;/);
    assert.match(pageSource, /\.appearance-choice-title\.is-selecting-ltr \{[^}]*animation: appearance-text-fill-ltr var\(--appearance-text-duration, 320ms\)/);
    assert.match(pageSource, /\.appearance-choice-title\.is-selecting-rtl \{[^}]*animation: appearance-text-fill-rtl var\(--appearance-text-duration, 320ms\)/);
    assert.match(pageSource, /\.appearance-choice-title\.is-deselecting-ltr \{[^}]*animation: appearance-text-wipe-ltr var\(--appearance-text-duration, 320ms\)/);
    assert.match(pageSource, /\.appearance-choice-title\.is-deselecting-rtl \{[^}]*animation: appearance-text-wipe-rtl var\(--appearance-text-duration, 320ms\)/);
    assert.match(pageSource, /\.appearance-choice-title\.is-passing-ltr \{ animation: appearance-text-pass-ltr var\(--appearance-text-duration, 320ms\)/);
    assert.match(pageSource, /\.appearance-choice-title\.is-passing-rtl \{ animation: appearance-text-pass-rtl var\(--appearance-text-duration, 320ms\)/);
    assert.match(pageSource, /\.appearance-choice-title\.is-resetting \{ transition: none !important; \}/);
    assert.match(pageSource, /\.appearance-choice:active \.appearance-choice-icon \{ transform: translateY\(3px\) scale\(\.97\); \}/);
    assert.match(pageSource, /\.appearance-choice:active \.appearance-choice-title \{ transform: translateY\(3px\) scale\(\.97\); \}/);
    assert.match(pageSource, /\.appearance-choice-title \{[^}]*transform: translateY\(0\) scale\(1\); transition: [^;]*transform 120ms/);
    assert.match(pageSource, /<fieldset class="appearance-options" id="appearancePreferenceOptions" aria-labelledby="appearanceHeading">/);
    assert.doesNotMatch(pageSource, /appearanceDescription|Choose system, light, or dark appearance\./);
    assert.match(pageSource, /\.appearance-choice:not\(:last-child\)::after/);
    assert.match(clientSource, /querySelector\('\.appearance-choice-icon'\)/);
    const animationStart = clientSource.indexOf("function animateAppearanceSelection(input)");
    const animationEnd = clientSource.indexOf("function activate()", animationStart);
    const appearanceAnimation = clientSource.slice(animationStart, animationEnd);
    assert.match(appearanceAnimation, /translateY\(3px\) scale\(\.97\)', offset: 0[^\n]*\n\s*\{ transform: 'translateY\(-36px\) scale\(1\)', offset: \.55/);
    assert.match(clientSource, /prefers-reduced-motion: reduce/);
    assert.match(clientSource, /animateAppearanceSelection\(input\);/);
    assert.match(clientSource, /function animateAppearanceTransition\(previousInput, input\)/);
    assert.match(clientSource, /const direction = nextIndex > previousIndex \? 'ltr' : 'rtl';/);
    assert.match(clientSource, /const stepDuration = 320 \/ \(path\.length - 1\);/);
    assert.match(clientSource, /animateAppearanceTransition\(previousInput, input\)/);
    assert.match(clientSource, /function clearAppearanceTransition\(\)/);
    assert.match(clientSource, /title\.classList\.add\('is-resetting'\);\s*title\.classList\.remove\('is-selecting-ltr', 'is-selecting-rtl', 'is-deselecting-ltr', 'is-deselecting-rtl', 'is-passing-ltr', 'is-passing-rtl'\)/);
    assert.match(clientSource, /active\.pendingTitle\?\.classList\.remove\('is-selection-pending'\)/);
    assert.doesNotMatch(pageSource, /\.appearance-choice-title \{[^}]*transition: [^;}]*background-position/);
    assert.match(clientSource, /currentAppearanceInput = input;/);
});

test("appearance color transfer uses the travel direction and cleanup leaves both titles settled", () => {
    const start = clientSource.indexOf("    function clearAppearanceTransition() {");
    const end = clientSource.indexOf("\n    function activate()", start);
    assert.ok(start >= 0 && end > start, "appearance transition helpers should be present");
    const helpers = clientSource.slice(start, end);
    let nextTimer = 0;
    const timers = new Map();
    const frames = [];
    const window = {
        matchMedia() { return { matches: false }; },
        setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; },
        clearTimeout(id) { timers.delete(id); },
        requestAnimationFrame(callback) { frames.push(callback); }
    };
    function makeTitle() {
        const classes = new Set();
        const properties = new Map();
        return {
            offsetWidth: 100,
            classes,
            style: {
                setProperty(name, value) { properties.set(name, value); },
                removeProperty(name) { properties.delete(name); },
                getPropertyValue(name) { return properties.get(name) || ""; }
            },
            classList: {
                add(...names) { names.forEach(name => classes.add(name)); },
                remove(...names) { names.forEach(name => classes.delete(name)); }
            }
        };
    }
    const leftTitle = makeTitle();
    const middleTitle = makeTitle();
    const rightTitle = makeTitle();
    const makeInput = title => ({ closest() { return { querySelector() { return title; } }; } });
    const leftInput = makeInput(leftTitle);
    const middleInput = makeInput(middleTitle);
    const rightInput = makeInput(rightTitle);
    const context = { window, appearanceInputs: [leftInput, middleInput, rightInput], activeAppearanceTransition: null };
    vm.runInNewContext(`${helpers}\nthis.runTransition = animateAppearanceTransition; this.clearTransition = clearAppearanceTransition;`, context);
    function flushFrame() {
        const callback = frames.shift();
        assert.ok(callback, "a frame should be queued before a sweep segment timer starts");
        callback();
    }
    function flushFrames() {
        while (frames.length) frames.shift()();
    }
    function finishTransition() {
        flushFrame();
        const [id, timer] = timers.entries().next().value;
        assert.equal(timer.delay, 320, "all path segments share one unchanged 320ms timeline");
        timers.delete(id);
        timer.callback();
    }

    context.runTransition(leftInput, rightInput);
    assert.ok(leftTitle.classes.has("is-deselecting-ltr"));
    assert.ok(middleTitle.classes.has("is-passing-ltr"), "the middle choice uses one continuous fill-then-wipe animation");
    assert.ok(rightTitle.classes.has("is-selection-pending"), "the final choice must suppress checked-state highlight before either sweep segment reaches it");
    assert.ok(rightTitle.classes.has("is-selecting-ltr"));
    assert.equal(leftTitle.style.getPropertyValue("--appearance-text-duration"), "160ms");
    assert.equal(middleTitle.style.getPropertyValue("--appearance-text-duration"), "320ms");
    assert.equal(rightTitle.style.getPropertyValue("--appearance-text-duration"), "160ms");
    assert.equal(rightTitle.style.getPropertyValue("--appearance-text-delay"), "160ms");
    assert.equal(timers.size, 0, "cleanup timing starts on the same frame as the single timeline");
    finishTransition();
    assert.equal(leftTitle.classes.has("is-deselecting-ltr"), false);
    assert.equal(middleTitle.classes.has("is-passing-ltr"), false);
    assert.equal(rightTitle.classes.has("is-selecting-ltr"), false);
    assert.equal(rightTitle.classes.has("is-selection-pending"), false);
    flushFrames();
    assert.equal(leftTitle.classes.has("is-resetting"), false);
    assert.equal(middleTitle.classes.has("is-resetting"), false);
    assert.equal(rightTitle.classes.has("is-resetting"), false);

    context.runTransition(rightInput, leftInput);
    assert.ok(rightTitle.classes.has("is-deselecting-rtl"));
    assert.ok(middleTitle.classes.has("is-passing-rtl"));
    assert.ok(leftTitle.classes.has("is-selection-pending"));
    assert.ok(leftTitle.classes.has("is-selecting-rtl"));
    assert.equal(leftTitle.style.getPropertyValue("--appearance-text-delay"), "160ms");
    finishTransition();
    flushFrames();
    assert.equal(rightTitle.classes.has("is-deselecting-rtl"), false);
    assert.equal(middleTitle.classes.has("is-passing-rtl"), false);
    assert.equal(leftTitle.classes.has("is-selecting-rtl"), false);
    assert.equal(leftTitle.classes.has("is-selection-pending"), false);

    context.runTransition(leftInput, middleInput);
    flushFrame();
    assert.equal([...timers.values()][0].delay, 320, "a single-step transfer should keep its original 320ms duration");
    assert.equal(middleTitle.style.getPropertyValue("--appearance-text-delay"), "0ms");
    assert.ok(middleTitle.classes.has("is-selection-pending"));
    context.clearTransition();
    flushFrames();
    assert.equal(middleTitle.classes.has("is-selection-pending"), false);
});

test("language drag zoom animates and middle dividers appear only during long-press reordering", () => {
    assert.match(stylesSource, /\.language-current-content \{ scale: 1; transition: scale \.2s/);
    assert.match(stylesSource, /\.language-selected-row\.is-language-dragging \.language-current-content \{ translate: var\(--language-drag-x/);
    assert.match(stylesSource, /scale: 1\.3;/);
    assert.match(stylesSource, /\.language-selected-row > \.language-divider-line \{[^}]*repeating-linear-gradient[^}]*opacity: 0/s);
    assert.match(stylesSource, /\.language-selected-row:first-child > \.language-divider-line \{[^}]*opacity: 1/s);
    assert.match(stylesSource, /\.language-divider-stack\.is-language-reordering \.language-selected-row:not\(:first-child\) > \.language-divider-line \{ opacity: 1; \}/);
    assert.match(stylesSource, /\.language-divider-bottom \{ margin: 0; background: var\(--line\); \}/);
    assert.match(clientSource, /languageSelectedList\.classList\.add\('is-language-reordering'\)/);
    assert.match(clientSource, /languageSelectedList\.classList\.remove\('is-language-reordering'\)/);
});

test("mobile dragging clips transformed content locally without disabling page zoom", () => {
    assert.match(stylesSource, /\.language-current-icon-button \{[^}]*touch-action: none;/s);
    assert.match(stylesSource, /\.language-drag-viewport \{ display: contents; \}/);
    assert.match(stylesSource, /\.language-drag-viewport\.is-language-drag-clipped \{ overflow-x: clip; \}/);
    assert.match(stylesSource, /margin-inline: -12px; padding-inline: 12px/);
    assert.match(stylesSource, /margin-inline: -8px; padding-inline: 8px/);
    assert.doesNotMatch(stylesSource, /html\.is-language-reordering/);
    assert.match(clientSource, /startLanguageDragClipping\(\);/);
    assert.match(clientSource, /finishLanguageDragClipping\(returnAnimation, content\);/);
});

test("mobile clipping lasts through return animation and cannot be removed by an older drag", async () => {
    const start = clientSource.indexOf("    function startLanguageDragClipping() {");
    const end = clientSource.indexOf("    function finishLanguageDrag(pointerId, saveOrder, event = null) {", start);
    assert.ok(start >= 0 && end > start);
    const classes = new Set();
    const context = {
        languageDragClipGeneration: 0,
        languageDragClipContainer: { classList: { add: value => classes.add(value), remove: value => classes.delete(value) } }
    };
    vm.runInNewContext(`${clientSource.slice(start, end)}\nthis.start = startLanguageDragClipping; this.finish = finishLanguageDragClipping;`, context);
    let finishFirst;
    const first = new Promise(resolve => { finishFirst = resolve; });
    context.start();
    context.finish({ finished: first });
    assert.equal(classes.has("is-language-drag-clipped"), true);
    context.start();
    finishFirst();
    await first;
    await Promise.resolve();
    assert.equal(classes.has("is-language-drag-clipped"), true, "an older animation must not release a new drag's clipping");
    let cancelSecond, finishScale;
    const second = new Promise((resolve, reject) => { cancelSecond = reject; });
    const scale = new Promise(resolve => { finishScale = resolve; });
    context.finish({ finished: second }, { getAnimations: () => [{ finished: scale }] });
    cancelSecond(new Error("cancelled"));
    await second.catch(() => {});
    await new Promise(setImmediate);
    assert.equal(classes.has("is-language-drag-clipped"), true, "the scale animation may outlast the position animation");
    finishScale();
    await new Promise(setImmediate);
    assert.equal(classes.has("is-language-drag-clipped"), false, "cancelled animations release clipping");
    context.start();
    context.finish(null);
    assert.equal(classes.has("is-language-drag-clipped"), false, "reduced motion and cancelled drags release immediately");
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
    assert.match(clientSource, /languageSelectedList\?\.addEventListener\('lostpointercapture', event => \{\s*if \(!languageDragState \|\| event\.target !== languageDragState\.captureTarget\) return;\s*finishLanguageDrag\(event\.pointerId, false, event\);/);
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
        row: { dataset: { locale: "fr" }, querySelector() { return null; }, style: { removeProperty() {} }, classList: { remove(value) { removedClasses.push(value); } } },
        handle: {
            classList: { remove(value) { removedClasses.push(value); } },
            removeAttribute(value) { removedAttributes.push(value); }
        }
    };
    const context = {
        languageDragState: state,
        languageSelectedList: { classList: { remove() {} } },
        document: { documentElement: { classList: { remove() {} } } },
        window: { clearTimeout() {} },
        finishLanguageDragClipping() {},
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

function createLanguageDragHarness(canReorder = true) {
    const start = clientSource.indexOf("    function finishLanguageDrag(pointerId, saveOrder, event = null) {");
    const end = clientSource.indexOf("    languageSelectedList?.addEventListener('contextmenu'", start);
    assert.ok(start >= 0 && end > start, "drag lifecycle handlers should be available");
    const handlers = clientSource.slice(start, end);
    const listListeners = {};
    const documentListeners = {};
    const saved = [];
    let cancelled = 0;
    let hold;
    let captured;
    const listClasses = [];
    const clipEvents = [];
    class FakeElement {}
    const row = {
        dataset: { locale: "en" },
        classList: { add() {}, remove() {} },
        style: {
            properties: {},
            setProperty(name, value) { this.properties[name] = value; },
            removeProperty(name) { delete this.properties[name]; }
        },
        querySelector() { return null; },
        getBoundingClientRect() { return { top: order.indexOf(row) * 80, left: 180, height: 20 }; }
    };
    const otherRow = {
        dataset: { locale: "fr" },
        querySelector() { return null; },
        getBoundingClientRect() { return { top: 80, height: 20 }; }
    };
    const bottomDivider = {};
    const order = [row, otherRow, bottomDivider];
    const handle = new FakeElement();
    handle.closest = selector => selector === ".language-selected-row" ? row : handle;
    handle.classList = { contains: () => canReorder, add() {}, remove() {} };
    handle.setAttribute = () => {};
    handle.removeAttribute = () => {};
    handle.setPointerCapture = () => { captured = handle; };
    const list = {
        classList: { add(value) { listClasses.push(["add", value]); }, remove(value) { listClasses.push(["remove", value]); } },
        addEventListener(type, callback) { listListeners[type] = callback; },
        contains() { return true; },
        setPointerCapture() { captured = list; },
        querySelectorAll() { return order.filter(item => item !== bottomDivider); },
        querySelector() { return bottomDivider; },
        insertBefore(item, reference) {
            order.splice(order.indexOf(item), 1);
            order.splice(order.indexOf(reference), 0, item);
            // A browser releases capture if the captured handle is removed as
            // part of moving its row; capture on the stable list is retained.
            if (captured === handle) {
                captured = null;
                listListeners.lostpointercapture({ target: handle, pointerId: 17 });
            }
        }
    };
    const context = {
        languageDragState: null,
        languagePointerFocusPending: false,
        accountLanguageMutationPending: false,
        accountLanguagePreferences: { primaryLocale: "en", additionalLocales: ["fr"] },
        languageSelectedList: list,
        languageReorderAnimations: new WeakMap(),
        LANGUAGE_DRAG_HOLD_DELAY_MS: 200,
        LANGUAGE_REORDER_ANIMATION_MS: 180,
        Element: FakeElement,
        Math,
        document: { addEventListener(type, callback) { documentListeners[type] = callback; } },
        window: { setTimeout(callback) { hold = callback; return 1; }, clearTimeout() {} },
        startLanguageDragClipping() { clipEvents.push("start"); },
        finishLanguageDragClipping() { clipEvents.push("finish"); },
        guardLanguageDragClick() {},
        saveLanguagePreferenceOrder() { saved.push(order.filter(item => item !== bottomDivider).map(item => item.dataset.locale)); },
        renderAccountLanguagePreferences() { cancelled++; }
    };
    vm.runInNewContext(`${handlers}\nthis.finish = finishLanguageDrag;`, context);
    const pointerDown = { target: handle, pointerId: 17, button: 0, isPrimary: true, clientX: 200, clientY: 10 };
    listListeners.pointerdown(pointerDown);
    return { context, listListeners, documentListeners, row, handle, list, listClasses, clipEvents, order, saved, hold: () => hold(), cancelled: () => cancelled, captured: () => captured };
}

test("moving a row does not lose capture or cancel a drag before saving its new order", () => {
    const drag = createLanguageDragHarness();
    assert.equal(drag.captured(), drag.list, "the stable list, not the moved row handle, captures the pointer");
    drag.hold();
    assert.deepEqual(drag.listClasses, [["add", "is-language-reordering"]]);
    assert.deepEqual(drag.clipEvents, ["start"]);
    // A bubbled loss from a different element must not cancel this capture.
    drag.listListeners.lostpointercapture({ target: drag.handle, pointerId: 17 });
    const event = { pointerId: 17, clientX: -500, clientY: 100, preventDefault() {} };
    drag.documentListeners.pointermove(event);
    assert.equal(drag.context.languageDragState.active, true);
    assert.equal(drag.cancelled(), 0);
    assert.deepEqual(drag.order.slice(0, 2).map(item => item.dataset.locale), ["fr", "en"]);
    drag.context.finish(17, true, event);
    assert.equal(drag.context.languageDragState, null);
    assert.deepEqual(drag.listClasses, [["add", "is-language-reordering"], ["remove", "is-language-reordering"]]);
    assert.deepEqual(drag.clipEvents, ["start", "finish"]);
    assert.deepEqual(drag.saved, [["fr", "en"]]);
});

test("the selected language follows the pointer both within and outside the list until release", () => {
    const drag = createLanguageDragHarness();
    drag.hold();
    drag.documentListeners.pointermove({ pointerId: 17, clientX: 220, clientY: 15, preventDefault() {} });
    assert.equal(drag.row.style.properties['--language-drag-x'], '20px');
    assert.equal(drag.row.style.properties['--language-drag-y'], '5px');
    drag.documentListeners.pointermove({ pointerId: 17, clientX: -500, clientY: 100, preventDefault() {} });
    assert.deepEqual(drag.order.slice(0, 2).map(item => item.dataset.locale), ["fr", "en"]);
    assert.equal(drag.row.style.properties['--language-drag-x'], '-700px');
    assert.equal(drag.row.style.properties['--language-drag-y'], '10px');
    drag.context.finish(17, true, { clientX: -500, clientY: 100 });
    assert.deepEqual(drag.row.style.properties, {});
    assert.deepEqual(drag.saved, [["fr", "en"]]);
});

test("small pointer movement before hold preserves the original grab point and is cleaned on cancellation", () => {
    const drag = createLanguageDragHarness();
    drag.row.querySelector = () => ({ getBoundingClientRect() { return { left: 190, top: 2 }; } });
    drag.documentListeners.pointermove({ pointerId: 17, clientX: 203, clientY: 12, preventDefault() {} });
    drag.hold();
    assert.equal(drag.row.style.properties['--language-drag-origin-x'], '10px');
    assert.equal(drag.row.style.properties['--language-drag-origin-y'], '8px');
    assert.equal(drag.row.style.properties['--language-drag-x'], '3px');
    assert.equal(drag.row.style.properties['--language-drag-y'], '2px');
    drag.listListeners.lostpointercapture({ target: drag.list, pointerId: 17 });
    assert.deepEqual(drag.row.style.properties, {});
    assert.equal(drag.cancelled(), 1);
    assert.deepEqual(drag.saved, []);
});

test("release animates the label back from its current transform using the same grab origin", () => {
    const start = clientSource.indexOf("    function finishLanguageDrag(pointerId, saveOrder, event = null) {");
    const end = clientSource.indexOf("\n    function cancelLanguageDrag()", start);
    const content = {};
    const frames = [];
    const state = {
        pointerId: 17, active: true, holdTimer: 1,
        row: { dataset: { locale: "fr" }, querySelector() { return content; }, classList: { remove() {} }, style: { removeProperty() {} } },
        handle: { classList: { remove() {} }, removeAttribute() {} }
    };
    const context = {
        languageDragState: state,
        languageSelectedList: { classList: { remove() {} } },
        document: { documentElement: { classList: { remove() {} } } },
        window: { clearTimeout() {}, getComputedStyle() { return { transform: "matrix(1, 0, 0, 1, 0, -10)", translate: "20px 30px", transformOrigin: "10px 8px" }; } },
        animateLanguageRowContent(item, keyframes) { frames.push({ item, keyframes }); },
        finishLanguageDragClipping() {},
        guardLanguageDragClick() {},
        saveLanguagePreferenceOrder() {},
        accountLanguagePreferences: null,
        renderAccountLanguagePreferences() {}
    };
    vm.runInNewContext(`${clientSource.slice(start, end)}\nthis.finish = finishLanguageDrag;`, context);
    context.finish(17, true, { clientX: 220, clientY: 80 });
    assert.equal(frames.length, 1);
    assert.equal(frames[0].item, content);
    assert.equal(frames[0].keyframes[0].transform, "matrix(1, 0, 0, 1, 0, -10)");
    assert.equal(frames[0].keyframes[0].translate, "20px 30px");
    assert.equal(frames[0].keyframes[1].translate, "0px 0px");
    assert.equal(frames[0].keyframes[0].transformOrigin, "10px 8px");
    assert.equal(frames[0].keyframes[1].transform, "translateY(-50%)");
    assert.equal(frames[0].keyframes[1].transformOrigin, "10px 8px");
});

test("an actual loss of list capture cancels and restores the saved order", () => {
    const drag = createLanguageDragHarness();
    drag.hold();
    drag.listListeners.lostpointercapture({ target: drag.list, pointerId: 17 });
    assert.equal(drag.context.languageDragState, null);
    assert.equal(drag.cancelled(), 1);
    assert.deepEqual(drag.saved, []);
});

test("the remove button retains its own pointer capture for normal click behavior", () => {
    const remove = createLanguageDragHarness(false);
    assert.equal(remove.captured(), remove.handle);
    assert.equal(remove.context.languageDragState.canReorder, false);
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
        moveLanguageRow(row, reference) { languageSelectedList.insertBefore(row, reference); },
        positionLanguageDrag() {},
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

function createLanguageSwapHarness(reducedMotion = false) {
    const start = clientSource.indexOf("    function moveLanguageRow(row, reference, followingRow = null) {");
    const end = clientSource.indexOf("\n    async function waitForLanguageReorderAnimations()", start);
    assert.ok(start >= 0 && end > start, "animated reorder helper should be present");
    const declaration = clientSource.slice(start, end);
    const animations = [];
    const bottomDivider = {};
    const first = {};
    const second = {};
    const order = [first, second, bottomDivider];
    let cancellations = 0;
    let insertions = 0;
    function createContent(row) {
        return {
            getBoundingClientRect() { return { top: order.indexOf(row) * 33 }; },
            animate(keyframes, options) {
                animations.push({ row, keyframes, options });
                return { finished: new Promise(() => {}), cancel() { cancellations++; } };
            }
        };
    }
    const firstContent = createContent(first);
    const secondContent = createContent(second);
    first.querySelector = () => firstContent;
    second.querySelector = () => secondContent;
    for (const row of [first, second]) {
        Object.defineProperty(row, "nextElementSibling", { get() { return order[order.indexOf(row) + 1] || null; } });
    }
    const list = {
        querySelectorAll() { return order.filter(row => row !== bottomDivider); },
        insertBefore(row, reference) {
            insertions++;
            order.splice(order.indexOf(row), 1);
            order.splice(order.indexOf(reference), 0, row);
        }
    };
    const context = {
        languageSelectedList: list,
        languageReorderAnimations: new WeakMap(),
        LANGUAGE_REORDER_ANIMATION_MS: 180,
        window: { matchMedia() { return { matches: reducedMotion }; } },
        Math
    };
    vm.runInNewContext(`${declaration}\nthis.move = moveLanguageRow;`, context);
    return { context, first, second, bottomDivider, order, animations, cancellations: () => cancellations, insertions: () => insertions };
}

test("both language labels animate between their old and new positions without moving the divider", () => {
    const swap = createLanguageSwapHarness();
    swap.context.move(swap.first, swap.bottomDivider);
    assert.deepEqual(swap.order, [swap.second, swap.first, swap.bottomDivider]);
    assert.equal(swap.animations.length, 2);
    assert.equal(swap.animations[0].keyframes[0].transform, "translateY(calc(-50% + -33px))");
    assert.equal(swap.animations[1].keyframes[0].transform, "translateY(calc(-50% + 33px))");
    assert.equal(swap.animations[0].keyframes[1].transform, "translateY(-50%)");
    assert.equal(swap.animations[0].options.duration, 180);
    swap.context.move(swap.first, swap.bottomDivider);
    assert.equal(swap.insertions(), 1, "unchanged order must not restart the animation");
    swap.context.move(swap.first, swap.second);
    assert.equal(swap.cancellations(), 2, "reversing stops the previous animations before creating new ones");
    assert.equal(swap.animations.length, 4);
});

test("the pointer-following label is not overridden by swap animations", () => {
    const swap = createLanguageSwapHarness();
    swap.context.move(swap.first, swap.bottomDivider, swap.first);
    assert.deepEqual(swap.order, [swap.second, swap.first, swap.bottomDivider]);
    assert.equal(swap.animations.length, 1);
    assert.equal(swap.animations[0].row, swap.second);
    assert.match(stylesSource, /\.language-selected-row\.is-language-dragging \.language-current-content\s*\{[^}]*scale\(1\.3\)/s);
});

test("reduced motion preserves instantaneous language reordering without an animation", () => {
    const swap = createLanguageSwapHarness(true);
    swap.context.move(swap.first, swap.bottomDivider);
    assert.deepEqual(swap.order, [swap.second, swap.first, swap.bottomDivider]);
    assert.equal(swap.animations.length, 0);
});

test("successful order responses wait for active swap animations, with a bounded fallback", async () => {
    const start = clientSource.indexOf("    async function waitForLanguageReorderAnimations() {");
    const end = clientSource.indexOf("\n    function moveLanguageDrag(event)", start);
    assert.ok(start >= 0 && end > start, "animation completion helper should be present");
    assert.match(clientSource, /await waitForLanguageReorderAnimations\(\);\s*await applyAccountLanguagePreferences\(preferences, focusLocale\)/);
    let finishAnimation;
    const content = {};
    const animations = new WeakMap([[content, { finished: new Promise(resolve => { finishAnimation = resolve; }) }]]);
    const documentListeners = {};
    const windowListeners = {};
    const context = {
        languageSelectedList: { querySelectorAll() { return [content]; } },
        languageReorderAnimations: animations,
        LANGUAGE_REORDER_ANIMATION_MS: 180,
        document: {
            hidden: false,
            addEventListener(type, listener) { documentListeners[type] = listener; },
            removeEventListener(type) { delete documentListeners[type]; }
        },
        window: {
            setTimeout, clearTimeout,
            addEventListener(type, listener) { windowListeners[type] = listener; },
            removeEventListener(type) { delete windowListeners[type]; }
        },
        Promise
    };
    vm.runInNewContext(`${clientSource.slice(start, end)}\nthis.wait = waitForLanguageReorderAnimations;`, context);
    let settled = false;
    const waiting = context.wait().then(() => { settled = true; });
    await Promise.resolve();
    assert.equal(settled, false);
    finishAnimation();
    await waiting;
    assert.equal(settled, true);
    assert.equal(documentListeners.visibilitychange, undefined);
    assert.equal(windowListeners.pagehide, undefined);

    animations.set(content, { finished: new Promise(() => {}) });
    const hiddenWait = context.wait();
    context.document.hidden = true;
    documentListeners.visibilitychange();
    await hiddenWait;
    assert.equal(documentListeners.visibilitychange, undefined);
    assert.equal(windowListeners.pagehide, undefined);

    context.document.hidden = false;
    await context.wait();
    assert.equal(documentListeners.visibilitychange, undefined);
    assert.equal(windowListeners.pagehide, undefined);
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


test("preference card headings share Communication Preferences typography and offset", () => {
    assert.match(pageSource, /\.preferences-card h2, \.general-preference-item > h2 \{ margin: 0; font-size: 1rem; font-weight: 700; line-height: normal; \}/);
    assert.match(pageSource, /<h2 id="languageHeading"[^>]*>Language<\/h2>/);
    assert.match(pageSource, /<h2 id="appearanceHeading"[^>]*>Appearance<\/h2>/);
    assert.match(pageSource, /<li class="general-preference-item"><h2 id="regionalFormatsHeading">Regional Formats<\/h2><\/li>/);
    assert.match(pageSource, /<h2 id="communicationPreferencesTitle">Communication Preferences<\/h2>/);
    assert.doesNotMatch(pageSource, /\.general-language-item > h2 \{[^}]*font: inherit;/);
});

test("appearance exposes exactly dark, light, and system and migrates a saved local choice", () => {
    const choices = [...pageSource.matchAll(/name="appearancePreference"\s+value="(dark|light|system)"/g)].map(match => match[1]);
    assert.deepEqual(choices, ["light", "system", "dark"]);
    const icons = [...pageSource.matchAll(/class="appearance-choice-icon" src="https:\/\/liuyanlin\.wkjasdka\.net\/resource\/icon\/bootstrap-icons\/([^"]+)"/g)].map(match => match[1]);
    assert.deepEqual(icons, ["brightness-high-fill.svg", "circle-half.svg", "moon-fill.svg"]);
    assert.doesNotMatch(pageSource, /class="appearance-choice-icon" src="resource\//);
    assert.match(pageSource, /<fieldset class="appearance-options"/);
    assert.match(pageSource, /class="appearance-choice"[^>]*><input type="radio"/);
    assert.match(pageSource, /\.appearance-choice \{[^}]*font-size: \.88rem; font-weight: 500;/s);
    assert.match(pageSource, /\.appearance-choice-title \{[^}]*color: transparent; background-image: linear-gradient\(to right, var\(--accent\) 0 50%, var\(--text\) 50% 100%\);[^}]*font-size: 1rem; font-weight: 500; line-height: normal;/);
    assert.match(pageSource, /\.appearance-choice:has\(input:checked\) \.appearance-choice-title \{ font-weight: 700; \}/);
    assert.match(pageSource, /\.appearance-choice:has\(input:checked\) \.appearance-choice-title:not\(\.is-selecting-ltr\):not\(\.is-selecting-rtl\):not\(\.is-selection-pending\) \{ background-position: 0 0; \}/);
    assert.doesNotMatch(pageSource, /\.appearance-choice:has\(input:checked\) > span \{ color:/);
    assert.match(pageSource, /\.appearance-choice-icon \{[^}]*opacity: \.62;/s);
    assert.doesNotMatch(pageSource, /\.appearance-choice:has\(input:checked\) \.appearance-choice-icon/);
    assert.match(pageSource, /\.appearance-choice \{[^}]*display: grid; grid-template-columns: minmax\(0, 1fr\); grid-template-rows: minmax\(66px, auto\); justify-items: stretch;/s);
    assert.match(pageSource, /\.appearance-choice-content \{[^}]*grid-template-rows: 24px minmax\(0, 1fr\);/s);
    assert.match(pageSource, /\.appearance-choice:not\(:last-child\)::after \{ position: absolute;[^}]*width: 1px; background: var\(--line\);/s);
    assert.doesNotMatch(pageSource, /\.appearance-choice:not\(:last-child\) \{ border-inline-end:/);
    assert.match(pageSource, /appearance-options \{ display: grid; grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
    assert.match(pageSource, /appearance-choice input \{ position: absolute;[^}]*clip-path: inset\(50%\)/s);
    assert.doesNotMatch(clientSource, /wkjasdka-dark-mode|LEGACY_THEME_STORAGE_KEY/);
    assert.match(clientSource, /preferenceSaved === false && savedLocalPreference/);
    assert.match(clientSource, /await saveAppearancePreference\(savedLocalPreference, savedLocalPreference\)/);
    assert.match(clientSource, /APPEARANCE_PREFERENCES_API_URL/);
});
