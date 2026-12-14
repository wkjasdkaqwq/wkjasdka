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
const accessibilityShortcutsSource = fs.readFileSync(path.resolve(__dirname, "../account-accessibility-shortcuts.js"), "utf8");

test("frequency selectors use custom capsule pickers set to 30px height", () => {
    const ids = ["friendsInformationFrequency", "followersGainedFrequency", "updatesFrequency"];
    for (const id of ids) {
        assert.match(pageSource, new RegExp(`id="${id}Trigger"[^>]*role="combobox"`));
        assert.match(pageSource, new RegExp(`<select class="preferences-frequency-select" id="${id}"[^>]*hidden`));
        assert.match(pageSource, new RegExp(`id="${id}Value">Once per week</span>`));
        assert.match(pageSource, new RegExp(`id="${id}Option0" role="option" data-frequency-value="weekly" aria-selected="true"><span class="language-choice-text">Once per week</span>`));
        assert.match(pageSource, new RegExp(`<option value="weekly" selected>Once per week</option>`));
        const optionOrder = ["weekly", "monthly", "yearly"].map(value => pageSource.indexOf(`id="${id}Option${["weekly", "monthly", "yearly"].indexOf(value)}"`));
        assert.deepEqual(optionOrder, [...optionOrder].sort((a, b) => a - b));
    }
    assert.match(pageSource, /id="fundTipsReceivedFrequencyValue">Always notify<\/span>/);
    assert.match(pageSource, /id="fundTipsReceivedFrequencyOption0" role="option" data-frequency-value="always" aria-selected="true"><span class="language-choice-text">Always notify<\/span>/);
    assert.match(pageSource, /id="fundTipsReceivedFrequencyOption1" role="option" data-frequency-value="daily" aria-selected="false"><span class="language-choice-text">Daily digest<\/span>/);
    assert.match(pageSource, /id="fundTipsReceivedFrequencyOption2" role="option" data-frequency-value="weekly" aria-selected="false"><span class="language-choice-text">Weekly digest<\/span>/);
    assert.match(pageSource, /id="fundTipsReceivedFrequencyOption3" role="option" data-frequency-value="monthly" aria-selected="false"><span class="language-choice-text">Monthly digest<\/span>/);
    assert.match(pageSource, /id="fundTipsReceivedFrequencyOption4" role="option" data-frequency-value="yearly" aria-selected="false"><span class="language-choice-text">Yearly digest<\/span>/);
    assert.match(pageSource, /<option value="always" selected>Always notify<\/option>/);
    assert.match(pageSource, /\.preferences-frequency-picker \.language-select-card \{ height: 30px; min-height: 30px; padding: 0 12px; border-radius: 999px;/);
    assert.match(pageSource, /\.preferences-frequency-field\.is-disabled \.preferences-frequency-picker \{ opacity: \.45; pointer-events: none; \}/);
    assert.match(clientSource, /linkedSelect\.value = choice\.dataset\.frequencyValue;/);
    assert.match(clientSource, /linkedSelect\.dispatchEvent\(new Event\('change', \{ bubbles: true \}\)\);/);
    assert.match(clientSource, /channelInputs\.some\(input => input\.checked\)/);
    assert.match(clientSource, /trigger\.disabled = !enabled;/);
});

test("communication channel checkboxes use Bootstrap square and check-square icons", () => {
    assert.match(pageSource, /\.preferences-checkbox::before \{[^}]*background: url\("https:\/\/cdn\.jsdelivr\.net\/npm\/bootstrap-icons@1\.13\.2\/icons\/square\.svg"\) center \/ 14px 14px no-repeat/);
    assert.match(pageSource, /\.preferences-checkbox::after \{[^}]*background: url\("https:\/\/cdn\.jsdelivr\.net\/npm\/bootstrap-icons@1\.13\.2\/icons\/check-square\.svg"\)[^}]*opacity: 0/);
    assert.match(pageSource, /\.preferences-checkbox:has\(input:checked\)::before \{ opacity: 0; \}/);
    assert.match(pageSource, /\.preferences-checkbox:has\(input:checked\)::after \{ opacity: 1; \}/);
    assert.match(pageSource, /\.preferences-checkbox input \{ position: absolute;[^}]*opacity: 0/);
    assert.match(pageSource, /\.preferences-checkbox:has\(input:focus-visible\)::before, \.preferences-checkbox:has\(input:focus-visible\)::after \{ outline: 2px solid #64b5f6/);
    assert.match(pageSource, /html\.dark-mode \.preferences-checkbox::before, html\.dark-mode \.preferences-checkbox::after \{ filter: brightness\(0\) invert\(1\); \}/);
});

test("communication checkbox square and label text sink together while pressed", () => {
    assert.match(pageSource, /\.preferences-checkbox:active::before, \.preferences-checkbox:active span \{ transform: translateY\(2px\) scale\(\.97\); \}/);
    assert.match(pageSource, /\.preferences-checkbox::before, \.preferences-checkbox::after, \.preferences-checkbox span \{ transition-duration: \.01ms; \}/);
});

test("communication preference disclosures allow the icon-title range, exclude trailing blank space and sink together", () => {
    assert.match(pageSource, /\.preferences-disclosure-summary\.is-pressing \.preferences-chevron, \.preferences-disclosure-summary\.is-pressing > span \{ translate: 0 2px; scale: \.97; \}/);
    assert.match(pageSource, /return event\.clientX >= iconRect\.left && event\.clientX <= titleRect\.right &&\s*event\.clientY >= summaryRect\.top && event\.clientY <= summaryRect\.bottom;/);
    assert.match(pageSource, /summary\.classList\.add\('is-pressing'\);/);
    assert.match(pageSource, /if \(event\.detail !== 0 && !isInTriggerRange\(event\)\) event\.preventDefault\(\);/);
    assert.match(pageSource, /document\.addEventListener\('pointerup', clearDisclosurePress, true\);/);
    assert.match(pageSource, /<summary class="preferences-disclosure-summary">\s*<img class="preferences-chevron"[^>]*>\s*<span>Friends information<\/span>/);
    assert.match(pageSource, /<summary class="preferences-disclosure-summary">\s*<img class="preferences-chevron"[^>]*>\s*<span>Followers gained<\/span>/);
});

test("email address text alone triggers expansion or verification", () => {
    assert.match(pageSource, /toggle\.append\(value\);/);
    assert.match(pageSource, /toggleRow\.append\(copy, toggle, chevron\);/);
    assert.match(pageSource, /card\.append\(toggleRow\);/);
    assert.match(pageSource, /card\.append\(toggleRow, details\);/);
    assert.match(pageSource, /toggle\.addEventListener\('click', \(\) => \{/);
    assert.match(pageSource, /\.email-address-toggle \{ display: block; min-width: 0; max-width: 100%;[^}]*cursor: pointer;/);
    assert.doesNotMatch(pageSource, /\.email-address-toggle \{[^}]*;\s*width:\s*100%/);
});

test("frequency picker markup has no literal newline escape in its labels or options", () => {
    const start = pageSource.indexOf('class="regional-format-picker language-picker preferences-frequency-picker"');
    assert.ok(start >= 0);
    const frequencyMarkup = pageSource.slice(start, pageSource.indexOf('</select>', start) + '</select>'.length);
    assert.doesNotMatch(frequencyMarkup, /\\n/);
    assert.match(frequencyMarkup, /<span class="language-choice-text">Once per year<\/span>/);
});

test("fund tips received includes its five-option digest frequency picker", () => {
    const receivedIndex = pageSource.indexOf('<span>Tips received</span>');
    const pickerIndex = pageSource.indexOf('id="fundTipsReceivedFrequencyTrigger"');
    const sentIndex = pageSource.indexOf('<span>Tips sent</span>');
    assert.ok(receivedIndex >= 0 && receivedIndex < pickerIndex && pickerIndex < sentIndex);
});

test("language picker preserves each official name while keeping its localized label translatable", () => {
    const optionsStart = pageSource.indexOf('<div class="language-options" id="languageOptions"');
    const optionsEnd = pageSource.indexOf('<p class="language-no-results"', optionsStart);
    assert.ok(optionsStart >= 0 && optionsEnd > optionsStart, "the language options list should exist");
    const languageOptions = pageSource.slice(optionsStart, optionsEnd);
    const officialNames = [...languageOptions.matchAll(/<span class="language-choice-text" lang="[^"]+" translate="no">[^<]+<\/span>/g)];
    const localizedNames = [...languageOptions.matchAll(/<span class="language-choice-local-name" data-i18n="[^"]+"[^>]*>/g)];
    assert.equal(officialNames.length, 8, "all eight official language names should be protected from translation");
    assert.equal(localizedNames.length, 8, "all eight localized labels should remain available to i18n");
    assert.ok(localizedNames.every(([tag]) => !/translate="no"/.test(tag)), "localized labels must not inherit the no-translation marker");
});

test("selected language names in the right-hand divider area keep their official spelling", () => {
    assert.match(pageSource, /<span class="language-current" id="languageCurrent" translate="no">English<\/span>/);
    assert.match(clientSource, /const languageLabel = choice\.querySelector\('\.language-choice-text'\)\.textContent;/);
    assert.match(clientSource, /label\.className = 'language-current';\s*label\.setAttribute\('translate', 'no'\);/);
    assert.match(pageSource, /account-language-preferences\.js\?v=20261213-custom-frequency-picker-v1/);
});

test("language reorder long-press threshold is 200ms in generated and initial button labels", () => {
    assert.match(clientSource, /const LANGUAGE_DRAG_HOLD_DELAY_MS = 200;/);
    assert.match(clientSource, /\}, LANGUAGE_DRAG_HOLD_DELAY_MS\);/);
    assert.match(clientSource, /Hold for 0\.2 seconds to reorder/);
    assert.match(clientSource, /Hold for 0\.2 seconds to drag/);
    assert.doesNotMatch(clientSource, /Hold for 0\.5 seconds/);
    assert.match(pageSource, /Hold for 0\.2 seconds to reorder English/);
    assert.match(pageSource, /account-language-preferences\.js\?v=20261213-custom-frequency-picker-v1/);
    assert.match(pageSource, /language-picker\.css\?v=20261212-language-pointer-focus-guard-v1/);
    assert.doesNotMatch(pageSource, /Hold for 0\.5 seconds/);
});

test("language search hides the focus line during pointer dismissal and restores it for keyboard use", () => {
    assert.match(stylesSource, /\.language-picker\.is-pointer-interaction \.language-select-card:has\(\.language-select:focus-visible\) \{ outline: none; \}/);
    assert.match(stylesSource, /\.language-picker\.is-pointer-interaction \.language-select:focus-visible:not\(\.is-mobile-focus-hidden\) \{ box-shadow: none; \}/);
    assert.match(clientSource, /languageModal\.addEventListener\('pointerdown', \(\) => \{\s*languagePicker\.classList\.add\('is-pointer-interaction'\);\s*\}, true\)/);
    assert.match(clientSource, /document\.addEventListener\('keydown', \(\) => \{\s*languagePicker\.classList\.remove\('is-pointer-interaction'\);\s*\}, true\)/);
});


test("appearance press sinks icon and text together, then the icon jumps directly from pressed state", () => {
    assert.match(pageSource, /class="appearance-choice-content"/);
    assert.doesNotMatch(pageSource, /appearance-choice-content::before/);
    assert.doesNotMatch(pageSource, /\.appearance-choice:has\(input:checked\) \.appearance-choice-icon/);
    assert.match(pageSource, /\.appearance-choice:active \.appearance-choice-icon \{ transform: translateY\(3px\) scale\(\.97\); \}/);
    assert.match(pageSource, /\.appearance-choice:active \.appearance-choice-title \{ transform: translateY\(3px\) scale\(\.97\); \}/);
    assert.match(pageSource, /\.appearance-choice-title \{[^}]*transform: translateY\(0\) scale\(1\); transition: transform/);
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
        languageSelectedList: { classList: { remove() {} }, querySelectorAll() { return [{ dataset: { locale: "fr" } }]; } },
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

test("a held language drag that leaves the order unchanged does not save or request a language change", () => {
    const drag = createLanguageDragHarness();
    drag.hold();
    drag.documentListeners.pointermove({ pointerId: 17, clientX: 220, clientY: 15, preventDefault() {} });
    assert.deepEqual(drag.order.slice(0, 2).map(item => item.dataset.locale), ["en", "fr"]);
    drag.context.finish(17, true, { pointerId: 17, clientX: 220, clientY: 15 });
    assert.deepEqual(drag.saved, []);
    assert.equal(drag.context.languageDragState, null);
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
        languageSelectedList: { classList: { remove() {} }, querySelectorAll() { return [{ dataset: { locale: "fr" } }]; } },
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

test("authenticated account language selection waits for i18n initialization before revealing the page", () => {
    const loadStart = clientSource.indexOf("    async function loadAccountLanguagePreferences(headers = {}) {");
    const loadEnd = clientSource.indexOf("\n    async function applyAccountLanguagePreferences", loadStart);
    assert.ok(loadStart >= 0 && loadEnd > loadStart);
    const loadPreferences = clientSource.slice(loadStart, loadEnd);
    assert.ok(loadPreferences.indexOf("await accountI18nReady;") >= 0);
    assert.ok(loadPreferences.indexOf("await accountI18nReady;") < loadPreferences.indexOf("requestAccountLanguagePreferences(''"));

    const activateStart = clientSource.indexOf("    function activate() {");
    const activateEnd = clientSource.indexOf("\n    languageOpen.setAttribute", activateStart);
    assert.ok(activateStart >= 0 && activateEnd > activateStart);
    const activate = clientSource.slice(activateStart, activateEnd);
    assert.match(activate, /accountI18nReady = SiteI18n\.init\(/);
    assert.match(activate, /return accountI18nReady;/);

    const accountLoadStart = pageSource.indexOf("async function loadAccount() {");
    const accountLoadEnd = pageSource.indexOf("\n      }\n\n      avatarImage.addEventListener", accountLoadStart);
    assert.ok(accountLoadStart >= 0 && accountLoadEnd > accountLoadStart);
    const accountLoad = pageSource.slice(accountLoadStart, accountLoadEnd);
    assert.ok(accountLoad.indexOf("await window.accountCentreLanguagePreferences.loadLanguagePreferences(headers)") < accountLoad.indexOf("revealAccountCentre()"));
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
    assert.match(pageSource, /<h2 id="regionalFormatsHeading">Display Format<\/h2>/);
    assert.match(pageSource, /<h2 id="communicationPreferencesTitle">Communication Preferences<\/h2>/);
    assert.doesNotMatch(pageSource, /\.general-language-item > h2 \{[^}]*font: inherit;/);
});

test("Regional Formats uses read-only dropdown buttons and native time-format radio choices", () => {
    const regionalCard = pageSource.match(/<li class="general-preference-item regional-formats-item">([\s\S]*?)<\/li>/);
    assert.ok(regionalCard, "Regional Formats should have its own preference card");
    const card = regionalCard[1];
    assert.match(card, /aria-label="Date formatting options"/);
    assert.match(card, /aria-label="Time formatting options"/);
    assert.doesNotMatch(card, /<h3[^>]*>\s*(?:Date|Time)\s*<\/h3>/i);
    assert.match(pageSource, /\.regional-format-groups \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); gap: 24px; \}/);
    assert.match(pageSource, /\.regional-format-group:first-child \{ padding-right: 24px; border-right: 1px solid var\(--line\); \}/);
    assert.match(pageSource, /\.regional-format-fields \{ display: grid; gap: 14px; \}/);
    assert.match(pageSource, /\.regional-format-field \{ display: grid; grid-template-columns: minmax\(0, 1fr\); gap: 7px; min-width: 0; \}/);
    assert.match(pageSource, /\.regional-format-field\.is-disabled \.regional-format-label \{ color: var\(--muted\); \}/);
    assert.match(pageSource, /\.regional-format-field\.is-disabled \.regional-format-picker \{ opacity: \.45; pointer-events: none; \}/);
    assert.match(pageSource, /\.regional-format-picker \.language-select-card \{ min-height: 24px; padding: 0 \.5rem; border-radius: 999px; font-size: \.72rem; line-height: 1\.2; \}/);
    assert.match(pageSource, /\.regional-format-picker \.language-options \.language-choice:active \{ background: #f1f1f1; color: #4c4c4c; \}/);
    assert.match(pageSource, /html\.dark-mode \.regional-format-picker \.language-options \.language-choice:active \{ background: #2b3a46; color: #dedede; \}/);
    assert.match(pageSource, /@media \(hover: hover\) and \(pointer: fine\) \{\s*\.regional-format-picker \.language-options \.language-choice:hover \{ background: rgba\(185,93,22,\.1\); \}\s*html\.dark-mode \.regional-format-picker \.language-options \.language-choice:hover \{ background: rgba\(255,255,255,\.07\); \}\s*\}/);
    assert.match(pageSource, /\.regional-format-trigger \{ display: flex; flex: 1 1 auto; align-items: center; min-width: 0; padding: 0; border: 0; outline: none; background: transparent; color: inherit; font: inherit; line-height: 1\.2; text-align: left; cursor: pointer; -webkit-appearance: none; appearance: none; \}/);
    assert.match(pageSource, /\.regional-format-picker:not\(\.is-pointer-interaction\) \.regional-format-trigger:focus-visible \{ outline: 2px solid #64b5f6; outline-offset: 1px; border-radius: 4px; \}/);
    assert.match(pageSource, /\.regional-format-picker\.is-pointer-interaction \.regional-format-trigger:focus-visible \{ outline: none; box-shadow: none; \}/);
    assert.match(pageSource, /\.regional-format-picker-icon \{ display: block; flex: 0 0 12px; width: 12px; height: 12px;/);
    assert.match(pageSource, /\.regional-time-format-options \{ display: grid; gap: 6px; min-width: 0; \}/);
    assert.match(pageSource, /\.regional-time-format-choice \{ display: flex; align-items: center; gap: 10px; min-width: 0; min-height: 30px; color: #E67E22; font-size: \.9rem; font-weight: 600; line-height: 1\.2; cursor: pointer; \}/);
    assert.match(pageSource, /\.regional-time-format-radio \{ flex: 0 0 20px; width: 20px; height: 20px; margin: 0; cursor: pointer; \}/);
    assert.match(pageSource, /\.profile-gender-option input\[type="radio"\], \.regional-time-format-radio \{ display: grid; place-items: center; padding: 0; border: 2px solid #AEB4BC; border-radius: 50%; background: var\(--surface\); -webkit-appearance: none; appearance: none;/);
    assert.match(pageSource, /\.profile-gender-option input\[type="radio"\]::before, \.regional-time-format-radio::before \{ width: 8px; height: 8px; border-radius: 50%; background: var\(--accent\); content: ""; transform: scale\(0\);/);
    assert.match(pageSource, /\.regional-time-format-radio::before \{ transform: scale\(0\); opacity: 0; transition: transform \.14s ease, opacity \.14s ease; \}/);
    assert.match(pageSource, /\.profile-gender-option input\[type="radio"\]:checked, \.regional-time-format-radio:checked \{ border-color: var\(--accent\); \}/);
    assert.match(pageSource, /\.profile-gender-option input\[type="radio"\]:checked::before, \.regional-time-format-radio:checked::before \{ transform: scale\(1\); \}/);
    assert.match(pageSource, /\.regional-time-format-radio:checked::before \{ opacity: 1; \}/);
    assert.match(pageSource, /\.regional-time-format-choice-text \{ display: flex; flex: 1 1 auto; align-items: center; justify-content: flex-start; gap: \.5rem; min-width: 0; \}/);
    assert.doesNotMatch(pageSource, /\.regional-time-format-choice input:checked \+ \.regional-time-format-choice-text/);
    assert.match(pageSource, /html\.dark-mode \.regional-time-format-choice \{ color: #F2B27F; \}/);
    assert.doesNotMatch(pageSource, /\.regional-time-format-choice input:checked \+ \.regional-time-format-choice-text \{[^}]*color:/);
    assert.doesNotMatch(pageSource, /html\.dark-mode \.regional-time-format-choice input:checked \+ \.regional-time-format-choice-text/);
    assert.match(pageSource, /\.regional-time-format-choice input:focus-visible \{ outline: 2px solid #64b5f6; outline-offset: 2px; \}/);
    assert.doesNotMatch(pageSource, /\.regional-time-format-choice \{[^}]*border:/);
    assert.doesNotMatch(pageSource, /\.regional-format-field[^}]*border-(?:top|bottom)/);
    assert.match(pageSource, /@media \(max-width: 640px\)[\s\S]*?\.regional-format-groups \{ grid-template-columns: minmax\(0, 1fr\); gap: 0; \}/);
    assert.match(pageSource, /\.regional-format-group:first-child \{ padding: 0 0 16px; border-right: 0; border-bottom: 1px solid var\(--line\); \}/);
    assert.match(pageSource, /\.regional-format-group:last-child \{ padding-top: 16px; \}/);
    assert.deepEqual([...card.matchAll(/<button class="regional-format-trigger" id="([^"]+)" type="button"/g)].map(match => match[1]), [
        "regionalDateOrder",
        "regionalMonthDisplay",
        "regionalDateSeparator",
        "regionalMidnightHour",
        "regionalAmPmDisplay"
    ]);
    for (const labelId of ["regionalDateOrder", "regionalMonthDisplay", "regionalDateSeparator", "regionalMidnightHour", "regionalAmPmDisplay"]) {
        const label = card.match(new RegExp(`<label class="regional-format-label" id="${labelId}Label"[^>]*>`));
        assert.ok(label, `${labelId} should retain its visible field title`);
        assert.doesNotMatch(label[0], /\sfor=/, `${labelId} field title must not activate the dropdown button`);
    }
    assert.match(card, /<span class="regional-format-label" id="regionalClockFormatLabel">Time format<\/span>/);
    assert.match(card, /id="regionalClockFormatOptions" role="radiogroup" aria-labelledby="regionalClockFormatLabel"/);
    assert.deepEqual([...card.matchAll(/<label class="regional-time-format-choice"><input class="regional-time-format-radio" id="regionalClockFormat(12|24)Hour" type="radio" name="regionalClockFormat" value="([^"]+)"( checked)?><span class="regional-time-format-choice-text"><span>([^<]+)<\/span><span>([^<]+)<\/span><\/span><\/label>/g)].map(([, hours, value, checked, label, sample]) => [hours, value, label, sample, Boolean(checked)]), [
        ["12", "12-hour", "12-hour", "1:31 PM", true],
        ["24", "24-hour", "24-hour", "13:31", false]
    ]);
    for (const controlId of ["regionalDateOrder", "regionalDateSeparator", "regionalMonthDisplay", "regionalAmPmDisplay", "regionalMidnightHour"]) {
        assert.match(card, new RegExp(`<button class="regional-format-trigger" id="${controlId}" type="button"[^>]*role="combobox"[^>]*aria-readonly="true"[^>]*aria-haspopup="listbox"[^>]*aria-expanded="false"[^>]*aria-controls="${controlId}Options"`));
        assert.match(card, new RegExp(`aria-labelledby="${controlId}Label ${controlId}Value"`));
        assert.match(card, new RegExp(`aria-controls="${controlId}Options"`));
    }
    assert.doesNotMatch(card, /regionalClockFormatOption\d+|regionalClockFormatValue/);
    assert.deepEqual([...card.matchAll(/<input\b[^>]*type="([^"]+)"/g)].map(([, type]) => type), ["radio", "radio"]);
    assert.doesNotMatch(card, /<select\b|inputmode=|aria-autocomplete=/);
    assert.match(card, /role="listbox"/);
    assert.match(card, /role="option"/);
    assert.match(clientSource, /page\.querySelectorAll\('\[data-regional-format-picker\]'\)/);
    assert.match(clientSource, /picker\.addEventListener\('pointerdown', \(\) => picker\.classList\.add\('is-pointer-interaction'\)\)/);
    assert.match(clientSource, /regionalFormatPickerStates\.forEach\(state => state && state\.picker\.classList\.remove\('is-pointer-interaction'\)\)/);
    assert.match(clientSource, /const trigger = picker\.querySelector\('\.regional-format-trigger'\)/);
    assert.doesNotMatch(clientSource, /regionalTimeFormatOptions|regionalTimeFormatChoices/);
    assert.match(clientSource, /value\.textContent = choice\.dataset\.value/);
    const keyboardHandler = clientSource.match(/trigger\.addEventListener\('keydown', event => \{([\s\S]*?)\n      \}\);/);
    assert.ok(keyboardHandler, "Regional format triggers should handle keyboard selection.");
    assert.match(keyboardHandler[1], /\['ArrowDown', 'ArrowUp'\]\.includes\(event\.key\)/);
    for (const key of ["Enter", " ", "Home", "End", "Escape", "Tab"]) {
        assert.ok(keyboardHandler[1].includes(`event.key === '${key}'`), `The picker should retain ${key || "Space"} keyboard behavior.`);
    }
    assert.match(keyboardHandler[1], /choose\(choices\[activeIndex\]\)/);
    assert.deepEqual([...card.matchAll(/id="regionalDateOrderOption\d+" role="option" data-value="([^"]+)" aria-selected="(true|false)"/g)].map(([, value, selected]) => [value, selected]), [
        ["DD MM YYYY", "false"],
        ["MM DD YYYY", "false"],
        ["YYYY MM DD", "true"]
    ]);
    assert.match(card, /id="regionalMonthDisplayValue">2021 7 31</);
    assert.deepEqual([...card.matchAll(/id="regionalMonthDisplayOption\d+" role="option" data-value="([^"]+)" aria-selected="(true|false)"/g)].map(([, value, selected]) => [value, selected]), [
        ["2021 7 31", "true"],
        ["2021 07 31", "false"],
        ["2021 Jul 31", "false"],
        ["2021 July 31", "false"]
    ]);
    assert.match(card, /id="regionalDateSeparatorValue">\. Period</);
    assert.deepEqual([...card.matchAll(/id="regionalDateSeparatorOption\d+" role="option" data-value="([^"]+)" aria-selected="(true|false)"/g)].map(([, value, selected]) => [value, selected]), [
        ["• Bullet", "false"],
        ["- Hyphen", "false"],
        [". Period", "true"],
        ["/ Slash", "false"]
    ]);
    assert.match(card, /id="regionalAmPmDisplay" type="button" disabled aria-disabled="true" role="combobox"/);
    assert.match(card, /id="regionalAmPmDisplayValue">Shown</);
    assert.deepEqual([...card.matchAll(/id="regionalAmPmDisplayOption\d+" role="option" data-value="([^"]+)" aria-selected="(true|false)"/g)].map(([, value, selected]) => [value, selected]), [
        ["Shown", "true"],
        ["Invisible", "false"],
        ["Only AM", "false"],
        ["Only PM", "false"]
    ]);
    assert.match(clientSource, /const enabled = regionalClockFormatInputs\.some\(input => input\.checked && input\.value === '12-hour'\)/);
    assert.match(clientSource, /regionalAmPmTrigger\.disabled = !enabled;/);
    assert.match(clientSource, /regionalClockFormatInputs\.forEach\(input => input\.addEventListener\('change', updateRegionalAmPmAvailability\)\)/);
    assert.match(clientSource, /if \(trigger\.disabled\) return;\s*regionalFormatPickerStates\.forEach/);
    assert.match(clientSource, /card\.addEventListener\('click', \(\) => \{\s*if \(trigger\.disabled\) return;/);
    assert.match(clientSource, /trigger\.addEventListener\('keydown', event => \{\s*if \(trigger\.disabled\) return;/);
    assert.match(card, /id="regionalMidnightHourValue">11:59 PM - 0:00 AM</);
    assert.deepEqual([...card.matchAll(/id="regionalMidnightHourOption\d+" role="option" data-value="([^"]+)" aria-selected="(true|false)"/g)].map(([, value, selected]) => [value, selected]), [
        ["11:59 PM - 0:00 AM", "true"],
        ["11:59 PM - 00:00 AM", "false"],
        ["23:59 - 0:00", "false"],
        ["23:59 - 00:00", "false"]
    ]);
    assert.doesNotMatch(clientSource, /regionalDateOrder|regionalDateSeparator|regionalMonthDisplay|regionalMidnightHour/);
});

test("Accessibility follows Preferences and exposes a mobile-ready keyboard shortcuts guide", () => {
    const preferencesTab = pageSource.indexOf('id="tab-preferences"');
    const accessibilityTab = pageSource.indexOf('id="tab-accessibility"');
    const privacyTab = pageSource.indexOf('id="tab-privacy"');
    assert.ok(preferencesTab >= 0 && preferencesTab < accessibilityTab && accessibilityTab < privacyTab);
    assert.match(pageSource, /<button class="setting-tab" id="tab-accessibility" type="button" role="tab" aria-controls="panel-accessibility" aria-selected="false" tabindex="-1">Accessibility<\/button>/);
    assert.match(pageSource, /<section class="settings-panel" id="panel-accessibility" role="tabpanel" aria-labelledby="tab-accessibility" tabindex="0" hidden>\s*<section class="accessibility-shortcut-card"/);
    assert.match(pageSource, /id="accessibilityShortcutsOpen" type="button" aria-haspopup="dialog" aria-controls="accessibilityShortcutsModal" aria-expanded="false">View shortcuts<\/button>/);
    assert.match(pageSource, /id="accessibilityShortcutsModal" aria-hidden="true"/);
    assert.match(pageSource, /data-keys="Shift A"[\s\S]*?Toggle the side menu/);
    assert.match(pageSource, /data-keys="Escape"[\s\S]*?Close the side menu/);
    assert.match(pageSource, /role="img" aria-label="Keyboard visualization"/);
    assert.match(pageSource, /\.accessibility-shortcut-row \{ align-items: stretch; flex-direction: column; gap: 14px; \}/);
    assert.match(pageSource, /\.accessibility-shortcuts-open \{ width: 100%; \}/);
    assert.match(pageSource, /account-accessibility-shortcuts\.js\?v=20261212-accessibility-shortcuts-v1/);
    assert.match(accessibilityShortcutsSource, /openButton\.addEventListener\('click', openModal\)/);
    assert.match(accessibilityShortcutsSource, /event\.key === 'Escape'[\s\S]*?closeModal\(\)/);
    assert.match(accessibilityShortcutsSource, /event\.key !== 'Tab'[\s\S]*?event\.preventDefault\(\)/);
    assert.match(accessibilityShortcutsSource, /key\.classList\.toggle\('is-highlighted', primary\)/);
    assert.match(accessibilityShortcutsSource, /document\.body\.style\.overflow = 'hidden'/);
    assert.match(pageSource, /\['tab-accessibility', '\/accessibility'\]/);
    assert.match(pageSource, /\['\/accessibility', document\.getElementById\('tab-accessibility'\)\]/);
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
    assert.match(pageSource, /\.appearance-choice-title \{[^}]*color: var\(--text\); font-size: \.9rem; font-weight: 500; line-height: normal;/);
    assert.match(pageSource, /\.appearance-choice:has\(input:checked\) \.appearance-choice-title \{ color: var\(--accent\); font-weight: 600; \}/);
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

test("account language text fades out only after dictionary preload and returns after applying the new locale", async () => {
    const start = clientSource.indexOf("    async function applyAccountLanguageLocale(locale, options) {");
    const end = clientSource.indexOf("\n    async function applyAccountLanguagePreferences", start);
    assert.ok(start >= 0 && end > start);
    const declaration = clientSource.slice(start, end);
    const events = [];
    const context = {
        accountLanguagePreferencesLoaded: true,
        accountSettingsShell: {},
        SiteI18n: {
            locale: "en",
            async loadLocale(locale) { events.push(`load:${locale}`); },
            async setLocale(locale, options) { events.push(`apply:${locale}`); return options; }
        },
        async fadeOutAccountLanguageText() { events.push("fade-out"); return true; },
        async fadeInAccountLanguageText() { events.push("fade-in"); }
    };
    vm.runInNewContext(`${declaration}\nthis.run = applyAccountLanguageLocale;`, context);
    const options = { strictLocale: true };
    assert.deepEqual(await context.run("zh-CN", options), options);
    assert.deepEqual(events, ["load:zh-CN", "fade-out", "apply:zh-CN", "fade-in"]);
});

test("a failed dictionary preload leaves visible text untouched and does not apply the locale", async () => {
    const start = clientSource.indexOf("    async function applyAccountLanguageLocale(locale, options) {");
    const end = clientSource.indexOf("\n    async function applyAccountLanguagePreferences", start);
    const declaration = clientSource.slice(start, end);
    const events = [];
    const context = {
        accountLanguagePreferencesLoaded: true,
        accountSettingsShell: {},
        SiteI18n: {
            locale: "en",
            async loadLocale(locale) { events.push(`load:${locale}`); throw new Error("dictionary unavailable"); },
            async setLocale(locale) { events.push(`apply:${locale}`); }
        },
        async fadeOutAccountLanguageText() { events.push("fade-out"); return true; },
        async fadeInAccountLanguageText() { events.push("fade-in"); }
    };
    vm.runInNewContext(`${declaration}\nthis.run = applyAccountLanguageLocale;`, context);
    await assert.rejects(context.run("fr", {}), /dictionary unavailable/);
    assert.deepEqual(events, ["load:fr"]);
});

test("initial account locale application bypasses the language transition", async () => {
    const start = clientSource.indexOf("    async function applyAccountLanguageLocale(locale, options) {");
    const end = clientSource.indexOf("\n    async function applyAccountLanguagePreferences", start);
    const declaration = clientSource.slice(start, end);
    const events = [];
    const context = {
        accountLanguagePreferencesLoaded: false,
        accountSettingsShell: {},
        SiteI18n: {
            locale: "en",
            async loadLocale() { events.push("load"); },
            async setLocale(locale) { events.push(`apply:${locale}`); }
        },
        async fadeOutAccountLanguageText() { events.push("fade-out"); return true; },
        async fadeInAccountLanguageText() { events.push("fade-in"); }
    };
    vm.runInNewContext(`${declaration}\nthis.run = applyAccountLanguageLocale;`, context);
    await context.run("fr", {});
    assert.deepEqual(events, ["apply:fr"]);
});

test("language text is painted at full opacity before the fade-out class is applied", async () => {
    const start = clientSource.indexOf("    async function fadeOutAccountLanguageText() {");
    const end = clientSource.indexOf("\n    async function fadeInAccountLanguageText", start);
    const declaration = clientSource.slice(start, end);
    const events = [];
    const context = {
        accountSettingsShell: { classList: { add() { events.push("hide"); } } },
        wrapAccountLanguageText() { events.push("wrap"); },
        async waitForAccountLanguagePaint() { events.push("paint"); },
        async waitForAccountLanguageFade() { events.push("fade"); }
    };
    vm.runInNewContext(`${declaration}\nthis.run = fadeOutAccountLanguageText;`, context);
    assert.equal(await context.run(), true);
    assert.deepEqual(events, ["wrap", "paint", "hide", "fade"]);
});

test("the language transition paint barrier waits for two animation frames", async () => {
    const start = clientSource.indexOf("    function waitForAccountLanguagePaint() {");
    const end = clientSource.indexOf("\n    async function fadeOutAccountLanguageText", start);
    const declaration = clientSource.slice(start, end);
    const frames = [];
    const events = [];
    const context = {
        window: { requestAnimationFrame(callback) { frames.push(callback); events.push("frame"); } }
    };
    vm.runInNewContext(`${declaration}\nthis.run = waitForAccountLanguagePaint;`, context);
    const waiting = context.run();
    assert.deepEqual(events, ["frame"]);
    frames.shift()();
    await Promise.resolve();
    assert.deepEqual(events, ["frame", "frame"]);
    frames.shift()();
    await waiting;
});
