const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "../..");
const home = fs.readFileSync(path.join(root, "community.html"), "utf8");
const semiRoundedCorner = fs.readFileSync(path.join(root, "resource/template/semi-rounded-corner.html"), "utf8");
const protectedCommunity = fs.readFileSync(path.join(root, "script/render/_protected/community.html"), "utf8");
const emptyCopy = fs.readFileSync(path.join(root, "resource/template/liuyanlin-community-empty.html"), "utf8");
const feedScript = fs.readFileSync(path.join(root, "script/community-home-feed-footer.js"), "utf8");
const avatarPreviewScript = fs.readFileSync(path.join(root, "script/community-avatar-preview.js"), "utf8");
const languagePickerStyles = fs.readFileSync(path.join(root, "script/language-picker.css"), "utf8");
const buttonExample = fs.readFileSync(path.join(root, "resource/template/button.html"), "utf8");
const inlineScripts = [...home.matchAll(/<script>([\s\S]*?)<\/script>/gi)].map(match => match[1]);
const semiRoundedCornerInlineScripts = [...semiRoundedCorner.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1])
    .filter(script => script.trim());

function extractBetween(source, startMarker, endMarker) {
    const start = source.indexOf(startMarker);
    assert.notEqual(start, -1, `missing start marker: ${startMarker}`);
    const end = source.indexOf(endMarker, start);
    assert.notEqual(end, -1, `missing end marker: ${endMarker}`);
    return source.slice(start, end).trim();
}

test("Community homepage retains the existing session validation and sign-in redirect", () => {
    assert.match(home, /community-home-feed-footer\.js\?v=20270102-community-friend-request-empty-state-v1/);
    assert.match(home, /\.community-home-post-action \{[^}]*-webkit-user-select: none; user-select: none;/);
    assert.match(home, /\.community-home-post-action \* \{[^}]*-webkit-user-select: none; user-select: none;/);
    assert.match(home, /fetch\(apiUrl,\s*\{[\s\S]*?credentials: 'include'/);
    assert.match(home, /fetch\(apiUrl,\s*\{[\s\S]*?credentials: 'include'/);
    assert.match(home, /const apiUrl = '\/community-api\/session'/);
    assert.match(home, /const ssoStartUrl = new URL\('\/community\/sso\/start'/);
    assert.match(home, /window\.communityAuthReady = validateSession\(\)/);
    assert.match(home, /window\.communityAuthReady\.catch\(\(\) => \{\}\)/);
    assert.match(home, /failure\.requiresSso = response\.status === 401 \|\| response\.status === 403/);
    assert.match(home, /const maximumExpiryTimerDelayMs = 24 \* 60 \* 60 \* 1000/);
    assert.match(home, /const authenticationProgressShare = 5/);
    for (const page of [home, protectedCommunity]) {
        assert.match(page, /if \(result\.communityRegistered !== true\) \{[\s\S]*?redirectToCommunityConnection\(\);[\s\S]*?return new Promise\(\(\) => \{\}\);[\s\S]*?document\.documentElement\.classList\.remove\('community-auth-pending'\)/);
    }
    assert.match(home, /await window\.communityAuthReady;\s*authenticationPassed = true;/);
    assert.match(home, /catch \(failure\) \{\s*if \(!authenticationPassed\) return;\s*logoAlpha = null;/);
});

test("desktop Community feed sidebar has the requested links, synced identity, and complete locale copy", () => {
    const layout = extractBetween(home, '<div class="community-home-layout">', '<section class="community-tab-page" id="communityFriendTabView"');
    assert.match(layout, /<aside class="community-home-sidebar"[\s\S]*<nav class="community-home-sidebar-nav"/);
    assert.match(layout, /id="communitySidebarProfileLink" href="\/community\/profile\/me" data-community-sidebar-view="me"[\s\S]*id="communitySidebarProfileAvatar"[\s\S]*id="communitySidebarProfileName"/);
    for (const [route, key, icon, label] of [
        ["event", "communitySidebarEvents", "calendar-check", "事件"],
        ["collection", "communitySidebarCollection", "star-fill", "收藏"],
        ["activity", "communitySidebarActivity", "stars", "活动"]
    ]) {
        assert.match(layout, new RegExp(`<a class="community-home-sidebar-link" href="/community\\?tab=${route}" data-community-sidebar-view="${route}"><span class="community-home-sidebar-icon community-home-sidebar-icon-${route}" aria-hidden="true"><\/span><span data-i18n="${key}">${label}<\/span><\/a>`));
        assert.match(home, new RegExp(`\\.community-home-sidebar-icon-${route} \\{[^}]*mask-image: url\\('/resource/icon/bootstrap-icons/${icon}\\.svg'\\);`));
        assert.ok(fs.existsSync(path.join(root, "resource/icon/bootstrap-icons", `${icon}.svg`)), `missing Bootstrap icon asset: ${icon}.svg`);
    }
    assert.match(layout, /<\/div>\s*$/);
    assert.match(home, /\.community-home-sidebar \{ display: none; \}/, "the sidebar stays hidden at mobile widths");
    assert.match(home, /@media \(min-width: 768px\) \{[\s\S]*?\.community-home-sidebar \{[^}]*position: fixed; top: calc\(var\(--community-navbar-height\) \+ 16px\); left: 24px; z-index: 20;[\s\S]*?\.community-home-sidebar-nav \{ display: grid; justify-items: start; align-content: start; gap: 4\.8px; margin: 0; \}[\s\S]*?\.community-home-sidebar-link \{[^}]*gap: 12px;[^}]*width: clamp\(128px, calc\(50vw - 303px\), 360px\); max-width: none;[^}]*margin-left: -10px;[^}]*padding: 8px 12px 8px 10px;/,
        "desktop sidebar hit areas should keep the user-tuned zoom spacing formula");
    for (const browserZoom of [1.5, 1.75, 2]) {
        const viewportWidth = 1920 / browserZoom;
        const sidebarWidth = Math.max(128, Math.min(360, viewportWidth / 2 - 303));
        const feedWidth = Math.min(760, viewportWidth - 58 - 2 * sidebarWidth);
        const feedLeft = (viewportWidth - feedWidth) / 2;
        const sidebarHitRight = 14 + sidebarWidth;
        assert.ok(sidebarHitRight <= feedLeft - 15,
            `at ${browserZoom * 100}% zoom, sidebar hit area should leave a gap before the feed`);
        assert.ok(Math.abs(feedLeft + feedWidth / 2 - viewportWidth / 2) < 0.001,
            `at ${browserZoom * 100}% zoom, the desktop feed should remain centered`);
    }
    assert.match(home, /\.community-home-sidebar-link \{[^}]*gap: 12px;[^}]*font-size: 1\.128rem;/,
        "desktop shortcut labels and icon spacing should be 20% larger");
    assert.match(home, /\.community-home-sidebar-icon \{[^}]*width: 21\.6px; height: 21\.6px;/,
        "desktop shortcut icons should be 20% larger");
    assert.match(home, /\.community-home-sidebar-avatar \{ width: 42px; height: 42px; font-size: \.9rem; transform: scale\(1\.2\); \}/,
        "the profile avatar should scale visually without changing the hit area layout size");
    assert.match(home, /\.community-home-layout\[data-community-sidebar-view\] > :not\(\.community-home-sidebar\) \{ display: none !important; \}/,
        "sidebar destinations should clear the main content area while keeping the sidebar visible");
    assert.match(home, /\.community-home-sidebar-link\[aria-current="page"\] \{ color: #d96f16; background: rgba\(217, 111, 22, \.12\); \}/,
        "the selected sidebar destination should be highlighted in orange");
    assert.match(home, /\.community-home-sidebar-link:active \{ transform: translate\(1px, 1px\); filter: brightness\(\.5\); \}/,
        "all sidebar options should dim to 50% brightness while pressed");
    assert.match(home, /@media \(min-width: 768px\) \{[\s\S]*?\.community-home-layout \{ --community-home-sidebar-clearance: clamp\(256px, calc\(100vw - 606px\), 720px\); position: relative; top: -8px; display: block; width: 100%; margin: 0 auto; \}[\s\S]*?\.community-home-page \{ width: min\(760px, calc\(100% - 58px - var\(--community-home-sidebar-clearance\)\)\); margin: 0 auto; transform: none; \}/,
        "desktop centers the feed in the viewport while the fixed sidebar remains outside the flow");
    assert.match(feedScript, /function handleCommunitySidebarNavigation\(event\) \{[\s\S]*?communityView: 'sidebar',[\s\S]*?syncCommunityRouteWithLocation\(\)/,
        "sidebar navigation should stay inside the Community SPA instead of requesting missing static pages");
    assert.match(feedScript, /function handleCommunitySidebarNavigation\(event\) \{[\s\S]*?event\.preventDefault\(\);[\s\S]*?if \(view === 'me'\) \{[\s\S]*?history\.pushState\(stateForNewScrollEntry\([\s\S]*?resolveOwnProfileRoute\(currentViewer\)/,
        "the Me shortcut should be intercepted and routed to the self profile without a document reload");
    assert.match(feedScript, /\['event', 'collection', 'activity'\]\.includes\(requestedTab\)\) return 'sidebar'/,
        "event, collection, and activity query routes should restore their blank sidebar views");
    assert.doesNotMatch(feedScript, /searchParams\.get\('shortcut'\)/,
        "the removed shortcut query route must not remain as a legacy alias");
    assert.doesNotMatch(home, /\.community-home-layout \{[^}]*transform:/,
        "the desktop layout must not create a transformed containing block around fixed modals");
    assert.match(languagePickerStyles, /\.language-modal \{ position: fixed; inset: 0;/,
        "the composer modal remains anchored to the viewport");
    assert.match(feedScript, /const communityDialogElements = \[composerModal, visibilityConfirmationModal, deleteConfirmationModal\]/);
    assert.match(feedScript, /function mountCommunityDialogs\(\) \{[\s\S]*?document\.body\.append\(element\)/,
        "Community dialogs are mounted at the document root so their backdrop spans the viewport");
    assert.doesNotMatch(home, /html\.community-post-dialog-open #mainContent/,
        "the dialog backdrop must not be trapped inside the main-content stacking layer");
    assert.match(home, /\.community-home-page \{ --community-home-divider-color: #e8edf1; display: grid; grid-template-columns: minmax\(0, 1fr\); gap: 18px; box-sizing: border-box; width: min\(100%, 760px\);/,
        "the original mobile feed sizing remains the default");
    assert.match(feedScript, /const sidebarProfileAvatar = document\.getElementById\('communitySidebarProfileAvatar'\)/);
    assert.match(feedScript, /const sidebarProfileName = document\.getElementById\('communitySidebarProfileName'\)/);
    assert.match(feedScript, /const displayName = nickname \|\| handle \|\| translate\('communitySidebarMe'\)/);
    assert.match(feedScript, /setAvatar\(sidebarProfileAvatar, displayName, currentViewer\.avatarUrl/);
    assert.match(feedScript, /sidebarProfileName\.textContent = displayName/);
    const blankClickGuard = feedScript.slice(feedScript.indexOf("const suppressRepeatedClickSelection = event =>"), feedScript.indexOf("mainContent?.addEventListener('click', handlePostContentNavigation"));
    assert.match(blankClickGuard, /event\.button !== 0 \|\| event\.detail < 2/);
    assert.match(blankClickGuard, /mainContent\?\.addEventListener\('mousedown', suppressRepeatedClickSelection, true\)/);
    assert.match(blankClickGuard, /mainContent\?\.addEventListener\('mouseup', suppressRepeatedClickSelection, true\)/);
    assert.match(blankClickGuard, /mainContent\?\.addEventListener\('dblclick', suppressRepeatedClickSelection, true\)/);
    assert.match(blankClickGuard, /if \(event\.button !== 0 \|\| event\.detail < 2\) return/,
        "the initial press is never cancelled, so ordinary press-and-drag text selection remains available");
    assert.match(blankClickGuard, /a, button, input, textarea, select, \[contenteditable\]:not\(\[contenteditable="false"\]\), \[role="button"\], \[role="textbox"\]/);
    assert.match(blankClickGuard, /event\.preventDefault\(\);\s*window\.getSelection\(\)\?\.removeAllRanges\(\)/);
    assert.doesNotThrow(() => new vm.Script(feedScript));

    const localeFiles = fs.readdirSync(path.join(root, "resource/language")).filter(file => file.endsWith(".json"));
    assert.equal(localeFiles.length, 8, "all eight shipped Community locales should be covered");
    const keys = ["communitySidebarLabel", "communitySidebarMe", "communitySidebarEvents", "communitySidebarCollection", "communitySidebarActivity"];
    for (const file of localeFiles) {
        const locale = JSON.parse(fs.readFileSync(path.join(root, "resource/language", file), "utf8")).community;
        for (const key of keys) assert.equal(typeof locale[key], "string", `${file} should translate ${key}`);
        for (const key of keys) assert.ok(locale[key].trim(), `${file} should not leave ${key} empty`);
    }
});

test("desktop friend options use the 14f10cc vertical layout at the homepage sidebar screen inset", () => {
    const railRule = home.indexOf("#communityFriendTabView::before");
    const navbarRuleStart = home.lastIndexOf("@media (min-width: 768px) and (hover: hover) and (pointer: fine) {", railRule);
    const navbarRuleEnd = home.indexOf("\n        }", navbarRuleStart);
    const desktopFriendRail = home.slice(navbarRuleStart, navbarRuleEnd);
    assert.ok(navbarRuleStart >= 0 && navbarRuleEnd > navbarRuleStart, "desktop fine-pointer media query should be present");
    assert.match(desktopFriendRail, /#communityFriendTabView \{ isolation: isolate; \}/,
        "the desktop friend rail should stay behind the centered friend content");
    assert.match(desktopFriendRail, /#communityFriendTabView::before \{[^}]*position: fixed; z-index: -1; top: var\(--community-navbar-height\); right: auto; bottom: 0; left: 0;[^}]*width: 300px;[^}]*background-color: #ebebeb;/,
        "the desktop friend page should have a fixed navbar-colored rail ending at 300px from the left edge");
    assert.match(home, /\.community-home-sidebar \{ position: fixed; top: calc\(var\(--community-navbar-height\) \+ 16px\); left: 24px;/,
        "the homepage sidebar position is the alignment reference");
    assert.match(home, /\.community-home-sidebar-nav \{ display: grid; justify-items: start; align-content: start; gap: 4\.8px;/,
        "the homepage sidebar spacing is the alignment reference");
    assert.match(desktopFriendRail, /#communityFriendTabView \.community-friend-options \{ position: fixed; top: calc\(var\(--community-navbar-height\) \+ 16px\); left: 14px; display: grid; justify-items: stretch; align-content: start; gap: 4\.8px;[^}]*width: 260px; max-width: 260px;/,
        "the 14f10cc independent vertical layout should use the homepage sidebar's 14px screen inset");
    assert.match(home, /\.community-home-sidebar \{ position: fixed; top: calc\(var\(--community-navbar-height\) \+ 16px\); left: 24px;/,
        "the homepage sidebar is positioned 24px from the screen and its link inset is 10px");
    assert.match(home, /\.community-home-sidebar-link \{[^}]*margin-left: -10px;/,
        "the homepage sidebar links' visible left edge is 14px from the screen");
    assert.match(desktopFriendRail, /#communityFriendTabView \.community-home-button\.community-friend-option-link \{[^}]*width: 260px; max-width: none; height: 48px; min-width: 0; min-height: 48px; gap: 12px;[^}]*\}/,
        "each 14f10cc friend option should remain an independent full-width vertical row");
    assert.match(desktopFriendRail, /#communityFriendTabView \.community-friend-option-label \{[^}]*max-width: none; opacity: 1; transform: none;/,
        "the request and search labels should remain visible in the 14f10cc layout");
    assert.match(home, /<div class="community-friend-heading-row">\s*<span class="community-friend-option-heading" data-i18n="communityFriendOptionLabelFriend">Friend<\/span>\s*<a[^>]*data-community-friend-option="setting"[\s\S]*?gear-fill\.svg[\s\S]*?<\/a>\s*<\/div>\s*<a[^>]*data-community-friend-option="friend"/,
        "the desktop settings control should be structurally inside the Friend title row while the mobile Friend option remains next in the rail");
    assert.match(desktopFriendRail, /#communityFriendTabView \.community-friend-options \[data-community-friend-option="friend"\] \{ display: none !important; \}/,
        "the Friend control should not be clickable or visible on desktop");
    assert.match(desktopFriendRail, /#communityFriendTabView \.community-friend-option-heading \{ display: flex;[^}]*min-height: 48px;/,
        "the desktop Friend label should be rendered as a static heading occupying the first sidebar row");
    assert.match(desktopFriendRail, /#communityFriendTabView \.community-friend-option-heading \{[^}]*width: max-content; min-height: 48px; padding: 8px 0 8px 12px;[^}]*font-size: 1\.35rem;[^}]*-webkit-user-select: text;[^}]*user-select: text;/,
        "the Friend heading should retain its larger font and allow selection while sizing to the translated text");
    assert.match(desktopFriendRail, /#communityFriendTabView \.community-friend-heading-row \{ position: relative; display: flex; align-items: flex-start; box-sizing: border-box; width: 260px; height: 48px; min-height: 48px; \}/,
        "the title row should place the settings icon in flow after the localized title text");
    assert.match(desktopFriendRail, /#communityFriendTabView \.community-friend-heading-row \.community-friend-option-link\[data-community-friend-option="setting"\] \{[^}]*position: relative; top: auto; right: auto;[^}]*width: 28\.8px; min-width: 28\.8px; height: 28\.8px; min-height: 28\.8px; margin: 0;/,
        "the settings button should sit at the upper-right of the final title character and be enlarged by 20 percent");
    assert.match(desktopFriendRail, /#communityFriendTabView \.community-friend-heading-row \.community-friend-option-link\[data-community-friend-option="setting"\] \.community-friend-option-icon \{ flex: 0 0 12px; width: 12px; height: 12px; \}/,
        "the desktop settings gear should be 12px");
    assert.match(desktopFriendRail, /#communityFriendTabView \.community-friend-heading-row \.community-friend-option-link\[data-community-friend-option="setting"\]:hover:not\(:disabled\),[\s\S]*?\[data-community-friend-option="setting"\]\[aria-current="page"\] \{ background: transparent; color: #d96f16; box-shadow: none; \}/,
        "hovering or selecting the desktop settings control should highlight the gear without a circular background or shadow");
    assert.match(desktopFriendRail, /html\.dark-mode #communityFriendTabView \.community-friend-heading-row \.community-friend-option-link\[data-community-friend-option="setting"\]:hover:not\(:disabled\),[\s\S]*?\[data-community-friend-option="setting"\]\[aria-current="page"\] \{ background: transparent; color: #f4a261; box-shadow: none; \}/,
        "dark mode should preserve the orange gear highlight without a circular background");
    assert.match(desktopFriendRail, /#communityFriendTabView \.community-friend-heading-row \.community-friend-option-link\[data-community-friend-option="setting"\]:active:not\(:disabled\),[\s\S]*?\.is-touch-pressed:not\(:disabled\) \{ transform: translate\(2px, 2px\); filter: none; \}/,
        "pressing the desktop settings control should move it down and right by 2px without scaling inward");
    assert.match(desktopFriendRail, /#communityFriendTabView \.community-friend-heading-row \.community-friend-option-link\[data-community-friend-option="setting"\] \.community-friend-option-label \{ display: none; \}/,
        "the desktop settings button should display only its gear icon");
    assert.match(feedScript, /target\?\.closest\('\.community-friend-option-heading, a, button,/,
        "double-click word selection should be allowed on the Friend heading");
    assert.match(home, /\.community-friend-heading-row \{ display: contents; \}[\s\S]*?\.community-friend-heading-row \.community-friend-option-link\[data-community-friend-option="setting"\] \{ order: 4; \}/,
        "the nested settings link should retain its original last position in the mobile flex rail");
    assert.match(desktopFriendRail, /html\.dark-mode #communityFriendTabView \.community-friend-option-heading \{ color: #e2eaf0; \}/,
        "the static heading should remain readable in dark mode");
    assert.match(desktopFriendRail, /#communityFriendTabView #communityFriendListPanel:not\(\[hidden\]\) \{ position: fixed; z-index: 20; top: calc\(var\(--community-navbar-height\) \+ 180px\); left: 14px; box-sizing: border-box; width: 260px; max-height: max\(120px, calc\(100dvh - var\(--community-navbar-height\) - 198px\)\); margin: 0; overflow-x: hidden; overflow-y: auto;/,
        "the active friend list should appear directly below the remaining option rows and scroll within the rail");
    assert.match(feedScript, /return \[mainContent, communityFriendListPanel, document\.scrollingElement\]\.some\(scroller =>/,
        "friend-list panel elastic overscroll should be tracked alongside existing scroll surfaces");
    assert.match(feedScript, /communityFriendListPanel\?\.addEventListener\('scroll', updateCommunityFriendAlphabetHeight/);
    assert.match(feedScript, /communityFriendListPanel\?\.addEventListener\('scroll', updateCommunityFriendActiveLetter/);
    assert.match(feedScript, /communityFriendListPanel\?\.addEventListener\('scrollend', updateCommunityFriendActiveLetter/);
    assert.match(desktopFriendRail, /#mainContent:has\(#communityFriendTabView:not\(\[hidden\]\)\) \.community-home-sidebar \{ display: none; \}/,
        "the community's left-side shortcuts should be hidden on the desktop friend tab");
    assert.match(desktopFriendRail, /html\.dark-mode #communityFriendTabView::before \{[^}]*background-color: #243545;/,
        "the friend rail should match the navbar in dark mode");
    assert.match(home, /\.community-friend-options \{ position: absolute;[^}]*display: flex;/,
        "the original friend option layout remains the default outside the desktop rail override");
    assert.match(home, /@media \(max-width: 600px\) \{ #communityFriendTabView \.community-friend-options \{ top: 8px; \} \}/,
        "the mobile friend option positioning remains unchanged");
});

test("the resource empty-shell debug copy does not require the root Community session", () => {
    assert.doesNotMatch(emptyCopy, /community-api\/session|communityAuthReady|community-auth-pending|specialgo\.html\?next=%2Fcommunity/);
    assert.match(emptyCopy, /const contentProgressStart = logoProgressShare/);
    assert.match(emptyCopy, /let value = 0/);
    assert.match(home, /const apiUrl = '\/community-api\/session'/, "the root Community entry remains protected");
});

test("homepage loader markup, shared navbar markup, and loader styles match protected Community", () => {
    const loaderStart = '<div class="loading-screen" id="loadingScreen">';
    const mainStart = '<main id="mainContent"';
    const navStart = '<nav class="navbar" id="navbar"';
    const runtimeStart = "(function () {\n            'use strict';\n            const themeLogoImages = Array.from(document.querySelectorAll('[data-community-light-src]'));";
    const styleStart = '<style>';
    const contentBoxStart = '.content-box {';
    const homeLoaderMarkup = extractBetween(home, loaderStart, mainStart);
    const protectedLoaderMarkup = extractBetween(protectedCommunity, loaderStart, mainStart);
    const homeNavbar = extractBetween(home, navStart, '</nav>');
    const protectedNavbar = extractBetween(protectedCommunity, navStart, '</nav>');
    const homeFirstStyle = extractBetween(home, styleStart, '</style>');
    const protectedFirstStyle = extractBetween(protectedCommunity, styleStart, contentBoxStart);
    const homeLoaderRuntime = extractBetween(home, runtimeStart, '</script>');
    const protectedLoaderRuntime = extractBetween(protectedCommunity, runtimeStart, '</script>');
    const homeNavbarWithoutDisplayOnlySearch = homeNavbar.replace(
        /<div class="community-navbar-brand-group">\s*(<a href="\/community" id="communityLogoLink"[\s\S]*?<\/a>)\s*<input class="community-navbar-search-input"[^>]*>\s*<\/div>/,
        "$1"
    );

    assert.equal(homeLoaderMarkup, protectedLoaderMarkup);
    assert.equal(homeNavbarWithoutDisplayOnlySearch, protectedNavbar);
    const normalizeStyle = style => style.slice(style.indexOf(">") + 1).replace(/<\/style>$/, "").replace(/^[ \t]*\.main-project-lower-divider \{ right: -30px; left: -30px; \}[ \t]*$/gm, "").replace(/\n[ \t]*html\.dark-mode,\n[ \t]*html\.dark-mode body \{ background: #07121C; \}(?=\n)/g, "").replace(/\n{3,}/g, "\n\n").trim();
    assert.equal(normalizeStyle(homeFirstStyle), normalizeStyle(protectedFirstStyle));
    const normalizeLoaderRuntime = runtime => runtime
        .replace(/script\/i18n\.js\?v=(?:20261213-dynamic-html-lang-v2|20261215-community-language-pack-v1|20261215-community-hide-post-v1|20261215-community-hide-confirm-v1|20261215-community-delete-confirm-v1|20261217-community-post-detail-singular-v1|20261217-community-post-detail-header-v1|20261220-community-isolated-locale-v1|20261221-community-push-setup-v1)/g, "script/i18n.js?v=<language-pack-version>")
        .replace(/window\.requestAnimationFrame\(\(\) => \{\s*window\.syncCommunityDescriptionToggle\?\.\(\);\s*window\.setTimeout\(\(\) => window\.syncCommunityDescriptionToggle\?\.\(\), 120\);\s*\}\);\s*if \(document\.fonts && document\.fonts\.ready\) \{\s*document\.fonts\.ready\.then\(\(\) => window\.syncCommunityDescriptionToggle\?\.\(\)\);\s*\}/, "")
        .replace(/\s*window\.syncCommunityDescriptionToggle\?\.\(\);/g, "")
        .replace(/\n[ \t]+(?=\n)/g, "\n")
        .trim();
    assert.equal(normalizeLoaderRuntime(homeLoaderRuntime), normalizeLoaderRuntime(protectedLoaderRuntime));
    assert.match(home, /id="loadingLogo"/);
    assert.match(home, /id="loadingTexts"/);
    assert.match(home, /id="loadingProgress"/);
    assert.match(home, /id="communityPortalClip"/);
    assert.match(home, /if \(pageScrollTop > 0 \|\| contentScrollTop > 0\) \{[\s\S]*?return;\s*\}\s*\n\s*const currentUrl = new URL\(window\.location\.href\);/);
    assert.match(home, /if \(typeof window\.communityReturnFromProfile === 'function'\) window\.communityReturnFromProfile\(\);\s*else window\.location\.assign\('\/community\?tab=feed'\);/);
    assert.match(home, /const isFeedHome = currentUrl\.pathname === '\/community'[\s\S]*?if \(!isFeedHome\) \{[\s\S]*?window\.history\.back\(\);[\s\S]*?const feedLink = document\.querySelector\('\.community-home-bottom-nav-item\[data-community-tab="feed"\]'\);\s*if \(feedLink\) feedLink\.click\(\);/);
    assert.match(home, /@keyframes community-loader-zoom/);
});

test("homepage provides a localized composer and unframed community feed", () => {
    assert.match(home, /<base href="\/">/);
    assert.match(home, /<aside class="community-friend-request-toast" id="communityFriendRequestToast" role="status" aria-live="polite" aria-hidden="true" hidden inert>[\s\S]*data-i18n="communityFriendRequestToast"[\s\S]*id="communityFriendRequestToastUndo"[^>]*data-i18n="communityFriendRequestUndo">Undo<\/button>[\s\S]*id="communityFriendRequestToastClose"[^>]*><img src="\/resource\/icon\/bootstrap-icons\/x\.svg"/);
    assert.match(home, /\.community-friend-request-toast \{ position: fixed; z-index: 10030; top: calc\(env\(safe-area-inset-top, 0px\) \+ 24px\); right: max\(48px,/);
    assert.match(home, /transform: translateX\(calc\(100% \+ 32px\)\); touch-action: none; transition: transform \.32s cubic-bezier/);
    assert.match(home, /background-position: right top; background-repeat: no-repeat; background-size: 0% 100%/);
    assert.match(home, /--friend-request-toast-progress: rgba\(233,130,50,\.16\)/);
    assert.match(home, /html\.dark-mode \.community-friend-request-toast \{ --friend-request-toast-progress: rgba\(255,209,173,\.18\);/);
    assert.match(home, /\.community-friend-request-toast\.is-visible \{[^}]*animation: community-friend-request-toast-progress var\(--friend-request-toast-duration, 5000ms\) linear forwards;/);
    assert.match(home, /\.community-friend-request-toast\.is-visible\.is-paused \{ animation-play-state: paused; \}/);
    assert.match(home, /\.community-friend-request-toast\.is-visible\.is-swiping \{[^}]*transform: translateX\(var\(--friend-request-toast-drag-x, 0px\)\); \}/);
    assert.match(home, /@keyframes community-friend-request-toast-progress \{ to \{ background-size: 100% 100%; \} \}/);
    assert.match(feedScript, /friendRequestToast\.animate\(\[\s*\{ opacity: 0, transform: 'translateX\(calc\(100% \+ 32px\)\)' \},\s*\{ opacity: 1, transform: 'translateX\(0\)' \}/);
    assert.match(feedScript, /setFriendRequestToastInlineStyle\('--friend-request-toast-drag-x', `\$\{deltaX\}px`/);
    assert.match(feedScript, /pauseAndResetFriendRequestToastCountdown\(schedule\)/);
    assert.match(home, /<main id="mainContent" inert aria-busy="true">[\s\S]*id="communityPostForm"[\s\S]*id="communityPosts"[\s\S]*<\/main>/);
    assert.match(home, /<section class="community-home-composer" aria-labelledby="communityComposeHeading">/);
    assert.doesNotMatch(home, /<section class="community-home-panel" aria-labelledby="communityComposeHeading">/);
    assert.match(home, /@media \(min-width: 768px\) \{[\s\S]*?\.community-home-composer \{ padding: 18px 20px; border: 1px solid #e1e7ec; border-radius: 18px; background: #fff; box-shadow: 0 5px 18px rgba\(30,48,60,\.045\); \}[\s\S]*?\.community-home-compose-avatar \{ width: 52px; height: 52px; \}[\s\S]*?\.community-home-button-secondary\.community-home-compose-trigger \{ min-height: 48px; padding-inline: 18px; font-size: \.94rem; \}/,
        "desktop composer should be slightly larger and enclosed in a rounded card");
    assert.match(home, /@media \(min-width: 768px\) \{\s*\.community-home-layout \{ --community-home-sidebar-clearance: clamp\(256px, calc\(100vw - 606px\), 720px\); position: relative; top: -8px; display: block;/,
        "the desktop centered feed retains its shared upward offset");
    assert.match(home, /html\.dark-mode \.community-home-composer \{ border-color: #2a4051; background: #102638;/);
    assert.match(home, /<\/section>\s*<hr class="community-home-divider" aria-hidden="true">\s*<section class="community-home-feed"/);
    assert.match(home, /#mainContent \{ justify-content: center; overflow-x: hidden; \}/);
    assert.match(home, /\.community-home-page \{[^}]*grid-template-columns: minmax\(0, 1fr\);[^}]*min-width: 0;/);
    assert.match(home, /\.community-home-page \{ --community-home-divider-color: #e8edf1;/);
    assert.match(home, /html\.dark-mode \.community-home-page \{ --community-home-divider-color: #193246;/);
    assert.match(home, /\.community-home-divider \{ position: relative; width: 100%; height: 1px; margin: 0; overflow: visible; border: 0; background: transparent; \}/);
    assert.match(home, /\.community-home-divider::before \{ position: absolute; inset: -\.5px calc\(50% - 50vw\); border-radius: 999px; background: var\(--community-home-divider-color\); content: ''; pointer-events: none; \}/,
        "the existing viewport-wide divider should remain on mobile");
    assert.match(home, /@media \(min-width: 768px\) \{[\s\S]*?\.community-home-divider::before \{ display: none; \}/,
        "the viewport-wide divider should be hidden on desktop only");
    assert.match(home, /\.community-home-posts \{ display: grid; gap: 30px; min-width: 0; \}/);
    assert.match(home, /\.community-home-post \{ --community-home-post-content-offset: calc\(38px \+ 11px\); box-sizing: border-box; width: 100%; min-width: 0;/);
    assert.match(home, /\.community-home-post \{[^}]*padding: 0; border: 0; border-radius: 0; background: transparent; \}/);
    assert.match(home, /@media \(min-width: 768px\) \{[\s\S]*?\.community-home-posts \{ gap: 12px; \}[\s\S]*?\.community-home-post \{ padding: 18px 20px; border: 1px solid #e1e7ec; border-radius: 18px; background: #fff; box-shadow: 0 5px 18px rgba\(30,48,60,\.045\); \}/,
        "desktop feed posts should use separate rounded cards");
    assert.match(home, /@media \(min-width: 768px\) \{[\s\S]*?\.community-home-post \{ --community-home-post-content-offset: calc\(44px \+ 13px\); \}[\s\S]*?\.community-home-post \.community-home-avatar \{ width: 44px; height: 44px; \}[\s\S]*?\.community-home-post-author \{ font-size: 1\.104rem; \}[\s\S]*?\.community-home-post-content \{ font-size: 1\.104rem; \}/,
        "desktop post non-control content should be enlarged by about 15 percent with avatar alignment preserved");
    assert.match(home, /html\.dark-mode \.community-home-post \{ border-color: #2a4051; background: #102638;/);
    assert.match(home, /\.community-home-post-header \{ position: relative;[^}]*padding-bottom: 6px; \}/);
    assert.match(home, /\.community-home-post-header::after \{ position: absolute; right: 0; bottom: -\.5px; left: 0; height: 2px; border-radius: 999px; background: var\(--community-home-divider-color\); content: ''; pointer-events: none; \}/);
    assert.match(home, /@media \(min-width: 768px\) \{[\s\S]*?\.community-home-post-header::after \{ right: -20px; left: -20px; \}/,
        "the desktop header divider should extend across the card's inner padding");
    assert.match(home, /\.community-home-post-avatar-link \{[^}]*background: transparent;[^}]*-webkit-tap-highlight-color: transparent;/);
    assert.match(home, /\.community-home-post-avatar-link:active \{ transform: translate\(2px, 2px\); filter: brightness\(\.5\); background: transparent; \}/);
    assert.match(home, /#mainContent\.community-profile-view \{ justify-content: flex-start; padding: var\(--community-navbar-height\) 0 0; \}/);
    assert.match(home, /\.community-profile-layout \{ display: flex; flex: 0 0 100%; flex-direction: column; align-items: stretch;/);
    assert.match(home, /\.community-profile-cover \{[^}]*height: 160px; min-height: 160px;[^}]*-webkit-mask-image: radial-gradient\(circle 38px at 52px calc\(100% \+ 20px\), transparent 0 37px, #000 38px\); mask-image: radial-gradient\(circle 38px at 52px calc\(100% \+ 20px\), transparent 0 37px, #000 38px\); \}/);
    assert.match(home, /\.community-profile-cover::after \{ position: absolute; right: 0; bottom: 0; left: 0; height: 1px; background: #d2dbe1; content: '';/);
    assert.match(home, /\.community-profile-avatar-row \{ position: relative; z-index: 1; display: flex; align-items: center; gap: 16px; box-sizing: border-box; margin-top: -12px; padding: 0 20px; \}/);
    assert.match(home, /\.community-profile-avatar-row::before \{ position: absolute; z-index: 2; top: -6px; right: 0; left: 0; height: 18px; background: radial-gradient\(circle 38px at 52px 38px, transparent 0 37px, #d2dbe1 37px 38px, transparent 38px\);/);
    assert.match(home, /html\.dark-mode \.community-profile-avatar-row::before \{ background: radial-gradient\(circle 38px at 52px 38px, transparent 0 37px, #344958 37px 38px, transparent 38px\); \}/);
    assert.match(home, /\.community-profile-avatar \{ width: 64px; height: 64px; font-size: 1\.2rem; \}/);
    assert.match(home, /\.community-profile-avatar-trigger \{[^}]*width: 64px; height: 64px;/);
    assert.match(home, /\.community-profile-name \{[^}]*font-size: 1\.05rem; font-weight: 600;[^}]*transform: translateY\(3px\);/);
    assert.match(home, /\.community-profile-username \{[^}]*font-size: \.875rem; font-weight: 400;/);
    assert.match(home, /\.community-profile-identity \{[^}]*transform: translateY\(3px\);/);
    assert.match(home, /\.community-profile-description \{[^}]*margin: 16px 20px 0;/);
    assert.match(home, /html\.dark-mode \.community-profile-description \{[^}]*color:/);
    assert.match(home, /\.community-profile-posts-divider::before \{[^}]*background: var\(--community-home-divider-color\);/);
    assert.match(home, /\.community-profile-example-actions \{[^}]*justify-content: flex-end; gap: 16px;[^}]*width: 100%; padding: 0 22px 0 12px;/);
    assert.match(home, /\.community-profile-example-icon \{[^}]*background-color: currentColor;[^}]*mask-size: contain;/);
    assert.match(home, /\.community-home-button\.community-profile-example-button \{[^}]*width: 42px; height: 42px;[^}]*border-radius: 50%;[^}]*background-color 0s, border-color 0s, color 0s/);
    assert.match(home, /html\.dark-mode \.community-home-button\.community-profile-example-button:active[^}]*transition-duration: \.4s, \.4s, 0s, 0s, 0s;/);
    assert.match(feedScript, /const exampleTabs = \[\s*\{ tag: 'feed', icon: 'card-heading'/);
    assert.match(feedScript, /icon\.style\.maskImage = iconMask/);
    assert.match(home, /\.community-profile-avatar-trigger:active \.community-profile-avatar \{ transform: translate\(2px, 2px\); filter: brightness\(\.5\); \}/);
    assert.doesNotMatch(home, /\.community-profile-avatar-trigger(?::hover|:focus-visible)/);
    assert.match(home, /\.account-avatar-preview-dialog\[open\] \{ display: grid; animation: account-avatar-preview-fade-in/);
    assert.match(home, /id="communityAvatarPreviewDialog"/);
    assert.match(home, /community-avatar-preview\.js\?v=20261218-avatar-preview-v2/);
    assert.match(home, /\.account-avatar-preview-close:focus-visible \{ outline: 3px solid #fff; outline-offset: 3px; \}/);
    assert.match(home, /\.account-avatar-preview-close:hover \{ transform: scale\(1\.12\); border-color: #FF9966; background: #FFE4C4; color: #E67E22;/);
    assert.match(home, /\.account-avatar-preview-close:active \{ transform: scale\(1\.08\); border-color: #FF9C5A; background: #FFC38D; color: #E67E22;/);
    assert.match(home, /@media \(max-width: 600px\) \{ #mainContent\.community-profile-view \{ padding: 0; \} \}/);
    assert.match(home, /html\.dark-mode \.community-profile-cover::after \{ background: #344958; \}/);
    assert.match(home, /\.community-profile-avatar-trigger \{[^}]*box-shadow: 0 0 0 6px #f5f7f9;/);
    assert.match(home, /html\.dark-mode \.community-profile-avatar-trigger \{ box-shadow: 0 0 0 6px #0C1F30; \}/);
    assert.match(home, /\.community-home-post-content \{ position: relative; margin: 5px 0 0 var\(--community-home-post-content-offset\); padding-bottom: 9px;/);
    assert.match(home, /\.community-home-post-content:not\(\.community-home-post-open\)::after \{[^}]*height: 2px; border-radius: 999px; background: var\(--community-home-divider-color\);/);
    assert.match(home, /\.community-home-post-footer \{ position: relative; display: flex; align-items: center; gap: 12px; min-height: 16px; margin-top: 13px;/);
    assert.match(home, /\.community-home-post-footer-secondary-group \{ gap: 18px; \}/);
    assert.match(home, /\.community-home-post-footer-secondary-group \{ gap: 11px; \}/);
    assert.match(home, /\.community-home-post-meta-wrap-dates \.community-home-post-meta-tooltip \{ left: auto; right: 19px; transform: translate\(-4px, -50%\) scale\(\.96\); transform-origin: right center; \}/);
    assert.match(home, /\.community-home-post-meta-wrap-dates \.community-home-post-meta-tooltip::before \{ left: auto; right: -6px; border: 0; border-top: 1px solid rgba\(255,153,102,\.65\); border-right: 1px solid rgba\(255,153,102,\.65\); \}/);
    assert.match(home, /\.community-home-post-footer-meta-stack \{ display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; \}/);
    assert.match(home, /\.community-home-post-footer-icon \{ display: inline-block; flex: 0 0 20px; width: 20px; height: 20px;/);
    assert.match(home, /\.community-home-post-footer-meta-stack \.community-home-post-footer-icon \{ flex-basis: 9px; width: 9px; height: 9px; \}/);
    assert.match(home, /\.community-home-post-footer-divider \{ flex: 0 0 1px; align-self: stretch; min-height: 20px; border-radius: 999px; background: var\(--community-home-divider-color\); \}/);
    assert.match(home, /<nav class="community-home-bottom-nav" aria-label="Community navigation">[\s\S]*href="\/community\?tab=feed" data-community-tab="feed" aria-current="page"[\s\S]*house-fill\.svg[\s\S]*data-i18n="communityNavUpdates"[\s\S]*href="\/community\?tab=friend" data-community-tab="friend"[\s\S]*person-workspace\.svg[\s\S]*data-i18n="communityNavFriends"[\s\S]*href="\/community\?tab=group" data-community-tab="group"[\s\S]*fontawesome\/users\.svg[\s\S]*data-i18n="communityNavGroups"[\s\S]*href="\/community\?tab=search" data-community-tab="search"[\s\S]*search\.svg[\s\S]*data-i18n="communityNavSearch"[\s\S]*<\/nav>/);
    assert.match(home, /\.community-home-page \{[^}]*padding-bottom: 104px;/);
    assert.match(home, /\.community-home-bottom-nav \{ position: fixed;[^}]*bottom: 0;[^}]*env\(safe-area-inset-bottom/);
    assert.match(home, /\.community-home-bottom-nav \{[^}]*background: linear-gradient\(to top,/);
    assert.match(home, /\.community-home-bottom-nav-inner \{[^}]*background: rgba\(255,255,255,\.94\)/);
    assert.match(home, /\.community-home-bottom-nav-inner \{[^}]*padding: 4px 8px;[^}]*border-radius: 999px;/);
    assert.match(home, /\.community-home-bottom-nav-item \{[^}]*min-height: 48px;/);
    assert.match(home, /\.community-home-bottom-nav-item > span\[data-i18n\] \{[^}]*position: absolute;[^}]*clip-path: inset\(50%\);/);
    assert.match(home, /\.community-home-bottom-nav-icon \{[^}]*width: 36px; height: 36px; border-radius: 50%;/);
    assert.match(home, /\.community-home-bottom-nav-icon, \.community-home-bottom-nav-icon img \{[^}]*user-select: none;[^}]*-webkit-touch-callout: none;/);
    assert.match(home, /\.community-home-bottom-nav-icon img \{[^}]*-webkit-user-drag: none;/);
    assert.equal((home.match(/<span class="community-home-bottom-nav-icon" aria-hidden="true"><img[^>]*draggable="false">/g) || []).length, 4);
    assert.match(home, /\.community-home-bottom-nav-item\[aria-current="page"\] \{[^}]*background: transparent;/);
    assert.match(home, /\.community-home-bottom-nav-item\[aria-current="page"\] \.community-home-bottom-nav-icon \{[^}]*background: #e98232;/);
    assert.match(home, /html\.dark-mode \.community-home-bottom-nav \{[^}]*background: linear-gradient\(to top,/);
    assert.match(home, /html\.dark-mode \.community-home-bottom-nav-inner \{[^}]*background: rgba\(12,31,48,\.94\)/);
    assert.match(home, /html\.dark-mode \.community-home-bottom-nav-icon \{[^}]*background: rgba\(169,185,196,\.1\)/);
    assert.match(home, /html\.dark-mode \.community-home-bottom-nav-item\[aria-current="page"\] \.community-home-bottom-nav-icon \{[^}]*background: #d9772b;/);
    assert.match(home, /\.community-home-bottom-nav-item\[aria-current="page"\]/);
    for (const icon of ["house-fill", "person-workspace", "search"]) assert.match(fs.readFileSync(path.join(root, `resource/icon/bootstrap-icons/${icon}.svg`), "utf8"), /<svg/);
    assert.match(fs.readFileSync(path.join(root, "resource/icon/fontawesome/users.svg"), "utf8"), /<svg/);
    for (const [className, filename] of [
        ["like", "hand-thumbs-up"], ["dislike", "hand-thumbs-down"], ["save", "star"], ["comment", "chat-dots"], ["share", "share"],
        ["views", "bar-chart-steps"], ["edited", "pencil"], ["published", "file-earmark-text"]
    ]) {
        assert.match(home, new RegExp(`community-home-post-footer-icon-${className} \\{[^}]*${filename}\\.svg`));
        assert.match(fs.readFileSync(path.join(root, `resource/icon/bootstrap-icons/${filename}.svg`), "utf8"), /<svg/);
    }
    assert.match(home, /\.community-home-post-menu-toggle \{[^}]*width: 32px; height: 32px/);
    assert.match(home, /\.community-home-post-menu-toggle \{[^}]*transition: transform \.12s ease, background-color \.12s ease;/);
    assert.match(home, /\.community-home-post-menu-toggle:active \{ transform: translate\(2px, 2px\); \}/);
    assert.match(home, /\.community-home-post-action:hover:not\(:disabled\) \{ background: transparent; \}/);
    assert.match(home, /\.community-home-post-action:active:not\(:disabled\) \{ background: transparent; transform: translateY\(1px\) scale\(\.96\); \}/);
    assert.match(home, /\.community-home-post-action:disabled \{ color: #a4a4a4; opacity: \.72; cursor: not-allowed; \}/);
    assert.match(home, /\.community-home-post-action\.is-selected:disabled \{ color: #a4a4a4; \}/);
    assert.match(home, /html\.dark-mode \.community-home-post-action:disabled,[\s\S]*?html\.dark-mode \.community-home-post-action\.is-selected:disabled \{ color: #777; \}/);
    assert.match(home, /html\.dark-mode \.community-home-post-action:hover:not\(:disabled\) \{ background: transparent; \}/);
    assert.match(home, /html\.dark-mode \.community-home-post-action:active:not\(:disabled\) \{ background: transparent; \}/);
    assert.match(home, /\.community-home-post-menu-item:hover:not\(:disabled\) \{ background: #ffebd6; border-radius: 999px; \}/);
    assert.match(home, /\.community-home-post-menu-item:active:not\(:disabled\) \{ background: #ffe0b8; border-radius: 999px; transform: translate\(2px, 2px\); \}/);
    assert.match(home, /html\.dark-mode \.community-home-post-menu-item:hover:not\(:disabled\) \{ background: #3a2a1e; \}/);
    assert.match(home, /html\.dark-mode \.community-home-post-menu-item:active:not\(:disabled\) \{ background: #4a3221; \}/);
    assert.match(home, /\.community-home-post-menu \{[^}]*top: 50%; right: calc\(100% \+ 9px\);[^}]*background: #fff7f0;/);
    assert.match(home, /\.community-home-post-menu \{[^}]*transition: opacity \.14s ease, transform \.14s ease, visibility 0s linear \.14s;/);
    assert.match(home, /\.community-home-post-menu\.is-visible \{[^}]*transition: opacity \.14s ease, transform \.14s ease, visibility 0s;/);
    assert.match(home, /\.community-home-post-menu::before \{[^}]*right: -6px;[^}]*border-top: 1px solid rgba\(255,153,102,\.65\);[^}]*border-right: 1px solid rgba\(255,153,102,\.65\);/);
    assert.match(home, /\.community-home-post-menu\.is-visible \{[^}]*visibility: visible;[^}]*pointer-events: auto;/);
    assert.match(home, /\.community-home-post-menu-icon \{[^}]*background-color: currentColor;[^}]*mask-size: contain;/);
    assert.match(home, /\.community-home-post-visibility-icon \{[^}]*eye-slash\.svg/);
    assert.match(home, /\.community-home-post-visibility-icon\.is-unhidden \{[^}]*eye\.svg/);
    assert.match(home, /\.community-home-post-delete-icon \{[^}]*trash3\.svg/);
    assert.match(home, /\.community-home-post-add-friend-icon \{[^}]*person-add\.svg/);
    assert.match(home, /\.community-home-post-add-friend-icon\.is-remove-friend \{[^}]*person-dash\.svg/);
    assert.doesNotMatch(home, /\.community-home-post-delete \{[^}]*color:/);
    assert.match(fs.readFileSync(path.join(root, "resource/icon/bootstrap-icons/trash3.svg"), "utf8"), /class="bi bi-trash3"/);
    assert.match(fs.readFileSync(path.join(root, "resource/icon/bootstrap-icons/person-add.svg"), "utf8"), /class="bi bi-person-add"/);
    assert.match(fs.readFileSync(path.join(root, "resource/icon/bootstrap-icons/person-dash.svg"), "utf8"), /class="bi bi-person-dash"/);
    assert.match(home, /html\.dark-mode \.community-home-post-menu::before \{ border-color: rgba\(255,153,102,\.7\); background: #2d211c; \}/);
    assert.match(home, /<button class="community-home-button community-home-button-secondary community-home-compose-trigger community-home-example-button" id="communityComposeOpen" type="button" aria-haspopup="dialog" aria-controls="communityPostDialog" aria-expanded="false" data-i18n="communityPostPlaceholder">/);
    assert.ok(home.indexOf('id="communityViewerAvatar"') < home.indexOf('id="communityComposeOpen"'), "composer avatar should precede its trigger");
    assert.match(home, /<a class="community-home-avatar community-home-compose-avatar community-home-post-avatar-link" id="communityViewerAvatar" aria-label="Your profile">•<\/a>/);
    assert.match(home, /\.community-home-post-avatar-link \{ position: relative; display: inline-grid;[^}]*place-items: center;/);
    assert.match(home, /\.community-home-compose-row\s*\{\s*display: flex; align-items: center; gap: 12px/);
    assert.match(home, /\.community-home-compose-avatar\s*\{\s*width: 48px; height: 48px;\s*\}/);
    assert.match(home, /\.community-home-compose-avatar\s*\{\s*width: 44px; height: 44px;\s*\}/);
    assert.match(home, /\.community-home-post-name-row \{ display: flex; align-items: baseline; gap: 6px; min-width: 0; \}/);
    assert.match(home, /\.community-home-post-username \{[^}]*font-size: \.6rem; font-weight: 350;[^}]*\}/);
    assert.match(home, /<link rel="stylesheet" href="\/script\/language-picker\.css\?v=/);
    assert.match(home, /<div class="language-modal community-home-post-modal" id="communityPostDialog" aria-hidden="true">/);
    assert.match(home, /<div class="language-modal community-home-post-modal" id="communityHideConfirmDialog" aria-hidden="true">/);
    assert.match(home, /<div class="language-modal community-home-post-modal" id="communityDeleteConfirmDialog" aria-hidden="true">/);
    assert.doesNotMatch(home, /communityCommentsDialog|community-home-comments-modal|community-home-comments-dialog|communityCommentsCount/);
    assert.match(home, /<section class="community-home-post-comments" id="communityPostCommentsSection" aria-labelledby="communityCommentsHeading" hidden>/);
    assert.match(home, /<h3 class="community-home-post-comments-heading" id="communityCommentsHeading" data-i18n="communityPostCommentsHeading">Comments<\/h3>/);
    assert.match(home, /<hr class="community-home-post-comments-divider" aria-hidden="true">/);
    assert.match(home, /id="communityCommentsPanel" role="region" aria-labelledby="communityCommentsHeading"/);
    assert.match(home, /\.community-home-post-comments \{[^}]*position: relative; min-width: 0; margin-top: 30px; \}/);
    assert.match(home, /\.community-home-post-comments-heading \{ position: absolute; bottom: calc\(100% \+ 3px\); left: 50%; transform: translateX\(-50%\);/);
    assert.match(home, /\.community-home-post-comments-divider::before \{ position: absolute; inset: -\.5px calc\(50% - 50vw\);/);
    assert.match(home, /\.community-home-comments-panel \{ display: flex; flex-direction: column; gap: 14px;[^}]*background: transparent;/);
    assert.match(home, /\.community-home-comment-form \{[^}]*border-radius: 16px;[^}]*box-shadow:/);
    assert.match(home, /\.community-home-comment \{ display: flex; align-items: flex-start; gap: 13px/);
    assert.match(home, /id="communityDeleteConfirmHeading" data-i18n="communityDeleteConfirmHeading"/);
    assert.match(home, /id="communityDeleteConfirmDescription" data-i18n="communityDeleteConfirm"/);
    assert.match(home, /id="communityDeleteConfirmSubmit" type="button" data-i18n="communityDeletePost">Delete<\/button>/);
    assert.match(home, /<button class="community-home-confirm-cancel" id="communityDeleteConfirmCancel" type="button" data-i18n="cancel">Cancel<\/button>/);
    assert.match(home, /id="communityHideConfirmHeading" data-i18n="communityHideConfirmHeading"/);
    assert.match(home, /aria-labelledby="communityHideConfirmHeading" aria-describedby="communityHideConfirmDescription"/);
    assert.match(home, /id="communityHideConfirmDescription" data-i18n="communityHideConfirmDescription"/);
    assert.match(home, /id="communityHideConfirmSubmit" type="button" data-i18n="communityHidePost">Hide<\/button>/);
    assert.match(home, /<button class="community-home-confirm-cancel" id="communityHideConfirmCancel" type="button" data-i18n="cancel">Cancel<\/button>/);
    assert.match(home, /\.community-home-hide-confirm-actions \{ display: flex; justify-content: flex-end;/);
    assert.match(home, /\.community-home-hide-confirm-dialog \{ height: auto; \}/);
    assert.match(home, /\.community-home-hide-confirm-dialog > \.community-home-hide-confirm-description,\s*\.community-home-hide-confirm-dialog > \.community-home-hide-confirm-actions,\s*\.community-home-hide-confirm-dialog > \.community-home-dialog-status \{ padding-inline: 1\.35rem; \}/);
    assert.match(home, /\.community-home-hide-confirm-dialog > \.community-home-hide-confirm-description \{ padding-top: 8px; \}/);
    assert.match(home, /\.community-home-hide-confirm-dialog > \.community-home-hide-confirm-actions \{ padding-bottom: 15px; \}/);
    assert.match(home, /\.community-home-confirm-cancel \{[^}]*border: 0;[^}]*background: transparent;/);
    assert.match(home, /\.community-home-confirm-cancel:hover:not\(:disabled\) \{ color: #bd5c0d; \}/);
    assert.doesNotMatch(home, /\.community-home-confirm-cancel:hover:not\(:disabled\) \{[^}]*text-decoration:\s*underline/);
    assert.match(home, /\.community-home-confirm-cancel:focus-visible \{ outline: 2px solid/);
    const composerDialog = extractBetween(home, '<section class="language-dialog community-home-post-dialog"', '</section>');
    const composerModal = home.slice(home.indexOf('id="communityPostDialog"'), home.indexOf('id="communityHideConfirmDialog"'));
    assert.match(composerDialog, /role="dialog" aria-modal="true"/);
    assert.match(composerDialog, /id="communityPostContent"[\s\S]*id="communityPostSubmit"/);
    assert.doesNotMatch(composerDialog, /communityPostCounter|community-home-counter|aria-describedby="communityPostCounter"/);
    const composerCardEnd = composerModal.indexOf('</section>');
    const composerToolsStart = composerModal.indexOf('<div class="community-home-composer-tools"');
    assert.ok(composerCardEnd >= 0 && composerToolsStart > composerCardEnd, 'composer tools should sit outside and below the share dialog card');
    assert.match(composerModal, /<div class="community-home-composer-tools" aria-hidden="true">\s*<img src="\/resource\/icon\/bootstrap-icons\/people\.svg" alt="">\s*<img src="\/resource\/icon\/bootstrap-icons\/image\.svg" alt="">\s*<img src="\/resource\/icon\/bootstrap-icons\/geo-alt\.svg" alt="">\s*<img src="\/resource\/icon\/bootstrap-icons\/calendar-plus\.svg" alt="">\s*<\/div>/);
    assert.match(home, /\.community-home-post-modal \{[^}]*gap: 16px;[^}]*overflow-y: auto;/);
    assert.match(home, /\.community-home-post-modal \{[^}]*z-index: 9502;/);
    assert.match(home, /\.community-home-composer-tools \{[^}]*width: min\(440px, 100%\);[^}]*height: 43px;[^}]*border-radius: 999px;/);
    assert.match(home, /\.community-home-composer-tools img \{[^}]*width: 23px; height: 23px;/);
    assert.match(home, /\.community-home-composer-tools \{[^}]*transform: translateY\(-18px\) scale\(\.985\);[^}]*transition: transform \.2s ease;/);
    assert.match(home, /\.community-home-post-modal\.open \.community-home-composer-tools \{ transform: translateY\(calc\(-30px - var\(--language-dialog-lift, 0px\)\)\) scale\(1\); \}/);
    assert.match(home, /@media \(max-height: 420px\) \{\s*\.community-home-post-modal\.open \.community-home-composer-tools \{ transform: translateY\(calc\(-8px - var\(--language-dialog-lift, 0px\)\)\) scale\(1\); \}/);
    assert.match(home, /\.community-home-composer-footer \{ display: flex; align-items: center; justify-content: flex-end;/);
    assert.match(composerDialog, /id="communityPostDialogStatus" role="status" aria-live="polite" hidden/);
    assert.match(composerDialog, /class="language-header"/);
    assert.match(composerDialog, /class="language-close" id="communityComposeClose"[^>]*data-i18n-aria-label="cancel">&times;<\/button>/);
    assert.match(composerDialog, /<button class="community-home-button community-home-example-button" id="communityPostSubmit" type="submit"/);
    assert.match(home, /id="communityPostSubmit" type="submit" data-i18n="communityPostAction">Post<\/button>/);
    assert.match(home, /\.community-home-button\.community-home-example-button,\s*\.community-home-button\.community-home-button-secondary\.community-home-compose-trigger \{\s*border: 2px solid #FFB380; background-color: #FFDAB9; color: #E67E22;/);
    assert.match(home, /\.community-notification-accept:active:not\(:disabled\), \.community-notification-reject:active:not\(:disabled\) \{ transform: translateY\(1px\) scale\(\.985\); border-color: #ff9c5a; background: #ffc38d; color: #e67e22; box-shadow: 0 2px 6px rgba\(255,218,185,\.5\); \}/);
    assert.match(home, /html\.dark-mode \.community-notification-accept:active:not\(:disabled\) \{ border-color: #ff8142; background: #ffcf97; color: #e67e22; box-shadow: 0 2px 6px rgba\(255,218,185,\.5\); \}/);
    assert.match(home, /html\.dark-mode \.community-notification-retry, html\.dark-mode \.community-notification-accept, html\.dark-mode \.community-notification-reject/);
    assert.match(home, /html\.dark-mode \.community-friend-item \{ border-color: #2a4051; background: #11283a;/);
    assert.match(home, /\.community-home-button\.community-home-example-button\.is-posting:disabled \{[^}]*background-color: #b5bbc0;[^}]*opacity: 1;/);
    assert.match(feedScript, /mountCommunityDialogs\(\);\s*bindUiEvents\(\)/,
        "dialogs are portaled before interaction handlers are attached");
    assert.match(buttonExample, /border: 2px solid #FFB380/);
    assert.match(buttonExample, /background-color: #FFDAB9/);
    assert.match(buttonExample, /color: #E67E22/);
    assert.match(languagePickerStyles, /\.language-modal\.open/);
    assert.match(languagePickerStyles, /\.language-modal\.open \.language-dialog/);
    assert.match(languagePickerStyles, /\.language-close/);
    assert.match(home, /id="communityPostContent"/);
    assert.match(home, /id="communityPostSubmit"/);
    assert.match(home, /<section class="community-home-feed" aria-label="Community updates" data-i18n-aria-label="communityUpdatesLabel">/);
    assert.match(home, /<section class="community-home-post-detail" id="communityPostDetail"[^>]*hidden>/);
    assert.match(home, /id="communityPostDetailBack" href="\/community"/);
    assert.match(home, /\.community-home-post-detail-header \{ display: grid; grid-template-columns: minmax\(0, 1fr\) auto minmax\(0, 1fr\); align-items: center;/);
    assert.match(home, /<div class="community-home-post-detail-header">\s*<a class="community-home-post-detail-back" id="communityPostDetailBack" href="\/community" aria-label="Back to posts" data-i18n-aria-label="communityPostDetailBackToFeed">\s*<span class="community-home-post-detail-back-arrow" aria-hidden="true">←<\/span>\s*<\/a>\s*<h2 class="community-home-post-detail-heading" data-i18n="communityPostDetailBack">Post<\/h2>\s*<\/div>/);
    assert.match(home, /\.community-home-post-detail-back \{[^}]*color: #d96f16;[^}]*transition: transform \.12s ease;/);
    assert.match(home, /\.community-home-post-detail-back:hover \{ color: #d96f16; \}/);
    assert.match(home, /\.community-home-post-detail-back:active \{ transform: translate\(2px, 2px\); \}/);
    assert.match(home, /html\.dark-mode \.community-home-post-detail-back,[\s\S]*?html\.dark-mode \.community-home-post-detail-back:hover \{ color: #d96f16; \}/);
    assert.match(home, /\.community-profile-menu-toggle \{[^}]*transform: translateY\(3px\)/);
    assert.match(home, /\.community-profile-menu-toggle img \{ display: block; width: 19px; height: 19px;/);
    assert.match(home, /\.community-profile-menu-toggle:active \{ transform: translate\(2px, 5px\); \}/);
    assert.match(home, /html\.community-post-detail-mode \.community-home-page \{ gap: 0; \}/);
    assert.match(home, /html\.community-post-detail-mode #mainContent \{ padding-top: calc\(var\(--community-navbar-height\) \+ 12px\); \}/);
    assert.match(home, /@media \(max-width: 600px\) \{\s*\.community-home-page \{ gap: 14px;/);
    assert.match(home, /html\.community-post-detail-mode #mainContent \{ padding-top: 12px; \}/);
    assert.match(home, /\.community-home-post-open:focus-visible \{ outline: none; \}/);
    assert.match(home, /\.community-home-post-detail-back:focus-visible \{ outline: none; \}/);
    assert.match(home, /id="communityPostDetailContent"/);
    assert.match(home, /html\.community-post-detail-mode \.community-home-feed \{ display: none !important; \}/);
    assert.doesNotMatch(home, /id="communityFeedHeading"|id="communityPostsRefresh"|id="communityPostsMore"|data-i18n="communityRefreshAction"|data-i18n="communityLoadMoreAction"/);
    assert.doesNotMatch(home, /<section class="community-home-panel" aria-labelledby="communityFeedHeading">/);
    assert.match(home, /id="communityPostsRegistrationLink"/);
    assert.match(home, /script\/community-home-feed-footer\.js/);
    assert.match(home, /community-home-feed-footer\.js\?v=20270102-community-friend-request-empty-state-v1/);
    assert.match(home, /\.community-profile-name-row > \.community-profile-badge-employee-name \{ flex: 0 0 16px; width: 16px; height: 16px; transform: translateY\(3px\); \}/);
    assert.match(home, /\.community-profile-name-row > \.community-profile-badge-employee-name \.community-profile-badge-icon \{ width: 16px; height: 16px; \}/);
    assert.match(home, /\.community-profile-name-row > \.community-profile-badge-employee-name \.community-profile-badge-icon \{ width: 16px; height: 16px; \}/);
    assert.match(home, /\.community-inline-employee-badge \{ flex: 0 0 16px; width: 16px; height: 16px; align-self: center; \}/);
    assert.match(home, /\.community-inline-employee-badge \.community-profile-badge-icon \{ width: 16px; height: 16px; \}/);
    assert.match(home, /\.community-profile-name-row\.has-membership-nickname > \.community-profile-name,[\s\S]*?\.community-home-post-name-row\.has-membership-nickname > \.community-home-post-author,[\s\S]*?\.community-home-comment-meta\.has-membership-nickname > \.community-home-comment-author/);
    assert.match(home, /background-image: linear-gradient\(90deg, #d5a315 0%, #d5a315 33%, #e2b32c 42%, #ff6a00 50%, #e2b32c 58%, #d5a315 67%, #d5a315 100%\); background-size: 300% 100%/);
    assert.match(home, /animation: community-membership-nickname-gradient 4\.7s linear infinite/);
    assert.match(home, /@keyframes community-membership-nickname-gradient \{ 0% \{ background-position: 100% 50%; \} 68\.0851%, 100% \{ background-position: 0% 50%; \} \}/);
    assert.match(home, /@media \(prefers-reduced-motion: reduce\) \{ \.community-profile-name-row\.has-membership-nickname[\s\S]*?animation: none; background-position: 0% 50%;/);
    assert.match(home, /\.community-profile-badge-employee-icon \{ background: linear-gradient\(135deg, #50565d 0%, #9da4aa 48%, #d7dbdf 100%\); \}/);
    assert.match(home, /html\.dark-mode \.community-profile-badge-employee-icon \{ background: linear-gradient\(135deg, #f5f7f8 0%, #c1c7cc 48%, #858e96 100%\); \}/);
    assert.match(home, /\.community-profile-badge-membership-icon \{ background: linear-gradient\(135deg, #c8f0ff 0%, #75cefa 48%, #4d9ee0 100%\); \}/);
    assert.match(home, /\.community-profile-badges-panel\.has-badges \{ position: relative; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-start; column-gap: 16px; row-gap: 32px; text-align: left; \}/);
    assert.match(home, /\.community-profile-badges-community-row \{ display: flex; flex: 0 0 100%; flex-wrap: wrap; align-items: center; gap: 16px; \}/);
    assert.match(home, /\.community-profile-tab-panel\[hidden\] \{ display: none !important; \}/);
    assert.match(home, /\.community-profile-badges-panel \.community-profile-badge \{ flex: 0 0 24px; width: 24px; height: 24px; \}/);
    assert.match(home, /\.community-profile-badges-panel \.community-profile-badge-icon \{ width: 24px; height: 24px; \}/);
    assert.match(home, /\.community-profile-badges-panel \.community-profile-badge-organization-icon \{ flex: 0 0 24px; width: 24px; height: 24px;/);
    assert.match(home, /\.community-profile-badges-panel \.community-profile-badge\[tabindex="0"\] \{ cursor: pointer; -webkit-tap-highlight-color: transparent; touch-action: manipulation; transition: translate \.12s ease, filter \.12s ease; \}/);
    assert.match(home, /\.community-profile-badges-panel \.community-profile-badge\[tabindex="0"\]:not\(\.is-detail-active\):active \{ translate: 2px 2px; filter: brightness\(\.5\); background: transparent; \}/);
    assert.match(home, /\.community-profile-badges-panel \.community-profile-badge\[tabindex="0"\]\.is-detail-active \{ position: relative; z-index: 1; translate: none; filter: none; transition: none; \}/);
    assert.match(home, /\.community-profile-badges-panel\.has-open-badge-detail, \.community-profile-badges-community-row\.has-open-badge-detail \{ position: relative; \}/);
    assert.match(home, /\.community-profile-badge-detail-placeholder \{ display: block; min-height: 1px; visibility: hidden; pointer-events: none; \}/);
    assert.match(home, /\.community-profile-badge-detail \{ position: absolute; z-index: 10; box-sizing: border-box; display: flex;/);
    assert.match(home, /\.community-profile-badge-detail-heading \{ position: relative; display: flex; align-items: center; gap: 14px;/);
    assert.match(home, /\.community-profile-badge-detail-background \{[^}]*animation: community-profile-badge-detail-in \.3s cubic-bezier\(\.2,\.8,\.2,1\) both;/);
    assert.match(home, /@keyframes community-profile-badge-detail-in \{ from \{ opacity: 0; clip-path:/);
    assert.match(home, /@keyframes community-profile-badge-detail-copy-in \{ from \{ opacity: 0; clip-path: inset\(0 var\(--badge-copy-start-right, 0px\) var\(--badge-copy-start-bottom, 0px\) 0\); \}/);
    assert.match(feedScript, /communityProfileBadgeCommunityCare: '2026 Sponsor'/);
    assert.match(feedScript, /communityProfileBadgeMembership: 'Membership badge'/);
    assert.match(feedScript, /function initializeBadgeDetails\(panel\)/);
    assert.doesNotMatch(feedScript, /detailCreationTimer/);
    assert.match(feedScript, /badgeOpeningAnimation = badge\.animate\(/);
    assert.match(feedScript, /playBadgeAnimationFromCurrentFrame\(animation, -1\.2\)/);
    assert.match(feedScript, /document\.addEventListener\('pointerdown', dismissOnOutsidePointer, true\)/);
    assert.match(feedScript, /document\.addEventListener\('focusin', dismissOnOutsideFocus, true\)/);
    assert.match(feedScript, /copy\.style\.setProperty\('--badge-copy-start-right'/);
    assert.match(feedScript, /badge\.setAttribute\('aria-expanded', 'false'\)/);
    assert.match(feedScript, /function appendNicknameBadges\(parent, username, \{ profileIdentity = false, hasSponsorBadge = false \} = \{\}\)/);
    assert.match(feedScript, /const shouldShowSponsorBadge = profile\.hasSponsorBadge === true/);
    assert.match(feedScript, /panel\.querySelectorAll\('\.community-profile-badge-community'\)/);
    assert.doesNotMatch(feedScript, /if \(hasEchoBadge\) communityBadgeRow\.append\(createCommunityCareBadge\(\)\)/);
    assert.match(feedScript, /parent\.append\(\.\.\.badges\.slice\(0, 2\)\)/);
    assert.match(feedScript, /communityProfileBadgeOfficialEmployee: 'Official tester badge'/);
    assert.match(feedScript, /communityProfileBadgeCommunityCare/);
    assert.match(feedScript, /const endpoint = '\/community-api\/posts'/);
    assert.match(feedScript, /method: 'GET'/);
    assert.match(feedScript, /function redirectToCommunityConnectionIfRequired\(error\)/);
    assert.match(feedScript, /error\.registrationRequired !== true/);
    assert.match(feedScript, /new URL\(`\/next=\$\{encodeURIComponent\(returnUrl\)\}`, 'https:\/\/connect\.specialgo\.net'\)/);
    assert.match(feedScript, /if \(redirectToCommunityConnectionIfRequired\(error\)\) return;/);
    assert.doesNotMatch(feedScript, /registrationRequired\)\s*\{\s*setPostsStatus\('communityRegistrationRequired'\)/);
    assert.doesNotMatch(feedScript, /communityPostsRefresh|communityPostsMore/);
    assert.match(feedScript, /method: 'POST'/);
    assert.match(feedScript, /method: 'PATCH'/);
    assert.match(feedScript, /body: JSON\.stringify\(\{ isHidden: nextIsHidden \}\)/);
    assert.match(feedScript, /submitButton\.textContent = translate\('communityPostAction'\)/);
    assert.doesNotMatch(feedScript, /submitButton\.textContent = translate\(isPosting \?/);
    assert.match(feedScript, /submitButton\.classList\.toggle\('is-posting', isPosting\)/);
    assert.match(feedScript, /submitButton\.disabled = registrationRequired \|\| isPosting \|\| !textarea\.value\.trim\(\) \|\| count > maxCharacters/);
    assert.match(feedScript, /textarea\.setAttribute\('aria-invalid', String\(count > maxCharacters\)\)/);
    assert.match(feedScript, /backdropPressStartedInInputMode = event\.target === composerModal && document\.activeElement === textarea/);
    assert.match(feedScript, /const inputWasActive = backdropPressStartedInInputMode \|\| document\.activeElement === textarea/);
    assert.match(feedScript, /if \(inputWasActive\) \{\s*textarea\.blur\(\);\s*return;\s*\}\s*closeComposer\(\)/);
    const publishHandler = feedScript.slice(feedScript.indexOf('async function publishPost('), feedScript.indexOf('function bindExampleButtonFeedback('));
    const publishFailure = publishHandler.match(/} catch \(error\) \{([\s\S]*?)\} finally \{/);
    assert.ok(publishFailure, "publish handler should have an error path");
    assert.match(publishHandler, /setDialogStatus\(null\)/);
    assert.match(publishHandler, /if \(composerModal\.classList\.contains\('open'\)\) closeComposer\(\)/);
    assert.match(publishFailure[1], /setDialogStatus\('communityRegistrationRequired'\)/);
    assert.match(publishFailure[1], /setDialogStatus\(messageKey\)/);
    assert.doesNotMatch(publishFailure[1], /closeComposer\(|setPostStatus\(/);
    assert.match(feedScript, /method: 'DELETE'/);
    assert.match(feedScript, /currentViewer\.username === post\.username/);
    assert.doesNotMatch(feedScript, /window\.confirm\s*\(/);
    assert.match(feedScript, /openDeleteConfirmation\(post, menuToggle\)/);
    assert.match(feedScript, /async function confirmDeletePost\(\)/);
    assert.match(feedScript, /deleteConfirmationCancelButton\.addEventListener\('click', \(\) => \{\s*if \(!isDeletingPost\) closeDeleteConfirmation\(\);\s*\}\)/);
    assert.match(feedScript, /deleted = await deletePost\(pendingDeleteConfirmation\)/);
    assert.match(feedScript, /setDeleteConfirmationStatus\(errorMessageKey\(error, 'delete'\)\)/);
    assert.match(feedScript, /encodeURIComponent\(post\.id\)/);
    assert.match(feedScript, /posts = posts\.filter\(item => item\.id !== post\.id\)/);
    assert.doesNotMatch(feedScript, /setPostStatus\('communityPostPublishSuccess'\)/);
    assert.doesNotMatch(feedScript, /setPostsStatus\('communityDeletePostSuccess'\)/);
    assert.match(feedScript, /menuIcon\.src = '\/resource\/icon\/bootstrap-icons\/three-dots-vertical\.svg'/);
    assert.match(feedScript, /menuToggle\.setAttribute\('aria-haspopup', 'menu'\)/);
    assert.match(feedScript, /menu\.append\(visibilityButton, deleteButton\)/);
    assert.match(feedScript, /if \(typeof post\.id === 'string' && post\.id\) \{\s*const isOwnPostMenu = sameIdentity\(currentViewer, post\)/);
    assert.match(feedScript, /menu\.append\(addFriendButton\)/);
    assert.match(feedScript, /visibilityLabel\.textContent = translate\(isHidden \? 'communityUnhidePost' : 'communityHidePost'\)/);
    assert.match(feedScript, /openVisibilityConfirmation\(post, post\.isHidden !== true, syncVisibilityAction, menuToggle\)/);
    assert.match(feedScript, /setPostVisibility\(post, nextIsHidden, visibilityConfirmationSubmitButton, syncVisibilityAction\)/);
    assert.match(feedScript, /function openVisibilityConfirmation\(post, nextIsHidden, syncVisibilityAction, returnFocus\)/);
    assert.match(feedScript, /function confirmVisibilityChange\(\)/);
    assert.match(feedScript, /const headingKey = nextIsHidden \? 'communityHideConfirmHeading' : 'communityUnhideConfirmHeading'/);
    assert.match(feedScript, /const descriptionKey = nextIsHidden \? 'communityHideConfirmDescription' : 'communityUnhideConfirmDescription'/);
    assert.match(feedScript, /const submitKey = nextIsHidden \? 'communityHidePost' : 'communityUnhidePost'/);
    const visibilityMenuHandler = feedScript.slice(feedScript.indexOf("visibilityButton.addEventListener('click'"), feedScript.indexOf("const deleteButton = document.createElement('button')", feedScript.indexOf("visibilityButton.addEventListener('click'")));
    assert.doesNotMatch(visibilityMenuHandler, /setPostVisibility\(/);
    assert.match(feedScript, /handleVisibilityConfirmationKeydown/);
    assert.match(feedScript, /deleteIcon\.className = 'community-home-post-menu-icon community-home-post-delete-icon'/);
    assert.match(feedScript, /menu\.classList\.add\('is-visible'\)/);
    assert.match(feedScript, /menu\.classList\.remove\('is-visible'\)/);
    const closePostMenus = feedScript.slice(feedScript.indexOf('function closeOpenPostMenus('), feedScript.indexOf('function createPostCard('));
    assert.ok(closePostMenus.indexOf("menu.classList.remove('is-visible')") < closePostMenus.indexOf("menu.hidden = true"), "post menu should become hidden only after its exit transition");
    assert.match(closePostMenus, /window\.setTimeout\(\(\) => \{\s*if \(!menu\.classList\.contains\('is-visible'\)\) menu\.hidden = true;[\s\S]*?\}, 160\)/);
    assert.match(feedScript, /const postMenuCloseTimers = new WeakMap\(\)/);
    assert.match(feedScript, /menu\.inert = true/);
    assert.match(feedScript, /menu\.inert = false/);
    assert.match(feedScript, /window\.requestAnimationFrame\(\(\) => \{\s*if \(!menu\.hidden && menuToggle\.getAttribute\('aria-expanded'\) === 'true'\) menu\.classList\.add\('is-visible'\);\s*\}\)/);
    assert.match(feedScript, /document\.addEventListener\('click', event => \{[\s\S]*closeOpenPostMenus\(\)/);
    assert.match(feedScript, /closeOpenPostMenus\(true\)/);
    assert.match(feedScript, /className = 'community-home-post-name-row'/);
    assert.match(feedScript, /meta\.append\(nameRow, time\);\s*header\.append\(avatarLink, meta\);/);
    assert.match(feedScript, /const username = typeof post\.username === 'string'/);
    assert.match(feedScript, /usernameHandle\.textContent = `@\$\{handle\}`/);
    assert.match(feedScript, /function isCommunityProfilePath\(pathname\)/);
    assert.match(feedScript, /fetch\(`\/community-api\/posts\/profile\/\$\{encodeURIComponent\(username\)\}`/);
    assert.match(feedScript, /profileFeedScrollPosition = captureFeedScrollPosition\(\)/);
    assert.match(feedScript, /restoreFeedScrollPosition\(profileFeedScrollPosition\)/);
    assert.match(feedScript, /i18n\.apply\(target, \{ namespace: 'community' \}\)/);
    assert.match(feedScript, /function onLanguageChange\(\) \{\s*applyCurrentCommunityTranslations\(\);/);
    assert.match(feedScript, /document\.addEventListener\('click', handleProfileNavigation\)/);
    assert.match(feedScript, /const link = target instanceof Element \? target\.closest\('\.community-home-post-avatar-link'\) : null/);
    assert.match(feedScript, /viewerAvatar\.href = `\/community\/profile\/@\$\{encodeURIComponent\(handle\)\}`/);
    assert.match(feedScript, /window\.addEventListener\('popstate', handleCommunityPopstate\)/);
    assert.match(feedScript, /function isCurrentScrollEntryStale\(\)/);
    assert.match(feedScript, /const currentEpoch = readScrollEpoch\(\);[\s\S]*?syncCommunityRouteWithLocation\(\);[\s\S]*?restoreHistoryEntryScroll\(\);/);
    assert.match(feedScript, /function syncCommunityRouteWithLocation\(\) \{\s*syncProfileViewWithLocation\(\);\s*ensureFeedLoaded\(\);\s*syncViewWithLocation\(\);/);
    assert.match(feedScript, /communityProfileReturnScroll: profileFeedScrollPosition/);
    assert.match(feedScript, /let profileViewActive = Boolean\(initialProfileMatch\)/);
    assert.match(feedScript, /if \(initialProfileMatch\) \{\s*ensureProfileTagInLocation\(\);\s*savedFeedView = \[\.\.\.mainContent\.childNodes\];\s*mainContent\.classList\.add\('community-profile-view'\);\s*mountCommunityDialogs\(\);\s*mainContent\.replaceChildren\(createProfileLayout\(initialProfileUsername, findCachedCommunityProfile\(initialProfileUsername\)\)\);/);
    assert.match(feedScript, /syncCommunityRouteWithLocation\(\);/);
    assert.match(feedScript, /function createProfileLayout\(username, profile, sourceAvatar\)/);
    assert.match(feedScript, /coverEditIcon\.className = 'community-profile-cover-edit-icon'/);
    assert.match(feedScript, /coverEditControl\.className = 'community-profile-cover-edit-control'/);
    assert.match(feedScript, /coverEditButton\.append\(coverEditIcon\)/);
    assert.match(feedScript, /coverSaveIcon\.src = '\/resource\/icon\/bootstrap-icons\/check2\.svg'/);
    assert.match(feedScript, /coverEditIcon\.src = editing\s*\? '\/resource\/icon\/bootstrap-icons\/x\.svg'\s*: '\/resource\/icon\/bootstrap-icons\/pencil\.svg'/);
    assert.match(feedScript, /coverEditButton\.addEventListener\('click', \(\) => setCoverEditing/);
    assert.match(feedScript, /coverSaveButton\.addEventListener\('click', \(\) => setCoverEditing\(false\)\)/);
    assert.match(feedScript, /coverSaveButton\.hidden = !editing/);
    assert.match(feedScript, /coverEditIcon\.src = '\/resource\/icon\/bootstrap-icons\/pencil\.svg'/);
    assert.match(home, /\.community-profile-cover-edit-control \{ position: absolute; top: 8px; right: 12px;[^}]*gap: 8px; opacity: 0; visibility: hidden;/);
    assert.match(home, /\.community-profile-cover-edit-control button \{ display: grid; flex: 0 0 36px; place-items: center;[^}]*width: 36px; height: 36px;[^}]*border-radius: 50%; background-color: rgba\(128, 128, 128, \.32\);/);
    assert.match(home, /\.community-profile-cover\.is-own-profile \.community-profile-cover-edit-control \{ opacity: \.72; visibility: visible; \}/);
    assert.match(home, /\.community-profile-cover-edit-icon, \.community-profile-cover-save-icon \{ display: block; width: 20px; height: 20px; \}/);
    assert.match(home, /\.community-profile-cover-edit-control\.is-editing \.community-profile-cover-save-button \{ animation: community-profile-check-roll-in \.72s/);
    assert.match(home, /0% \{ opacity: 0; transform: translateX\(calc\(100vw \+ 80px\)\) rotate\(-720deg\) scale\(\.45\); \}/);
    assert.match(home, /@keyframes community-profile-check-roll-in/);
    assert.match(feedScript, /profileCover\.classList\.toggle\('is-own-profile', data\.isOwnProfile === true\)/);
    assert.match(fs.readFileSync(path.join(root, 'resource/icon/bootstrap-icons/pencil.svg'), 'utf8'), /<svg/);
    assert.match(fs.readFileSync(path.join(root, 'resource/icon/bootstrap-icons/x.svg'), 'utf8'), /class="bi bi-x"/);
    assert.match(fs.readFileSync(path.join(root, 'resource/icon/bootstrap-icons/check2.svg'), 'utf8'), /class="bi bi-check2"/);
    assert.match(feedScript, /function findCachedCommunityProfile\(username\)/);
    assert.match(feedScript, /description\.className = 'community-profile-description'/);
    assert.match(feedScript, /personalInfoPanel\.className = 'community-profile-tab-panel community-profile-info-panel'/);
    assert.match(feedScript, /layout\.append\(cover, avatarRow, description, divider, personalInfoPanel, badgesPanel, postsSection\)/);
    assert.match(feedScript, /setProfilePersonalInfo\(profileMain\.querySelector\('\.community-profile-info-panel'\), data\)/);
    assert.match(feedScript, /communityProfileBirthday/);
    assert.match(feedScript, /communityProfileGender/);
    assert.match(feedScript, /exampleActions\.className = 'community-profile-example-actions'/);
    assert.match(feedScript, /const exampleTabs = \[\s*\{ tag: 'feed', icon: 'card-heading', label: 'communityProfileTabFeed' \},\s*\{ tag: 'badge', icon: 'award', label: 'communityProfileTabBadge' \},\s*\{ tag: 'description', icon: 'file-earmark-person', label: 'communityProfileTabDescription' \}\s*\]/);
    assert.match(feedScript, /exampleButton\.className = 'community-home-button community-home-example-button community-profile-example-button'/);
    assert.match(feedScript, /icon\.style\.maskImage = iconMask/);
    assert.match(feedScript, /function navigateToProfileTag\(tag\)/);
    assert.match(feedScript, /destination\.searchParams\.set\('tag', tag\)/);
    assert.match(feedScript, /function ensureProfileTagInLocation\(\)/);
    assert.match(feedScript, /bindExampleButtonFeedback\(exampleButton\)/);
    assert.match(feedScript, /setProfileDescription\(description, cachedProfile\.description\)/);
    assert.match(feedScript, /element\.setAttribute\('data-i18n', 'communityProfileNoDescription'\)/);
    assert.match(feedScript, /element\.textContent = translate\('communityProfileNoDescription'\)/);
    assert.match(feedScript, /element\.removeAttribute\('data-i18n'\)/);
    assert.doesNotMatch(feedScript, /descriptionElement\.innerHTML/);
    assert.match(feedScript, /element\.communityAvatarRequest = request/);
    assert.match(feedScript, /image\.addEventListener\('load', \(\) => \{\s*if \(element\.communityAvatarRequest !== request\) return;[\s\S]*?if \(image\.parentElement !== element\)/);
    assert.match(feedScript, /image\.addEventListener\('load'/);
    assert.match(feedScript, /image\.loading = 'eager'/);
    assert.match(feedScript, /window\.communityProfileSpaReady = true/);
    assert.match(feedScript, /avatarButton\.className = 'community-profile-avatar-trigger'/);
    assert.match(feedScript, /avatarButton\.setAttribute\('aria-haspopup', 'dialog'\)/);
    assert.match(feedScript, /identityGroup\.className = 'community-profile-identity-group'/);
    assert.match(feedScript, /function hasEchoOrganizationBadge\(username\)/);
    assert.match(feedScript, /badges\.push\(createEchoOrganizationBadge\(profileIdentity \? '' : 'community-inline-organization-badge'\)\)/);
    assert.match(feedScript, /function createCommunityAvatarBadgeSlot\(username\)/);
    assert.match(feedScript, /appendNicknameBadges\(nameRow, canonicalUsername, \{ profileIdentity: true, hasSponsorBadge: cachedProfile\.hasSponsorBadge === true \}\)/);
    assert.match(feedScript, /logo\.setAttribute\('src', '\/resource\/echo%20logo\.png'\)/);
    assert.match(home, /\.community-profile-identity-group\.has-organization-badge \.community-profile-identity \{ flex: 0 1 auto; \}/);
    assert.match(home, /\.community-profile-name-row \{ display: flex; align-items: center; gap: 8px; min-width: 0; \}/);
    assert.match(home, /\.community-profile-name-row > \.community-profile-organization-logo-container \{ transform: translateY\(3px\); \}/);
    assert.match(home, /\.community-profile-organization-logo-container \{[^}]*width: 16px; height: 16px;[^}]*border-radius: 4px;/);
    assert.match(home, /\.community-profile-organization-logo \{[^}]*object-fit: contain;/);
    assert.match(home, /\.community-inline-organization-badge \{ flex: 0 0 16px; width: 16px; height: 16px;/);
    assert.match(home, /\.community-inline-membership-badge, \.community-inline-community-badge \{ flex: 0 0 16px; width: 16px; height: 16px;/);
    assert.match(home, /\.community-profile-name-row > \.community-profile-badge-membership-name, \.community-profile-name-row > \.community-profile-badge-community-name \{ flex: 0 0 16px; width: 16px; height: 16px;/);
    assert.match(home, /\.community-home-avatar-badge-slot \{[^}]*right: -2px; bottom: -2px;[^}]*width: 18px; height: 18px;/);
    assert.match(feedScript, /menuToggle\.className = 'community-profile-menu-toggle'/);
    assert.match(feedScript, /menuToggle\.setAttribute\('data-i18n-aria-label', 'communityPostOptions'\)/);
    assert.match(feedScript, /menuIcon\.src = '\/resource\/icon\/bootstrap-icons\/three-dots-vertical\.svg'/);
    assert.match(feedScript, /if \(profileViewActive && mainContent\) targets\.add\(mainContent\)/);
    assert.match(feedScript, /setAvatar\(avatar, canonicalUsername, cachedProfile\.avatarUrl\)/);
    assert.match(feedScript, /displayName\.textContent = typeof cachedProfile\.nickname === 'string' \? cachedProfile\.nickname : ''/);
    assert.match(feedScript, /displayName\.hidden = !displayName\.textContent/);
    assert.match(feedScript, /usernameHandle\.textContent = `@\$\{canonicalUsername\}`/);
    assert.match(feedScript, /nameElement\.textContent = displayName/);
    assert.match(feedScript, /nameElement\.hidden = !displayName/);
    assert.match(feedScript, /handleElement\.textContent = `@\$\{canonicalUsername\}`/);
    assert.match(avatarPreviewScript, /dialog\.showModal\(\)/);
    assert.match(avatarPreviewScript, /dialog\.addEventListener\('cancel'/);
    assert.match(avatarPreviewScript, /backdrop\.addEventListener\('click'/);
    assert.match(avatarPreviewScript, /toggleZoomAt\(event\.clientX, event\.clientY\)/);
    assert.match(avatarPreviewScript, /dialog\.addEventListener\('wheel'/);
    assert.match(avatarPreviewScript, /current\?\.type === 'pinch'/);
    assert.match(avatarPreviewScript, /current\?\.type === 'pan'/);
    assert.match(avatarPreviewScript, /dismissThreshold = 120/);
    assert.match(avatarPreviewScript, /closeButton\.addEventListener\('click', closePreview\)/);
    assert.match(avatarPreviewScript, /document\.activeElement === returnFocus\) returnFocus\.blur\(\)/);
    assert.doesNotMatch(avatarPreviewScript, /returnFocus\.focus\(/);
    assert.match(home, /\.account-avatar-preview-close:focus-visible \{ outline: 3px solid #fff; outline-offset: 3px; \}/);
    assert.doesNotThrow(() => new vm.Script(avatarPreviewScript));
    assert.match(feedScript, /mainContent\.classList\.remove\('community-profile-view'\)/);
    assert.match(feedScript, /mainContent\.replaceChildren\(\.\.\.savedFeedView\)/);
    assert.match(feedScript, /meta\.append\(nameRow, time\)/);
    assert.match(feedScript, /function createPostFooter\(post, article\)/);
    assert.match(feedScript, /const primaryIcons = \[\s*\['communityPostLike', 'like'\],\s*\['communityPostDislike', 'dislike'\],\s*\['communityPostSave', 'save'\],\s*\['communityPostComment', 'comment'\],\s*\['communityPostShare', 'share'\]/);
    assert.match(feedScript, /button\.className = `community-home-post-action community-home-post-action-\$\{action\}`/);
    assert.match(feedScript, /button\.dataset\.postAction = action/);
    assert.match(feedScript, /button\.setAttribute\('aria-pressed', String\(active\)\)/);
    assert.match(feedScript, /async function setPostReaction\(post, reaction\)/);
    assert.match(feedScript, /async function togglePostBookmark\(post\)/);
    assert.match(feedScript, /const actionRowPending = state\.reactionPending \|\| state\.bookmarkPending \|\| state\.sharing/);
    assert.match(feedScript, /button\.disabled = actionRowPending/);
    assert.match(feedScript, /button\.disabled = actionRowPending \|\| state\.sharing/);
    assert.match(feedScript, /function handleCommentAction\(post\)[\s\S]*?pendingCommentsFocusPostId = post\.id;\s*navigateToPost\(post\.id\)/);
    assert.match(feedScript, /else if \(action === 'comment'\) handleCommentAction\(post\)/);
    assert.match(feedScript, /button\.setAttribute\('aria-controls', commentsSection\.id\)/);
    assert.match(feedScript, /commentsSection\.hidden = !detailMode \|\| !detailPost/);
    assert.match(feedScript, /renderCommentsPanel\(detailPost, commentsPanel\)[\s\S]*?loadPostComments\(detailPost, commentsPanel\)/);
    assert.doesNotMatch(feedScript, /commentsModal|commentsDialog|handleCommentsDialogKeydown|openPostComments|closePostComments|commentsOpen/);
    assert.match(feedScript, /async function loadPostComments\(post, panel\)[\s\S]*?requestPostAction\(post, '\/comments', 'GET'\)/);
    assert.match(feedScript, /async function submitPostComment\(event, post, panel\)[\s\S]*?requestPostAction\(post, '\/comments', 'POST', \{ content \}\)/);
    assert.match(feedScript, /button\.setAttribute\('aria-controls', commentsSection\.id\)/);
    assert.match(feedScript, /article\.append\(header, content, createPostFooter\(post, article\), actionStatus\)/);
    assert.doesNotMatch(feedScript, /community-comment-(?:helpful|reply|report|visibility)/);
    assert.match(feedScript, /async function sharePost\(post\)/);
    assert.match(feedScript, /navigator\.share\(/);
    assert.match(feedScript, /function observePostViews\(\)/);
    assert.match(feedScript, /}, 800\)/);
    assert.match(feedScript, /Array\.from\(content\)\.length > 2000/);
    assert.doesNotMatch(feedScript, /textarea\.maxLength = 2000/);
    assert.match(feedScript, /textarea\.value = state\.commentDraft/);
    assert.match(feedScript, /state\.commentDraft = ''/);
    assert.match(feedScript, /views\.append\(viewsIcon\)/);
    assert.doesNotMatch(feedScript, /views\.append\([^)]*(?:count|viewCount)/);
    assert.match(feedScript, /viewTooltip\.textContent = `\$\{translate\('communityPostViews'\)\}：\$\{formattedCount\(post\.viewCount\)\}`/);
    assert.match(feedScript, /metadataStack\.className = 'community-home-post-footer-meta-stack'[\s\S]*\['communityPostPublished', 'published'\][\s\S]*\['communityPostLastEdited', 'edited'\]/);
    assert.match(feedScript, /secondaryGroup\.className = 'community-home-post-footer-group community-home-post-footer-secondary-group'/);
    assert.match(feedScript, /icon\.className = 'community-home-post-meta-trigger'[\s\S]*iconImage\.className = `community-home-post-footer-icon community-home-post-footer-icon-\$\{iconName\}`[\s\S]*icon\.append\(iconImage\)/);
    assert.match(feedScript, /metadataTooltip\.append\(publishedRow, editedRow\)/);
    assert.match(feedScript, /publishedRow\.append\(publishedIcon, publishedText, publishedTime\)/);
    assert.match(feedScript, /editedRow\.append\(editedIcon, editedText, editedTime\)/);
    assert.match(feedScript, /editedTime\.textContent = translate\('communityPostNoChanges'\)/);
    assert.match(feedScript, /relatedMetrics\.forEach\(trigger => trigger\.setAttribute\('aria-expanded', String\(open\)\)\)/);
    assert.match(feedScript, /if \(!relatedMetrics\.some\(trigger => trigger\.getAttribute\('aria-expanded'\) === 'true'\)\) tooltip\.hidden = true/);
    assert.match(feedScript, /metadataWrap\.append\(metadataStack, metadataTooltip\)/);
    assert.match(feedScript, /footer\.append\(primaryGroup, divider, secondaryGroup\)/);
    assert.match(feedScript, /icon\.setAttribute\('aria-label', translate\(labelKey\)\)/);
    assert.match(feedScript, /composerModal\.classList\.add\('open'\)/);
    assert.match(feedScript, /composerModal\.setAttribute\('aria-hidden', 'false'\)/);
    assert.match(feedScript, /document\.documentElement\.classList\.add\('community-post-dialog-open'\)/);
    assert.match(feedScript, /document\.documentElement\.style\.overflow = 'hidden'/);
    assert.match(feedScript, /document\.body\.style\.overflow = 'hidden'/);
    assert.match(feedScript, /mainContent\.style\.overflowY = 'hidden'/);
    assert.match(feedScript, /mainContent\.style\.overscrollBehaviorY = 'none'/);
    assert.match(feedScript, /composerModal\.classList\.remove\('open'\)/);
    assert.match(feedScript, /composerModal\.setAttribute\('aria-hidden', 'true'\)/);
    assert.match(feedScript, /document\.documentElement\.classList\.remove\('community-post-dialog-open'\)/);
    assert.match(feedScript, /mainContent\.scrollTop = scrollLockState\.mainContentScrollTop/);
    assert.match(feedScript, /window\.scrollTo\(scrollLockState\.windowScrollX, scrollLockState\.windowScrollY\)/);
    assert.match(feedScript, /composerModal\.addEventListener\('click'/);
    assert.match(feedScript, /event\.key === 'Escape'/);
    assert.match(feedScript, /event\.key !== 'Tab'/);
    assert.match(feedScript, /composerReturnFocus\.focus\(\{ preventScroll: true \}\)/);
    assert.match(feedScript, /function bindUiEvents\(\)\s*\{[\s\S]*?composeTrigger\.addEventListener\('click', openComposer\)/);
    assert.ok(feedScript.indexOf("    bindUiEvents();") < feedScript.lastIndexOf("window.addEventListener('site:languagechange'"), "composer listeners should bind before locale readiness");
    assert.match(feedScript, /function bindExampleButtonFeedback\(button\)/);
    assert.match(feedScript, /bindExampleButtonFeedback\(composeTrigger\)/);
    assert.match(feedScript, /bindExampleButtonFeedback\(submitButton\)/);
    assert.match(feedScript, /button\.classList\.add\('is-touch-pressed'\)/);
    assert.match(feedScript, /button\.classList\.add\('is-highlighted'\)/);
    assert.match(feedScript, /textarea\.focus\(\{ preventScroll: true \}\)/);
    assert.match(feedScript, /function renderViewer\(\) \{[\s\S]*?if \(!viewerAvatar \|\| !currentViewer/);
    assert.doesNotMatch(feedScript, /communityViewerName|const viewer = document\.getElementById\('communityViewer'\)/);
    assert.match(feedScript, /url\.searchParams\.set\('cursor', nextCursor\)/);
    assert.match(feedScript, /https:\/\/connect\.specialgo\.net/);
    assert.match(feedScript, /window\.location\.origin}\/community\.html/);
    assert.match(feedScript, /function renderPostContentWithLinks\(container, text\)/);
    assert.match(feedScript, /const urlPattern = \/https\?:/);
    assert.match(feedScript, /link\.rel = 'noopener noreferrer'/);
    assert.match(feedScript, /link\.textContent = visibleUrl/);
    assert.match(feedScript, /new URL\('https:\/\/www\.google\.com\/s2\/favicons'\)/);
    assert.match(feedScript, /faviconUrl\.searchParams\.set\('domain', parsedUrl\.hostname\)/);
    assert.match(feedScript, /favicon\.addEventListener\('error', \(\) => \{\s*icon\.hidden = true;/);
    assert.doesNotMatch(feedScript, /community-post-link-icon-fallback|fallback\.textContent/);
    assert.match(feedScript, /renderPostContentWithLinks\(content, post\.content\)/);
    assert.match(feedScript, /target\.closest\('a'\)/);
    assert.match(home, /\.community-home-post-content \.community-post-inline-link \{ color: #E67E22;/);
    assert.match(feedScript, /shareUrl\.searchParams\.set\('post', post\.id\)/);
    assert.match(feedScript, /const content = document\.createElement\('p'\)/);
    assert.match(feedScript, /content\.setAttribute\('role', 'link'\)/);
    assert.match(feedScript, /content\.tabIndex = 0/);
    assert.match(feedScript, /content\.dataset\.postId = post\.id/);
    assert.doesNotMatch(feedScript, /content\.href\s*=/);
    assert.match(feedScript, /requestPostAction\(\{ id: postId \}, '', 'GET'\)/);
    assert.match(feedScript, /postDetailContent\.append\(createPostCard\(detailPost\)\)/);
    assert.match(feedScript, /activeDetailPostId = postId;/);
    assert.match(feedScript, /mainContent\?\.addEventListener\('click', handlePostContentNavigation\)/);
    assert.match(feedScript, /mainContent\?\.addEventListener\('keydown', handlePostContentKeydown\)/);
    assert.match(feedScript, /function handlePostContentNavigation\(event\)[\s\S]*?event\.detail > 1[\s\S]*?selection && !selection\.isCollapsed[\s\S]*?navigateToPost\(content\.dataset\.postId\)/);
    assert.match(feedScript, /function handlePostContentKeydown\(event\)[\s\S]*?event\.key !== 'Enter'[\s\S]*?navigateToPost\(content\.dataset\.postId\)/);
    assert.match(feedScript, /window\.history\.pushState\(state, '',/);
    assert.match(feedScript, /postDetailBack\.addEventListener\('click', handlePostDetailBack\)/);
    assert.match(feedScript, /window\.addEventListener\('popstate', handleCommunityPopstate\)/);
    assert.match(feedScript, /function showUpdatesView\(focusPostId = null\)/);
    assert.match(feedScript, /function showUpdatesView\(focusPostId = null\) \{[\s\S]*?renderPosts\(\);\s*focusPostContent\(focusPostId\);\s*restoreFeedScrollPosition\(\);/);
    assert.match(feedScript, /function restoreFeedScrollPosition\(savedPosition = feedScrollPosition\)/);
    assert.doesNotMatch(feedScript, /window\.location\.reload\(\)/);
    assert.doesNotMatch(feedScript, /\.innerHTML\s*=/);
    assert.match(home, /community-auth-pending #mainContent/);
    assert.doesNotMatch(home, /communityI18nText|communityI18nApply|communityRelativeTime|syncCommunityDescriptionToggle|main-project-lower-divider/);
    assert.match(home, /id="navbar"[^>]*inert/);
    assert.match(home, /href="\/community" id="communityLogoLink"/);
    assert.match(home, /id="menuBtn"/);
    assert.match(home, /id="menuPanel"/);
    assert.match(home, /id="siteAccountAvatar"/);
    assert.match(home, /panel\.classList\.toggle\('open'\)/);
    assert.match(home, /\.community-home-post \{ --community-home-post-content-offset: calc\(38px \+ 11px\);/);
    assert.match(home, /\.community-home-post-content \{ position: relative; margin: 5px 0 0 var\(--community-home-post-content-offset\);/);
    assert.match(home, /\.community-home-post-open \{[^}]*width: calc\(100% - var\(--community-home-post-content-offset\)\)/);
    assert.match(home, /\.community-home-post-open \{[^}]*-webkit-user-select: text;[^}]*user-select: text;/);
    assert.doesNotMatch(home, /\.community-home-post-open\s*\{[^}]*-webkit-touch-callout:\s*none/);
});

test("the dislike hint slides right from the dislike action with a left-pointing arrow and no row-spacing impact", () => {
    assert.match(home, /<\/nav>\s*<aside class="community-dislike-hint" id="communityDislikeHintCard"[^>]*role="status"[^>]*hidden inert>/);
    assert.match(home, /id="communityDislikeHintMessage"[^>]*data-i18n="communityDislikeLongPressHint"/);
    assert.match(home, /id="communityDislikeHintDontShowAgain"[^>]*data-i18n="communityDislikeHintDontShowAgain"/);
    assert.match(home, /id="communityDislikeHintClose"[^>]*><img src="\/resource\/icon\/bootstrap-icons\/x\.svg"/);
    assert.ok(fs.existsSync(path.join(root, "resource/icon/bootstrap-icons/x.svg")), "the close icon resource should exist");
    assert.match(home, /\.community-home-post-footer \{ position: relative;/);
    assert.match(home, /\.community-dislike-hint \{[^}]*position: absolute[^}]*top: var\(--community-dislike-hint-top, 50%\)[^}]*left: var\(--community-dislike-hint-left, 34px\)/);
    assert.match(home, /\.community-dislike-hint \{[^}]*width: max-content; max-width: var\(--community-dislike-hint-width, min\(340px, calc\(100vw - 24px\)\)\)/);
    assert.match(home, /\.community-dislike-hint \{[^}]*transform: translate\(-12px, -50%\)[^}]*transition: opacity \.18s ease-out, transform \.18s ease-out/);
    assert.match(home, /\.community-dislike-hint\.is-visible \{[^}]*transform: translate\(0, -50%\)[^}]*transition: opacity \.18s ease-out, transform \.18s ease-out/);
    assert.doesNotMatch(home, /\.community-dislike-hint(?:\.is-visible)?\s*\{[^}]*scale\(/);
    assert.match(home, /\.community-dislike-hint::before, \.community-dislike-hint::after \{[^}]*top: 50%[^}]*transform: translateY\(-50%\)/);
    assert.match(home, /\.community-dislike-hint::before \{ left: -9px; border-top: 9px solid transparent; border-right: 9px solid rgba\(255,153,102,\.7\); border-bottom: 9px solid transparent; \}/);
    assert.match(home, /\.community-dislike-hint::after \{ left: -8px; border-top: 8px solid transparent; border-right: 8px solid #fff7f0; border-bottom: 8px solid transparent; \}/);
    assert.match(home, /html\.dark-mode \.community-dislike-hint::after \{ border-right-color: #2d211c; \}/);
    assert.match(feedScript, /function alignDislikeHintArrow\(anchor, button\)/);
    assert.match(feedScript, /target\.right - anchorRect\.left \+ gap/);
    assert.match(feedScript, /target\.top \+ target\.height \/ 2 - anchorRect\.top/);
    assert.match(feedScript, /setProperty\('--community-dislike-hint-top'/);
    assert.match(home, /@media \(prefers-reduced-motion: reduce\) \{ \.community-dislike-hint \{ transition-duration: \.01ms; \} \}/);
    assert.match(home, /\.community-dislike-hint\.is-visible \{[^}]*pointer-events: auto/);
    assert.match(feedScript, /press\.timer = window\.setTimeout\([\s\S]*?\}, 200\)/);
});

test("composer trigger reproduces the example button hover, press, and touch feedback", () => {
    assert.match(buttonExample, /transition:\s*transform 0\.4s cubic-bezier\(0\.34,\s*1\.56,\s*0\.64,\s*1\)/);
    assert.match(buttonExample, /\.animated-btn:hover\s*\{\s*transform: translateX\(-50%\) scale\(1\.12\)/);
    assert.match(buttonExample, /\.animated-btn:active\s*\{\s*transform: translateX\(-50%\) scale\(1\.08\)/);
    assert.match(buttonExample, /\.animated-btn\.is-touch-pressed/);
    assert.match(buttonExample, /\.animated-btn\.is-highlighted/);
    assert.match(home, /community-home-compose-trigger \{ transition: transform \.4s cubic-bezier\(\.34,1\.56,\.64,1\)/);
    assert.match(home, /community-home-compose-trigger:hover:not\(:disabled\) \{ transform: scale\(1\.12\)/);
    assert.match(home, /community-home-compose-trigger:active:not\(:disabled\) \{ transform: scale\(1\.08\)/);
    assert.match(home, /community-home-compose-trigger\.is-touch-pressed/);
    assert.match(home, /community-home-compose-trigger\.is-highlighted/);
    assert.match(home, /community-home-example-button\.is-touch-pressed/);
    assert.match(home, /community-home-example-button\.is-highlighted/);
    assert.match(home, /community-home-button\.community-home-example-button\.community-profile-example-button\[aria-selected="true"\]:not\(:disabled\) \{ background-color: #FFC38D; border-color: #FF9C5A; color: #E67E22; box-shadow: 0 2px 6px rgba\(255,218,185,\.5\); \}/);
    assert.match(home, /html\.dark-mode \.community-home-button\.community-home-example-button\.community-profile-example-button\[aria-selected="true"\]:not\(:disabled\) \{ background-color: #FFCF97; border-color: #FF8142; color: #E67E22; box-shadow: 0 2px 6px rgba\(255,218,185,\.5\); \}/);
});

test("all eight Community language resources include the dynamic composer and feed strings", () => {
    const languageDirectory = path.join(root, "resource/language");
    const locales = fs.readdirSync(languageDirectory).filter(file => file.endsWith(".json"));
    const requiredKeys = [
        "cancel",
        "communityShareHeading", "communityPostPlaceholder", "communityPostAction", "communityPostingAction",
        "communityFeedHeading", "communityRefreshAction", "communityRefreshingAction", "communityLoadMoreAction",
        "communityLoadingPosts", "communityEmptyPosts", "communityEmptyDescription", "communityFeedLoadError",
        "communityPostPublishError", "communityPostPublishSuccess", "communityPostRateLimit", "communityPostTooLong",
        "communityRegistrationRequired", "communityRegistrationLink", "communitySessionExpired", "communityPostingAs",
        "communityCharacterCount", "communityUpdatesLabel", "communityProfileNoDescription", "communityProfileSections", "communityProfileTabFeed", "communityProfileTabBadge", "communityProfileTabDescription", "communityProfileBirthday", "communityProfileGender", "communityProfileGenderMale", "communityProfileGenderFemale", "communityProfileGenderPreferNotToSay", "communityProfileNotProvided", "communityProfileNoBadges", "communityProfileBadgeOfficialVerified", "communityProfileBadgeDetailOrganizationTitle", "communityProfileBadgeDetailOrganizationDescription", "communityProfileBadgeDetailVerifiedTitle", "communityProfileBadgeDetailVerifiedDescription", "communityProfileBadgeDetailEmployeeTitle", "communityProfileBadgeDetailEmployeeDescription", "communityProfileBadgeDetailCareTitle", "communityProfileBadgeDetailCareDescription", "communityProfileBadgeDetailMembershipTitle", "communityProfileBadgeDetailMembershipDescription", "communityPostOptions", "communityAddFriend", "communityFriendRequestCancel", "communityFriendRequestToast", "communityFriendRequestUndo", "communityFriendRequestToastClose", "communityFriendRemove", "communityFriendRemoveError", "communityPostLike", "communityPostDislike", "communityPostSave", "communityPostComment", "communityPostShare", "communityPostViews", "communityPostLastEdited", "communityPostPublished", "communityPostNoChanges", "communityDeletePost", "communityDeleteConfirmHeading", "communityDeleteConfirm",
        "communityPostActionError", "communityPostCommentsHeading", "communityPostNoComments", "communityPostCommentPlaceholder", "communityPostCommentSubmit", "communityPostCommentPosting", "communityPostCommentLoadError", "communityPostCommentPublishError", "communityPostCommentRateLimit", "communityPostCommentTooLong", "communityPostCommentsRecentOnly", "communityPostRetryComments", "communityPostShareCopied", "communityPostShareError",
        "communityDislikeLongPressHint", "communityDislikeHintDontShowAgain", "communityDislikeHintClose",
        "communityDeletePostSuccess", "communityDeletePostError", "communityHidePost", "communityUnhidePost", "communityHideConfirmHeading", "communityHideConfirmDescription", "communityUnhideConfirmHeading", "communityUnhideConfirmDescription", "communityPostVisibilityError",
        "communityNavUpdates", "communityPostDetailBack", "communityPostDetailBackToFeed", "communityNavFriends", "communityFriendSearchHeading", "communityFriendSearchPlaceholder", "communityNavGroups", "communityNavSearch", "communitySearchPageDescription"
    ];
    const expectedPostLabels = {
        "de.json": "Veröffentlichen",
        "en-gb.json": "Post",
        "fr.json": "Publier",
        "ru.json": "Опубликовать",
        "zh-cn.json": "发布",
        "zh-hk.json": "發布",
        "zh-mo.json": "發佈",
        "zh-tw.json": "發布"
    };
    const expectedDislikeHintLabels = {
        "de.json": "Interaktion durch langes Drücken",
        "en-gb.json": "Long-press interaction",
        "fr.json": "Interaction par appui long",
        "ru.json": "Взаимодействие долгим нажатием",
        "zh-cn.json": "长按交互",
        "zh-hk.json": "長按互動",
        "zh-mo.json": "長按互動",
        "zh-tw.json": "長按互動"
    };
    const expectedAddFriendLabels = {
        "de.json": "Freund hinzufügen",
        "en-gb.json": "Add friend",
        "fr.json": "Ajouter comme ami",
        "ru.json": "Добавить в друзья",
        "zh-cn.json": "加好友",
        "zh-hk.json": "加好友",
        "zh-mo.json": "加好友",
        "zh-tw.json": "加好友"
    };
    const expectedRemoveFriendLabels = {
        "de.json": "Freund entfernen",
        "en-gb.json": "Remove friend",
        "fr.json": "Supprimer cet ami",
        "ru.json": "Удалить из друзей",
        "zh-cn.json": "删除好友",
        "zh-hk.json": "刪除好友",
        "zh-mo.json": "刪除好友",
        "zh-tw.json": "刪除好友"
    };
    const expectedSearchLabels = {
        "de.json": "Suche",
        "en-gb.json": "Search",
        "fr.json": "Recherche",
        "ru.json": "Поиск",
        "zh-cn.json": "搜索",
        "zh-hk.json": "搜尋",
        "zh-mo.json": "搜尋",
        "zh-tw.json": "搜尋"
    };
    const expectedDetailBackLabels = {
        "de.json": "Beitrag",
        "en-gb.json": "Post",
        "fr.json": "Publication",
        "ru.json": "Пост",
        "zh-cn.json": "帖子",
        "zh-hk.json": "貼文",
        "zh-mo.json": "貼文",
        "zh-tw.json": "貼文"
    };
    const expectedDetailBackAriaLabels = {
        "de.json": "Zurück zu den Beiträgen",
        "en-gb.json": "Back to posts",
        "fr.json": "Retour aux publications",
        "ru.json": "Назад к постам",
        "zh-cn.json": "返回帖子",
        "zh-hk.json": "返回貼文",
        "zh-mo.json": "返回貼文",
        "zh-tw.json": "返回貼文"
    };
    const expectedProfileNoDescription = {
        "de.json": "Diese Person hat noch keine Bio eingetragen.",
        "en-gb.json": "They haven't added a bio yet.",
        "fr.json": "Cette personne n’a pas encore renseigné sa bio.",
        "ru.json": "Пользователь ещё не заполнил описание профиля.",
        "zh-cn.json": "TA还没有填写简介",
        "zh-hk.json": "TA尚未填寫簡介",
        "zh-mo.json": "TA還沒有填寫簡介",
        "zh-tw.json": "TA還沒有填寫簡介"
    };
    const expectedProfileNoBadges = {
        "de.json": "Noch keine Abzeichen.",
        "en-gb.json": "No badges yet.",
        "fr.json": "Aucun badge pour le moment.",
        "ru.json": "Пока нет значков.",
        "zh-cn.json": "暂无徽章",
        "zh-hk.json": "暫時沒有徽章",
        "zh-mo.json": "目前沒有徽章",
        "zh-tw.json": "目前沒有徽章"
    };
    const expectedOfficialBadgeLabels = {
        "de.json": "Offiziell verifiziert",
        "en-gb.json": "Officially verified",
        "fr.json": "Vérifié officiellement",
        "ru.json": "Официально подтверждён",
        "zh-cn.json": "官方认证",
        "zh-hk.json": "官方認證",
        "zh-mo.json": "官方認證",
        "zh-tw.json": "官方認證"
    };
    const expectedProfileInfoLabels = {
        "de.json": "Persönliche Informationen",
        "en-gb.json": "Personal information",
        "fr.json": "Informations personnelles",
        "ru.json": "Личная информация",
        "zh-cn.json": "个人信息",
        "zh-hk.json": "個人資料",
        "zh-mo.json": "個人資料",
        "zh-tw.json": "個人資料"
    };
    const expectedTesterBadgeLabels = {
        "de.json": "Offizielles Tester-Abzeichen",
        "en-gb.json": "Official tester badge",
        "fr.json": "Badge officiel de testeur",
        "ru.json": "Официальный значок тестировщика",
        "zh-cn.json": "官方测试员徽标",
        "zh-hk.json": "官方測試員徽標",
        "zh-mo.json": "官方測試員徽標",
        "zh-tw.json": "官方測試員徽章"
    };
    const expectedSponsorBadgeLabels = {
        "de.json": "2026 Sponsor",
        "en-gb.json": "2026 Sponsor",
        "fr.json": "2026 Sponsor",
        "ru.json": "2026 Спонсор",
        "zh-cn.json": "2026 赞助者",
        "zh-hk.json": "2026 贊助者",
        "zh-mo.json": "2026 贊助者",
        "zh-tw.json": "2026 贊助者"
    };
    const expectedTesterTitles = {
        "de.json": "Tester",
        "en-gb.json": "Tester",
        "fr.json": "Testeur",
        "ru.json": "Тестировщик",
        "zh-cn.json": "测试员",
        "zh-hk.json": "測試員",
        "zh-mo.json": "測試員",
        "zh-tw.json": "測試員"
    };
    const expectedSponsorTitles = {
        "de.json": "2026 Sponsor",
        "en-gb.json": "2026 Sponsor",
        "fr.json": "2026 Sponsor",
        "ru.json": "2026 Спонсор",
        "zh-cn.json": "2026 赞助者",
        "zh-hk.json": "2026 贊助者",
        "zh-mo.json": "2026 贊助者",
        "zh-tw.json": "2026 贊助者"
    };
    assert.equal(locales.length, 8);
    for (const locale of locales) {
        const dictionary = JSON.parse(fs.readFileSync(path.join(languageDirectory, locale), "utf8")).community;
        for (const key of requiredKeys) assert.equal(typeof dictionary[key], "string", `${locale} is missing ${key}`);
        assert.equal(dictionary.communityPostAction, expectedPostLabels[locale], `${locale} has an unexpected publish action label`);
        assert.equal(dictionary.communityDislikeLongPressHint, expectedDislikeHintLabels[locale], `${locale} has an unexpected long-press hint`);
        assert.equal(dictionary.communityAddFriend, expectedAddFriendLabels[locale], `${locale} has an unexpected add-friend label`);
        assert.equal(dictionary.communityFriendRemove, expectedRemoveFriendLabels[locale], `${locale} has an unexpected remove-friend label`);
        assert.equal(dictionary.communityNavSearch, expectedSearchLabels[locale], `${locale} has an unexpected search label`);
        assert.equal(dictionary.communityPostDetailBack, expectedDetailBackLabels[locale], `${locale} has an unexpected detail back label`);
        assert.equal(dictionary.communityPostDetailBackToFeed, expectedDetailBackAriaLabels[locale], `${locale} has an unexpected detail back aria-label`);
        assert.equal(dictionary.communityProfileNoDescription, expectedProfileNoDescription[locale], `${locale} has an unexpected empty-profile-description label`);
        assert.equal(dictionary.communityProfileNoBadges, expectedProfileNoBadges[locale], `${locale} has an unexpected no-badges label`);
        assert.equal(dictionary.communityProfileBadgeOfficialVerified, expectedOfficialBadgeLabels[locale], `${locale} has an unexpected official-badge label`);
        assert.equal(dictionary.communityProfileBadgeOfficialEmployee, expectedTesterBadgeLabels[locale], `${locale} has an unexpected tester-badge label`);
        assert.equal(dictionary.communityProfileBadgeCommunityCare, expectedSponsorBadgeLabels[locale], `${locale} has an unexpected sponsor-badge label`);
        assert.equal(dictionary.communityProfileBadgeDetailEmployeeTitle, expectedTesterTitles[locale], `${locale} has an unexpected tester title`);
        assert.equal(dictionary.communityProfileBadgeDetailCareTitle, expectedSponsorTitles[locale], `${locale} has an unexpected sponsor title`);
        assert.ok(dictionary.communityProfileBadgeDetailEmployeeDescription.trim().length > 20, `${locale} is missing the tester description`);
        assert.ok(dictionary.communityProfileBadgeDetailCareDescription.trim().length > 20, `${locale} is missing the sponsor description`);
        assert.equal(dictionary.communityProfileTabDescription, expectedProfileInfoLabels[locale], `${locale} has an unexpected personal information tab label`);
    }
});

test("mobile homepage menu follows an upward swipe in real time and closes by drag distance", () => {
    assert.match(home, /document\.addEventListener\('touchstart'[\s\S]*?window\.innerWidth > 600[\s\S]*?panel\.contains\(event\.target\)/);
    assert.match(home, /document\.addEventListener\('touchmove',[\s\S]*?Math\.abs\(deltaY\) < 6[\s\S]*?deltaY >= 0/);
    assert.match(home, /event\.preventDefault\(\);\s*updateMobileMenuDrag\(start, touch\)/);
    assert.match(home, /panel\.style\.transform = `translateY\(\$\{-start\.offset\}px\)`/);
    assert.match(home, /const shouldOpen = start\.offset < start\.height \* \.5/);
    assert.match(home, /panel\.classList\.toggle\('open', shouldOpen\)/);
    assert.match(home, /button\.setAttribute\('aria-expanded', String\(shouldOpen\)\)/);
    assert.match(home, /panel\.classList\.remove\('dragging'\)/);
});

test("clicking the Community logo scrolls up first, returns to feed without reloading, and keeps feed refresh animation", () => {
    assert.match(home, /@keyframes community-loader-zoom-reverse/);
    assert.match(home, /@keyframes community-loader-logo-reverse/);
    assert.match(home, /logoLink\?\.addEventListener\('click'/);
    assert.match(home, /loading\.classList\.add\('loading-ready', 'is-soft-refresh-reverse'\)/);
    assert.match(home, /loading\.classList\.add\('is-soft-refresh-logo-visible'\)/);
    assert.match(home, /community-loader-zoom-reverse/);
    assert.match(home, /community-loader-logo-reverse/);
    assert.match(home, /if \(pageScrollTop > 0 \|\| contentScrollTop > 0\) \{\s*const scroller = contentScrollTop > 0 \? main : window;\s*scroller\.scrollTo\(/);
    assert.match(home, /const feedLink = document\.querySelector\('\.community-home-bottom-nav-item\[data-community-tab="feed"\]'\);\s*if \(feedLink\) feedLink\.click\(\);\s*else window\.location\.assign\('\/community\?tab=feed'\);/);
    assert.match(home, /const activeTab = currentUrl\.searchParams\.get\('tab'\);\s*const isFeedHome = currentUrl\.pathname === '\/community'\s*&& !currentUrl\.searchParams\.has\('post'\)\s*&& \(!currentUrl\.searchParams\.has\('tab'\) \|\| activeTab === 'feed'\);/);
    assert.match(home, /destination\.location\.reload\(\)/);
    assert.doesNotMatch(home, /community-api\/community-page/);
});

test("the supplied semi-rounded-corner detail page is directly accessible without Community authentication", () => {
    assert.match(semiRoundedCorner, /Semi-rounded Corner on Liuyanlin Community/);
    assert.match(semiRoundedCorner, /<h1 class="main-project-title">Semi-rounded Corner<\/h1>/);
    assert.match(semiRoundedCorner, /<main id="mainContent" inert aria-busy="true">/);
    assert.doesNotMatch(semiRoundedCorner, /community-api\/session|communityAuthReady|community-auth-pending|specialgo|community\/sso\/start|community-api\/register|community-api\/community-page/);
    assert.match(semiRoundedCorner, /const pageUrl = window\.location\.href\.split\('#'\)\[0\]/);
    assert.match(semiRoundedCorner, /fetch\(pageUrl, \{ cache: 'no-store', credentials: 'same-origin' \}\)/);
    assert.match(home, /const apiUrl = '\/community-api\/session'/, "the root Community entry remains protected");
});

test("semi-rounded-corner loads scripts and images from site-root paths when nested under resource/template", () => {
    assert.match(semiRoundedCorner, /new URL\('\/script\/i18n\.js\?v=20261213-dynamic-html-lang-v2', document\.baseURI\)/);
    assert.match(semiRoundedCorner, /<script src="\/script\/language-sync\.js[^>]*data-auto-connect="false"><\/script>/);
    assert.match(semiRoundedCorner, /<script src="\/script\/site-account-avatar\.js/);
    assert.match(semiRoundedCorner, /data-src="\/resource\/community2\.png"/);
    assert.match(semiRoundedCorner, /data-src="\/resource\/under%20logo\.png"/);
    assert.match(semiRoundedCorner, /data-src="\/resource\/untitled\.png"/);
    assert.match(semiRoundedCorner, /src="\/resource\/icon\/mod-loader\/fabric\.png"/);
    assert.match(semiRoundedCorner, /(?:src|data-src)="\/resource\/template\/tmp-alpha\.png"/);
    const localAssetUrls = [...semiRoundedCorner.matchAll(/\b(?:src|data-src|href|data-community-light-src|data-community-dark-src)="([^"]+)"/g)]
        .map(match => match[1])
        .filter(url => !/^(?:[a-z][a-z\d+.-]*:|#|\/)/i.test(url));
    assert.deepEqual(localAssetUrls, [], "all local resource URLs must be root-absolute");
});

test("supplied semi-rounded-corner inline scripts parse successfully", () => {
    assert.ok(semiRoundedCornerInlineScripts.length > 0);
    for (const script of semiRoundedCornerInlineScripts) {
        assert.doesNotThrow(() => new vm.Script(script), "detail-page inline JavaScript must be syntactically valid");
    }
});

test("the content areas follow their light and dark background colors", () => {
    assert.match(home, /#mainContent \{ background-color: #f5f7f9; transition: background-color \.25s ease; \}/);
    assert.match(home, /html\.dark-mode #mainContent \{ background-color: #0C1F30; \}/);
    assert.match(home, /html\.dark-mode,\s*html\.dark-mode body\s*\{ background: #07121C; \}/);
    assert.match(semiRoundedCorner, /html\.dark-mode,\s*html\.dark-mode body\s*\{\s*background: #0C1F30;/);
    assert.match(semiRoundedCorner, /html\.dark-mode #mainContent\s*\{\s*background-color: #0C1F30;/);
    assert.match(home, /html\.dark-mode \.loading-screen\.has-composite-alpha-mask \.loading-backdrop \{ background-color: #07121C; \}/);
    assert.match(home, /html\.dark-mode \.loading-backdrop-cell, html\.dark-mode \.loading-backdrop-center \{ background-color: #07121C; \}/);
    assert.match(home, /html\.dark-mode \.loading-logo-cover \{ background-color: #07121C; \}/);
    assert.match(home, /background: #(?:fff|ffffff);/);
    assert.match(home, /root\.classList\.toggle\('dark-mode', dark\)/);
    assert.match(home, /root\.classList\.toggle\('light-mode', !dark\)/);
});

test("Community refresh initializes language from the saved Community locale snapshot", () => {
    for (const page of [home, protectedCommunity]) {
        assert.match(page, /fetch\('\/community-api\/posts\/profile-preferences'/);
        assert.match(page, /const initialLocale = communityLocale \|\| \(sync && sync\.connected \? sync\.primaryLocale : null\)/);
        assert.match(page, /community-profile-refresh\.js\?v=20261220-manual-snapshot-v1/);
        assert.match(page, /isolatedLocale: true/);
    }
});

test("homepage carries its generic page metadata and theme/i18n bootstrap", () => {
    assert.match(home, /<meta name="theme-color" content="#ffffff">/);
    assert.match(home, /<title>Liuyanlin Community<\/title>/);
    assert.match(home, /script\/language-sync\.js\?v=20261228-origin-sync-v2/);
    assert.match(home, /script\/i18n\.js\?v=20261221-community-push-setup-v1/);
    assert.doesNotMatch(home, /Semi-rounded Corner on Liuyanlin Community|Liuyanlin Community 上的 Semi-rounded Corner/);
    assert.doesNotMatch(home, /communityRegistrationPanel|community-api\/register|community-message-panel/);
});

test("Community entry routes normalize .html to the extensionless /community path", () => {
    assert.match(home, /window\.location\.pathname === '\/community\.html'/);
    assert.match(home, /replaceState\(window\.history\.state, '', `\/community/);
    assert.match(protectedCommunity, /next=%2Fcommunity/);
    assert.match(protectedCommunity, /<a href="\/community" id="communityLogoLink"/);
    for (const page of [home, protectedCommunity]) {
        assert.doesNotMatch(page, /href=["'](?:\.\/)?community\.html["']/);
        assert.doesNotMatch(page, /next=community\.html/);
    }
});

test("all homepage inline JavaScript parses successfully", () => {
    assert.ok(inlineScripts.length > 0, "inline scripts must exist");
    for (const [index, script] of inlineScripts.entries()) {
        assert.doesNotThrow(() => new vm.Script(script, { filename: `community.html:inline-${index + 1}` }));
    }
    assert.doesNotThrow(() => new vm.Script(feedScript, { filename: "community-home-feed-footer.js" }));
});

test("Community feed, friend, group, notification, and search tabs have direct URLs, SPA routing, and localized states", () => {
    for (const [tab, viewId] of [
        ["feed", null], ["friend", "communityFriendTabView"], ["group", "communityGroupTabView"],
        ["notification", "communityNotificationTabView"], ["search", "communitySearchTabView"]
    ]) {
        if (tab !== "notification") assert.match(home, new RegExp(`href="/community\\?tab=${tab}" data-community-tab="${tab}"`));
        if (viewId) assert.match(home, new RegExp(`id="${viewId}"[^>]*hidden`));
    }
    assert.match(home, /id="communityNotificationsButton"/);
    assert.doesNotMatch(home, /data-community-tab="notification"/, "notifications should not add a bottom navigation item");
    assert.match(home, /<section class="community-tab-page" id="communityFriendTabView" hidden>[\s\S]*?<nav class="community-friend-options"/);
    assert.match(home, /id="communityFriendListPanel" hidden>[\s\S]*id="communityFriendStatus"[\s\S]*id="communityFriendRetry"[\s\S]*id="communityFriendList" aria-live="polite"/);
    assert.match(home, /<div class="community-friend-list-panel" id="communityFriendSearchPanel" hidden>[\s\S]*?<h2 class="community-friend-search-heading" data-i18n="communityFriendSearchHeading">查找你认识的好友<\/h2>[\s\S]*?<div class="community-friend-search-control" id="communityFriendSearchControl">\s*<input class="community-home-button community-home-button-secondary community-home-compose-trigger community-home-example-button community-friend-search-input" id="communityFriendSearchInput" type="search"[^>]*data-i18n-placeholder="communityFriendSearchPlaceholder"[^>]*>\s*<span class="community-friend-search-underline" id="communityFriendSearchUnderline" aria-hidden="true" hidden><\/span>\s*<\/div>/);
    assert.match(home, /\.community-friend-search-heading \{[^}]*text-align: center;/, "friend search heading should be centered");
    assert.match(home, /\.community-friend-search-input \{[^}]*width: 100%;[^}]*min-height: 48px;[^}]*text-align: left;/, "friend search should be taller without increasing its width");
    assert.match(home, /\.community-friend-search-underline \{ position: absolute; z-index: 1; top: calc\(50% \+ 8px\); right: 15px; left: 15px; height: 2px; background: #66B5F6;/, "the blue line should extend from the text start to the inside end of the search control");
    assert.match(home, /\.community-friend-search-underline\[hidden\] \{ display: none !important; \}/, "the underline should disappear immediately when not focused");
    assert.match(feedScript, /communityFriendSearchUnderline\.hidden = false/);
    assert.match(feedScript, /communityFriendSearchUnderline\.hidden = true/);
    assert.match(feedScript, /communityFriendSearchInput\.addEventListener\('blur', hideFriendSearchUnderline\)/);
    assert.match(feedScript, /hideFriendSearchUnderline\(\);\s*if \(document\.activeElement === communityFriendSearchInput\) communityFriendSearchInput\.blur\(\)/, "an outside press must hide the line and synchronize input focus");
    assert.match(feedScript, /document\.addEventListener\('pointerdown', handleFriendSearchPointerStart, true\)/);
    assert.match(feedScript, /document\.addEventListener\('touchstart', handleFriendSearchPointerStart, \{ capture: true, passive: true \}\)/);
    assert.match(feedScript, /window\.addEventListener\('blur', hideFriendSearchUnderline\)/);
    assert.doesNotMatch(home, /community-friend-search-input:focus \{[^}]*box-shadow:\s*inset/, "focus should not use a transitioning inset shadow that can flash on blur");
    assert.doesNotMatch(home, /data-community-tab="friend-search"/, "friend search should remain inside the Friend tab, not become a bottom navigation tab");
    assert.match(feedScript, /if \(communityFriendSearchPanel\) communityFriendSearchPanel\.hidden = selectedFriendOption !== 'search';/);
    assert.doesNotMatch(home, /id="communityFriendEmpty"|data-i18n="communityFriendEmpty(?:Title|Description)"/, "the friend list should not render an empty-state card");
    assert.match(home, /\.community-friend-list-panel \{[^}]*margin-top: 56px;/, "the friend list panel should retain its original spacing below the option row");
    assert.match(feedScript, /createCommunityFriendSection\('communityFriendSectionContacts', 'communityFriendContactsEmpty'\)/, "the Contacts section should use its matching empty-state prompt");
    assert.match(feedScript, /if \(communicationEmptyMessage\) communicationEmptyMessage\.hidden = friendsToRender\.length > 0;/, "the Contacts empty-state prompt should only appear when there are no friends");
    assert.match(home, /\.community-friend-section-heading \{[^}]*text-align: center;/, "friend category headings should be centered");
    assert.match(home, /\.community-friend-contact-layout \{[^}]*grid-template-columns: minmax\(0, 1fr\) 30px;[^}]*\}/, "the contact list should reserve a narrow right-side alphabet rail");
    assert.match(home, /\.community-friend-contact-groups \{ display: grid; gap: 34px;/, "nickname letter groups should have visibly more separation than the 11px card gap");
    assert.match(home, /\.community-friend-alphabet \{ position: fixed;[^}]*align-self: start; display: flex;/, "the alphabet rail should remain fixed to the viewport instead of following list bounce");
    assert.match(home, /--community-friend-alphabet-left/, "the fixed rail should retain its dynamic horizontal alignment with the contact column");
    assert.match(home, /\.community-friend-alphabet-link:disabled \{[^}]*cursor: default;/);
    assert.match(home, /\.community-friend-alphabet-link:focus-visible \{ outline: 2px solid #bd5c0d;/);
    assert.match(home, /html\.dark-mode \.community-friend-alphabet-link:hover:not\(:disabled\) \{ background: transparent; color: #ffd1ad; \}/);
    assert.match(home, /\.community-friend-avatar, \.community-friend-avatar \* \{ -webkit-touch-callout: none; -webkit-user-select: none; -moz-user-select: none; user-select: none; \}/, "friend avatars should not open text-selection callouts when pressed");
    assert.match(home, /\.community-friend-avatar-platform \{ border-color: #e0e7ec; border-radius: 50%; background: #fff; \}/, "the Echo Platforms support avatar container should be circular");
    assert.match(feedScript, /if \(communityFriendListPanel\) communityFriendListPanel\.hidden = activeTab !== 'friend';/,
        "friend contacts should remain visible while switching among Friend sidebar options");
    assert.match(home, /#communityFriendTabView \{ position: relative; \}/);
    assert.match(home, /\.community-friend-options \{ position: absolute; z-index: 9001; top: -4px; left: 50%;[^}]*transform: translate\(-50%, -50%\); \}/, "friend option buttons should stay in their original spot while scrolling with the tab");
    assert.match(home, /@media \(max-width: 600px\) \{ #communityFriendTabView \.community-friend-options \{ top: 8px; \} \}/, "mobile friend option buttons should preserve their original offset");
    assert.match(home, /\.community-friend-option-heading \{ display: none; \}/,
        "the static Friend heading should stay hidden on mobile so the original Friend button remains");
    assert.match(home, /\.community-home-button\.community-home-example-button,\s*\.community-home-button\.community-home-button-secondary\.community-home-compose-trigger \{\s*border: 2px solid #FFB380; background-color: #FFDAB9; color: #E67E22;/);
    assert.match(home, /\.community-home-button\.community-friend-option-link \{[^}]*display: flex; flex: 0 1 auto;[^}]*width: max-content; max-width: 44px; height: 44px; min-width: 44px; min-height: 44px; gap: 0; padding: 0; border-radius: 50%; overflow: hidden;[^}]*transition: max-width \.4s ease-in-out/);
    assert.match(home, /\.community-home-button\.community-friend-option-link\[aria-current="page"\] \{ max-width: 160px; gap: 8px; justify-content: flex-start; padding-inline: 10px; border-radius: 999px; \}/);
    assert.match(home, /\.community-friend-option-label \{[^}]*max-width: 0;[^}]*opacity: 0;/);
    assert.match(home, /\.community-friend-option-link\[aria-current="page"\] \.community-friend-option-label \{ max-width: 120px; opacity: 1; transform: translateX\(0\); \}/);
    assert.match(home, /\.community-home-button\.community-friend-option-link \{ --community-friend-active-background: #FFC38D; --community-friend-active-border: #FF9C5A; --community-friend-active-color: #E67E22; --community-friend-active-shadow: 0 2px 6px rgba\(255,218,185,\.5\);/);
    assert.match(home, /\.community-home-button\.community-home-example-button\.community-friend-option-link\[aria-current="page"\]:not\(:disabled\),[\s\S]*?\.community-home-button\.community-home-example-button\.community-friend-option-link\.is-touch-pressed:not\(:disabled\) \{ border-color: var\(--community-friend-active-border\); background-color: var\(--community-friend-active-background\);/);
    assert.match(home, /html\.dark-mode \.community-home-button\.community-friend-option-link \{ --community-friend-active-background: #FFCF97; --community-friend-active-border: #FF8142; --community-friend-active-color: #E67E22; --community-friend-active-shadow: 0 2px 6px rgba\(255,218,185,\.5\);/);
    assert.match(home, /html\.dark-mode \.community-home-button\.community-home-example-button\.community-friend-option-link\[aria-current="page"\]:not\(:disabled\) \{ border-color: var\(--community-friend-active-border\); background-color: var\(--community-friend-active-background\);/);
    assert.match(home, /html\.dark-mode \.community-home-button\.community-home-example-button\.community-friend-option-link\.is-touch-pressed:not\(:disabled\) \{ border-color: var\(--community-friend-active-border\); background-color: var\(--community-friend-active-background\);/);
    assert.match(home, /class="community-home-button community-home-example-button community-friend-option-link" href="\/community\?tab=friend&amp;option=friend"/);
    assert.match(home, /\.community-friend-options, \.community-friend-option-link, \.community-friend-option-icon \{ -webkit-user-select: none; -moz-user-select: none; user-select: none; -webkit-touch-callout: none; \}/);
    assert.match(home, /\.community-friend-option-icon \{[^}]*-webkit-mask-image: var\(--community-friend-option-icon-mask\); mask-image: var\(--community-friend-option-icon-mask\);/);
    assert.match(home, /\.community-profile-example-icon \{[^}]*background-color: currentColor;/);
    assert.match(home, /#communityFriendTabView \.community-friend-heading-row \.community-friend-option-link\[data-community-friend-option="setting"\]:active:not\(:disabled\),\s*#communityFriendTabView \.community-friend-heading-row \.community-friend-option-link\[data-community-friend-option="setting"\]\.is-touch-pressed:not\(:disabled\) \{ transform: translate\(2px, 2px\); filter: none; \}/);
    for (const [option, icon] of [["friend", "person-fill"], ["request", "envelope-fill"], ["search", "search"], ["setting", "gear-fill"]]) {
        assert.match(home, new RegExp(`href="\/community\\?tab=friend&amp;option=${option}" data-community-friend-option="${option}"`));
        assert.match(home, new RegExp(`class="community-profile-example-icon community-friend-option-icon" style="--community-friend-option-icon-mask: url\\('\/resource\\/icon\\/bootstrap-icons\\/${icon}\\.svg'\\)" aria-hidden="true"`));
    }
    for (const labelKey of ["communityFriendOptionLabelFriend", "communityFriendOptionLabelRequest", "communityFriendOptionLabelSearch", "communityFriendOptionLabelSetting"]) {
        assert.match(home, new RegExp(`data-i18n="${labelKey}" aria-hidden="true">[^<]+<\\/span>`));
    }
    assert.match(feedScript, /function communityFriendOptionFromLocation\(\)/);
    assert.match(feedScript, /function handleCommunityFriendOptionNavigation\(event\)/);
    assert.match(feedScript, /communityFriendOptionLinks\.forEach\(bindExampleButtonFeedback\)/);
    assert.match(feedScript, /document\.addEventListener\('click', handleCommunityFriendOptionNavigation\)/);
    assert.match(feedScript, /communityView: 'friend', communityTab: 'friend', communityDetailPostId: null/);
    assert.match(home, /data-i18n-aria-label="communityFriendRequestsOption"/);
    assert.match(home, /<div class="community-friend-requests-empty" id="communityFriendRequestsEmpty" role="status" aria-live="polite" hidden>\s*<p data-i18n="communityFriendRequestsEmptyInvitations">没有未决的邀请<\/p>\s*<\/div>/);
    assert.doesNotMatch(home, /data-i18n="communityFriendRequestsEmptyApplications"/);
    assert.match(home, /#communityFriendTabView \.community-friend-requests-empty p \{[^}]*pointer-events: auto;[^}]*-webkit-user-select: text;[^}]*user-select: text;/);
    assert.match(home, /#communityFriendTabView \.community-friend-requests-empty \{ position: fixed; top: var\(--community-navbar-height\); right: 0; bottom: calc\(60px \+ env\(safe-area-inset-bottom, 0px\)\); left: 0;[^}]*display: grid; place-items: center;/);
    assert.match(home, /@media \(min-width: 768px\) and \(hover: hover\) and \(pointer: fine\) \{\s*#communityFriendTabView \{ isolation: isolate; \}\s*#communityFriendTabView \.community-friend-requests-empty \{ bottom: 0; left: 300px; \}/);
    assert.match(feedScript, /communityFriendRequestsEmpty\.hidden = list\.children\.length > 0/);
    assert.match(feedScript, /if \(communityFriendRequestsEmpty\) communityFriendRequestsEmpty\.hidden = true/);
    assert.match(home, /<div class="community-tab-empty-state" id="communityNotificationEmpty" role="status" hidden>/);
    assert.match(home, /<section class="community-tab-page" id="communitySearchTabView" aria-labelledby="communitySearchTabHeading" hidden>[\s\S]*search\.svg[\s\S]*data-i18n="communityNavSearch"[\s\S]*data-i18n="communitySearchPageDescription"/);
    assert.match(feedScript, /communityBottomTabViewSnapshots = new Map\(\)/);
    assert.match(feedScript, /communityBottomTabLinks\.includes\(link\)/);
    assert.match(feedScript, /communityBottomTabViewSnapshots\.set\(currentTab/);
    assert.match(feedScript, /communityBottomTabViewSnapshots\.get\(tab\)/);
    assert.match(feedScript, /document\.querySelectorAll\('\.community-home-bottom-nav-item\[data-community-tab\]'\)[\s\S]*?link\.dataset\.communityTab === requestedTab/);
    assert.match(feedScript, /requestedTab === 'notification'\) return 'notification'/);
    assert.match(feedScript, /new URL\('\/community\?tab=notification', window\.location\.origin\)/);
    assert.match(feedScript, /function loadCommunityNotifications\(force = false\)/);
    assert.match(home, /\.community-home-bottom-nav-inner \{[^}]*border-radius: 999px;[^}]*backdrop-filter: blur\(18px\)/);
    assert.match(home, /@media \(min-width: 768px\) \{[\s\S]*?\.community-home-bottom-nav \{[^}]*top: calc\(var\(--community-navbar-height\) \/ 2\);[^}]*left: 50%;[^}]*transform: translate\(-50%, -50%\);/,
        'desktop navigation should be centered inside the top navbar');
    assert.match(home, /\.community-home-bottom-nav-icon \{[^}]*border-radius: 50%; background: rgba\(115,130,140,\.09\);/,
        'the existing circular icon background should remain the mobile baseline');
    assert.match(home, /\.community-home-bottom-nav-item\[data-community-tab="feed"\] \.community-home-bottom-nav-icon,[\s\S]*?\.community-home-bottom-nav-item\[data-community-tab="group"\]\[aria-current="page"\] \.community-home-bottom-nav-icon \{ background: transparent; box-shadow: none; \}/,
        'all three desktop navigation icons should stay free of circular backgrounds, including the selected icon');
    assert.match(home, /\.community-home-bottom-nav-item \{[^}]*min-height: 48px; padding: 4px 8px;/,
        'enlarging the icons should not increase the navigation links’ hit area');
    assert.match(home, /\.community-home-bottom-nav-icon \{[^}]*place-items: center; width: 36px; height: 36px;/,
        'the enlarged image should remain centered in the unchanged 36px icon box');
    assert.match(home, /@media \(min-width: 768px\) and \(hover: hover\) and \(pointer: fine\) \{[\s\S]*?\.community-home-bottom-nav-item\[data-community-tab="feed"\] \.community-home-bottom-nav-icon img,\s*\.community-home-bottom-nav-item\[data-community-tab="friend"\] \.community-home-bottom-nav-icon img,\s*\.community-home-bottom-nav-item\[data-community-tab="group"\] \.community-home-bottom-nav-icon img \{ width: 24px; height: 24px; \}/,
        'only the three desktop navigation icons should be enlarged to 24px');
    assert.match(home, /@media \(min-width: 768px\) and \(hover: hover\) and \(pointer: fine\) \{[\s\S]*?\.community-home-bottom-nav-item\[data-community-tab="feed"\] \.community-home-bottom-nav-icon img,\s*\.community-home-bottom-nav-item\[data-community-tab="friend"\] \.community-home-bottom-nav-icon img,\s*\.community-home-bottom-nav-item\[data-community-tab="group"\] \.community-home-bottom-nav-icon img \{ transition: opacity \.18s ease, transform \.18s ease; \}/,
        'desktop nav icon color filters should switch immediately without interpolating through intermediate hues');
    assert.match(home, /\.community-home-bottom-nav-item\[aria-current="page"\] \.community-home-bottom-nav-icon img,\s*html\.dark-mode \.community-home-bottom-nav-item\[aria-current="page"\] \.community-home-bottom-nav-icon img \{ opacity: 1; filter: brightness\(0\) saturate\(100%\) invert\(59%\) sepia\(78%\) saturate\(1050%\) hue-rotate\(346deg\) brightness\(96%\) contrast\(92%\); \}/,
        'only the selected desktop icon should become orange in both color schemes');
    assert.match(home, /\.community-home-bottom-nav \.community-home-bottom-nav-inner \{[^}]*border-color: transparent !important; background: transparent !important; background-image: none !important; box-shadow: none !important;[^}]*backdrop-filter: none;/,
        'desktop navigation should remove the entire connected pill backdrop while preserving the mobile baseline');
    assert.match(home, /\.community-home-bottom-nav-item\[aria-current="page"\]::after \{[^}]*right: 0; bottom: 0; left: 0;[^}]*background: #e98232;/,
        'the existing item underline should remain as a coarse-pointer fallback');
    assert.match(home, /\.community-home-bottom-nav-inner::after \{[^}]*width: var\(--community-nav-underline-width, 0px\);[^}]*height: 2px;[^}]*transform: translateX\(var\(--community-nav-underline-x, 0px\)\);[^}]*transition: transform \.28s cubic-bezier\(\.2,\.8,\.2,1\), width \.28s cubic-bezier\(\.2,\.8,\.2,1\)/,
        'fine-pointer desktop navigation should use a shared sliding underline');
    assert.match(home, /\.community-home-bottom-nav-item\[aria-current="page"\]::after \{ display: none; \}/,
        'the item underline should be replaced by the shared indicator on desktop');
    assert.match(feedScript, /function updateCommunityBottomNavUnderline\(activeLink\) \{[\s\S]*?setProperty\('--community-nav-underline-x'/,
        'the active item should position the shared underline');
    assert.match(feedScript, /function setCommunityBottomTabCurrent\(tab\) \{[\s\S]*?updateCommunityBottomNavUnderline\(selectedLink\)/,
        'tab changes should animate the underline to the newly selected item');
    assert.match(feedScript, /window\.addEventListener\('resize', \(\) => updateCommunityBottomNavUnderline\(\), \{ passive: true \}\)/,
        'the underline position should remain synchronized when the viewport resizes');
    assert.match(home, /\.community-home-nav-tooltip \{[^}]*transition: left \.24s cubic-bezier\(\.2,\.8,\.2,1\)/,
        'the shared desktop tooltip should smoothly follow the hovered item');
    assert.match(home, /\.community-home-nav-tooltip-text\.is-fading \{[^}]*opacity: 0;/,
        'the shared tooltip label should fade while changing');
    assert.match(home, /\.community-home-nav-tooltip \{ position: fixed; top: 0; left: 0; z-index: 2147483647;/,
        'the desktop tooltip should sit above page buttons');
    assert.match(home, /\.community-home-nav-tooltip \{ display: none; \}/,
        'the shared tooltip should not affect mobile layout');
    assert.match(feedScript, /initializeCommunityDesktopNavTooltip\(\)/);
    assert.match(feedScript, /showTimer = window\.setTimeout\(\(\) => \{[\s\S]*?\}, 1000\)/,
        'the shared desktop tooltip should keep the one-second initial hover delay');
    assert.match(feedScript, /document\.body\.append\(tooltip\)/);
    assert.match(feedScript, /tooltip\.style\.left = `\$\{linkRect\.left \+ linkRect\.width \/ 2\}px`/);
    assert.match(feedScript, /tooltip\.style\.top = `\$\{navRect\.bottom \+ 8\}px`/);
    assert.match(feedScript, /nav\.addEventListener\('click', event => \{[\s\S]*?dismissTooltip\(\);[\s\S]*?\}, true\)/,
        'clicking a navigation option should dismiss its tooltip');
    assert.match(feedScript, /tooltipText\.classList\.add\('is-fading'\)/);
    assert.match(home, /\.community-home-bottom-nav \{[^}]*bottom: 0;/,
        'the base/mobile navigation should remain fixed at the bottom');
    assert.match(feedScript, /document\.addEventListener\('click', handleCommunityTabNavigation\)/);
    assert.match(feedScript, /window\.history\.pushState\(historyStateWith\(\{ communityView: tab, communityTab: tab/);
    assert.match(feedScript, /window\.addEventListener\('popstate', handleCommunityPopstate\)/);
    assert.match(home, /@media \(min-width: 768px\) and \(hover: hover\) and \(pointer: fine\) \{\s*html\.has-community-scrollbars, html\.has-community-scrollbars body, html\.has-community-scrollbars #mainContent \{ scrollbar-width: none; -ms-overflow-style: none; \}/);
    assert.match(home, /\.community-scrollbar \{ position: absolute; z-index: 1; top: 16px; right: 8px; bottom: 16px; display: block; width: 14px;/);

    const routeSource = feedScript.match(/function communityTabFromLocation\(\) \{[\s\S]*?\n    \}/);
    assert.ok(routeSource, "tab route parser should exist");
    const mockWindow = { location: { href: "https://example.test/community?tab=feed" } };
    const mockBottomTabs = ["feed", "friend", "group", "search", "bookmarks"]
        .map(communityTab => ({ dataset: { communityTab } }));
    const routeParser = vm.runInNewContext(`(${routeSource[0]})`, {
        URL, window: mockWindow, document: { querySelectorAll: () => mockBottomTabs }
    });
    for (const [query, expected] of [
        ["?tab=feed", "feed"], ["?tab=friend", "friend"], ["?tab=group", "group"],
        ["?tab=notification", "notification"], ["?tab=search", "search"], ["?tab=friend&option=search", "friend"], ["?tab=bookmarks", "bookmarks"],
        ["?tab=friends", "friend"], ["?tab=groups", "group"], ["", "feed"]
    ]) {
        mockWindow.location.href = `https://example.test/community${query}`;
        assert.equal(routeParser(), expected);
    }

    const localeFiles = fs.readdirSync(path.join(root, "resource/language")).filter(file => file.endsWith(".json"));
    assert.equal(localeFiles.length, 8);
    const emptyStateKeys = [
        "communityFriendRequestsOption",
        "communityFriendOptionLabelFriend", "communityFriendOptionLabelRequest", "communityFriendOptionLabelSearch", "communityFriendOptionLabelSetting", "communityFriendSearchHeading", "communityFriendSearchPlaceholder",
        "communityFriendLoading", "communityFriendLoadError", "communityFriendPageDescription",
        "communityFriendSectionService", "communityFriendSectionPinned", "communityFriendSectionContacts", "communityFriendPinnedEmpty", "communityFriendContactsEmpty",
        "communityPlatformSupportDescription", "communityPlatformSupportLink",
        "communityGroupPageDescription", "communityGroupEmptyTitle", "communityGroupEmptyDescription",
        "communityNotificationPermissionTitle", "communityNotificationPermissionDescription",
        "communityNotificationPermissionUnsupported", "communityNotificationPermissionBlocked",
        "communityNotificationPermissionAllow", "communityNotificationPermissionClose",
        "communityNotificationEmptyTitle", "communityNotificationEmptyDescription",
        "communityFriendRequestsEmptyInvitations"
    ];
    for (const file of localeFiles) {
        const dictionary = JSON.parse(fs.readFileSync(path.join(root, "resource/language", file), "utf8"));
        for (const key of emptyStateKeys) assert.ok(dictionary.community[key], `${file} is missing ${key}`);
    }
    const zhCn = JSON.parse(fs.readFileSync(path.join(root, "resource/language/zh-cn.json"), "utf8")).community;
    const enGb = JSON.parse(fs.readFileSync(path.join(root, "resource/language/en-gb.json"), "utf8")).community;
    assert.deepEqual([zhCn.communityFriendOptionLabelFriend, zhCn.communityFriendOptionLabelRequest, zhCn.communityFriendOptionLabelSearch, zhCn.communityFriendOptionLabelSetting], ["好友", "申请", "搜索", "设置"]);
    assert.deepEqual([enGb.communityFriendOptionLabelFriend, enGb.communityFriendOptionLabelRequest, enGb.communityFriendOptionLabelSearch, enGb.communityFriendOptionLabelSetting], ["Friend", "Request", "Search", "Setting"]);
    assert.deepEqual([zhCn.communityFriendSearchHeading, zhCn.communityFriendSearchPlaceholder], ["查找你认识的好友", "输入用户名或昵称"]);
    assert.deepEqual([enGb.communityFriendSearchHeading, enGb.communityFriendSearchPlaceholder], ["Find friends you know", "Enter a username or nickname"]);
});


test("copying the profile username includes the @ prefix when word selection omits it", () => {
    assert.match(home, /\.community-profile-username \{[^}]*-webkit-user-select: text; user-select: text;/);
    const handlerSource = feedScript.match(/function preserveProfileHandlePrefixOnCopy\(event\) \{[\s\S]*?\n    \}/);
    assert.ok(handlerSource, "profile handle copy handler should exist");

    const textNode = {};
    const handle = {
        textContent: "@alice",
        contains: node => node === textNode
    };
    const selection = {
        isCollapsed: false,
        anchorNode: textNode,
        focusNode: textNode,
        toString: () => "alice"
    };
    const copyHandler = vm.runInNewContext(`(${handlerSource[0]})`, {
        window: { getSelection: () => selection },
        document: { querySelector: selector => selector === ".community-profile-username" ? handle : null }
    });
    let clipboardText = null;
    let defaultPrevented = false;
    copyHandler({
        clipboardData: { setData: (type, value) => { if (type === "text/plain") clipboardText = value; } },
        preventDefault: () => { defaultPrevented = true; }
    });
    assert.equal(clipboardText, "@alice");
    assert.equal(defaultPrevented, true);

    selection.toString = () => "lic";
    clipboardText = null;
    defaultPrevented = false;
    copyHandler({
        clipboardData: { setData: (type, value) => { if (type === "text/plain") clipboardText = value; } },
        preventDefault: () => { defaultPrevented = true; }
    });
    assert.equal(clipboardText, null, "partial username selections remain unchanged");
    assert.equal(defaultPrevented, false);
});


test("zero post counters are hidden and comment loading has no visible prompt", () => {
    assert.match(feedScript, /countElement\.hidden = !hasCount/);
    assert.match(feedScript, /count\.hidden = !\(Number\.isSafeInteger\(Number\(value\)\) && Number\(value\) > 0\)/);
    assert.doesNotMatch(feedScript, /views\.hidden = !hasViews/);
    assert.match(feedScript, /viewTooltip\.textContent = `\$\{translate\('communityPostViews'\)\}：\$\{formattedCount\(post\.viewCount\)\}`/);
    assert.doesNotMatch(feedScript, /translate\('communityPostCommentsLoading'\)/);
    assert.doesNotMatch(feedScript, /loading\.className = 'community-home-comments-empty'/);
});

test("selected like, dislike, and bookmark actions use their filled Bootstrap icons", () => {
    const selectedIcons = [
        ["community-home-post-action-like", "community-home-post-footer-icon-like", "hand-thumbs-up-fill"],
        ["community-home-post-action-dislike", "community-home-post-footer-icon-dislike", "hand-thumbs-down-fill"],
        ["community-home-post-action-save", "community-home-post-footer-icon-save", "star-fill"]
    ];
    for (const [actionClass, iconClass, iconName] of selectedIcons) {
        const selector = `\\.${actionClass}\\.is-selected \\.${iconClass}`;
        const rule = new RegExp(`${selector} \\{[^}]*${iconName}\\.svg`);
        assert.match(home, rule);
        assert.match(fs.readFileSync(path.join(root, `resource/icon/bootstrap-icons/${iconName}.svg`), "utf8"), /<svg/);
    }
});


test("sharing disables the complete action row and uses the filled share icon while pending", () => {
    assert.match(feedScript, /const actionRowPending = state\.reactionPending \|\| state\.bookmarkPending \|\| state\.sharing/);
    assert.match(feedScript, /button\.classList\.toggle\('is-sharing', state\.sharing\)/);
    assert.match(home, /community-home-post-action-share\.is-sharing \.community-home-post-footer-icon-share \{[^}]*share-fill\.svg/);
    assert.match(fs.readFileSync(path.join(root, "resource/icon/bootstrap-icons/share-fill.svg"), "utf8"), /<svg/);
});


test("view count opens a right-pointing localized tooltip and dismisses accessibly", () => {
    assert.match(feedScript, /views\.setAttribute\('aria-expanded', 'false'\)/);
    assert.match(feedScript, /viewTooltip\.setAttribute\('role', 'tooltip'\)/);
    assert.match(feedScript, /views\.setAttribute\('aria-controls', viewTooltip\.id\)/);
    assert.match(feedScript, /translate\('communityPostViews'\)}：\$\{formattedCount\(post\.viewCount\)\}/);
    assert.match(feedScript, /event\.key !== 'Escape'/);
    assert.match(home, /community-home-post-meta-tooltip \{ position: absolute; top: 50%; left: 30px/);
    assert.match(home, /community-home-post-meta-tooltip::before \{ position: absolute; top: 50%; left: -6px/);
    assert.doesNotMatch(home, /\.community-home-post-meta-tooltip \{[^}]*overflow: auto/);
    assert.match(home, /background: #fff7f0; color: #9b4f1c; box-shadow: 0 5px 16px rgba\(70,42,20,\.2\)/);
    assert.match(home, /transition: opacity \.14s ease, transform \.14s ease/);
    assert.match(feedScript, /target\.closest\('\.community-home-post-meta-tooltip'\)\) return/);
    assert.match(feedScript, /document\.addEventListener\('scroll',[\s\S]*?setPostMetaTooltipOpen\(metric, false\)/);
    assert.match(feedScript, /viewTooltipScrollGestureUntil = target instanceof Element && target\.closest\('\.community-home-post-meta-tooltip'\)/);
});


test("profile post pagination has a visually hidden automatic sentinel and a visible fallback", () => {
    assert.match(home, /\.community-profile-posts-more\[hidden\]\s*\{\s*display:\s*none;/);
    assert.match(home, /\.community-profile-posts-more\.is-auto-load\s*\{[^}]*opacity:\s*0;[^}]*pointer-events:\s*none;/);
    assert.match(feedScript, /className = 'community-profile-posts-status'/);
    assert.match(feedScript, /className = 'community-home-posts community-profile-posts'/);
    assert.match(feedScript, /list\.setAttribute\('role', 'feed'\)/);
});


test("Community navbar places an accessible circular bell button beside the account avatar", () => {
    const notificationButton = /<button class="community-notification-button" id="communityNotificationsButton" type="button" aria-label="Notifications" data-i18n-aria-label="communityNotifications"><img src="\/resource\/icon\/bootstrap-icons\/bell\.svg" alt="" aria-hidden="true"><\/button>\s*(?:<div class="site-account-avatar-fallback"[^>]*>[\s\S]*?<\/div>\s*)?<img class="site-account-avatar"/;
    assert.match(home, notificationButton);
    assert.match(protectedCommunity, notificationButton);
    for (const page of [home, protectedCommunity]) {
        assert.match(page, /\.site-account-avatar \{[^}]*width: 2\.375rem; height: 2\.375rem;[^}]*border: 1px solid/);
        assert.match(page, /\.community-notification-button \{[^}]*right: calc\(7rem \+ 5px\);[^}]*box-sizing: border-box; width: 2\.5rem; height: 2\.5rem;[^}]*border-radius: 50%;[^}]*background: rgba\(115,130,140,\.09\);/);
        assert.match(page, /\.community-notification-button:hover \{ background: rgba\(115,130,140,\.16\);/);
        assert.match(page, /\.community-notification-button\.is-active \{ background: #e98232; \}/);
        assert.match(page, /html\.dark-mode \.community-notification-button \{ background: rgba\(169,185,196,\.1\); \}/);
        assert.match(page, /html\.dark-mode \.community-notification-button:hover \{ background: rgba\(169,185,196,\.16\);/);
        assert.match(page, /html\.dark-mode \.community-notification-button\.is-active \{ background: #d9772b; \}/);
    }
    assert.ok(fs.existsSync(path.join(root, "resource/icon/bootstrap-icons/bell.svg")), "the Bootstrap bell SVG should exist");
});

test("desktop navbar search is a display-only input and mobile navigation remains unchanged", () => {
    assert.match(home, /<div class="community-navbar-brand-group">\s*<a href="\/community" id="communityLogoLink"[\s\S]*?<\/a>\s*<input class="community-navbar-search-input" id="communityHeaderSearchInput" type="search" autocomplete="off" placeholder="搜索 Liuyanlin Community" data-i18n-placeholder="communityNavSearchPlaceholder" aria-label="搜索" data-i18n-aria-label="communityNavSearch">\s*<\/div>/);
    assert.match(home, /\.community-navbar-brand-group \{ display: contents; \}/, "the brand wrapper should not alter the mobile navbar layout");
    assert.match(home, /\.community-navbar-search-input \{ display: none; \}/, "the new input should be hidden outside the desktop fine-pointer media query");
    assert.match(home, /@media \(min-width: 768px\) and \(hover: hover\) and \(pointer: fine\) \{\s*\.community-navbar-brand-group \{ display: flex;/);
    assert.match(home, /width: clamp\(64px, calc\(50vw - 302px\), 240px\); min-width: 64px; height: calc\(var\(--community-navbar-height\) - 16px\);/,
        "the desktop search field should resize responsively up to 240px and keep 8px top/bottom insets");
    assert.match(home, /\.community-navbar-search-input::-webkit-search-cancel-button \{[^}]*filter: brightness\(0\) saturate\(100%\) invert\(59%\) sepia\(78%\) saturate\(1050%\) hue-rotate\(346deg\) brightness\(96%\) contrast\(92%\);/,
        "the native search clear button should be orange");
    assert.match(home, /\.community-navbar-brand-group:has\(\.community-navbar-search-input:focus\) #communityLogoLink \{ transform: translateX\(calc\(-100% - 16px\)\); opacity: 0; pointer-events: none; \}/,
        "focusing the desktop search field should slide the logo off the left edge and hide it");
    assert.match(home, /\.community-navbar-brand-group:has\(\.community-navbar-search-input:focus\) \.community-navbar-search-input \{ width: calc\(clamp\(64px, calc\(50vw - 302px\), 240px\) \+ 146\.4093px\); transform: translateX\(-146\.4093px\); \}/,
        "the focused search field should preserve its right edge and leave an 8px inset at the left viewport edge");
    assert.match(home, /\.community-home-bottom-nav \{ width: min\(260px, calc\(100vw - 300px\)\); \}/);
    assert.match(home, /\.community-home-bottom-nav-item\[data-community-tab="search"\] \{ display: none; \}/, "the desktop search nav item should be replaced by the header input");
    assert.match(home, /href="\/community\?tab=search" data-community-tab="search"/, "the existing mobile search item should remain in markup");
    assert.doesNotMatch(feedScript, /communityHeaderSearchInput/, "the display-only input must not be connected to search logic");
});

test("desktop navigation underline follows the selected button geometry", () => {
    const underlineSource = feedScript.match(/function updateCommunityBottomNavUnderline\(activeLink\) \{[\s\S]*?\n    \}/);
    assert.ok(underlineSource, "the shared underline position updater should exist");
    const properties = new Map();
    const classes = new Set();
    const navInner = {
        style: { setProperty: (name, value) => properties.set(name, value) },
        classList: {
            add: name => classes.add(name),
            remove: name => classes.delete(name)
        },
        getBoundingClientRect: () => ({ left: 100, width: 260 })
    };
    const makeLink = (left, width, display = "flex") => ({
        getBoundingClientRect: () => ({ left, width }),
        display
    });
    const feedLink = makeLink(108, 76);
    const friendLink = makeLink(184, 76);
    const searchLink = makeLink(0, 0, "none");
    const mockWindow = { matchMedia: () => ({ matches: true }) };
    const updateUnderline = vm.runInNewContext(`(${underlineSource[0]})`, {
        communityBottomNavInner: navInner,
        communityBottomTabLinks: [feedLink, friendLink, searchLink],
        window: mockWindow,
        getComputedStyle: link => ({ display: link.display })
    });

    updateUnderline(feedLink);
    assert.equal(properties.get("--community-nav-underline-x"), "8px");
    assert.equal(properties.get("--community-nav-underline-width"), "76px");
    assert.ok(classes.has("has-community-nav-underline"));

    updateUnderline(friendLink);
    assert.equal(properties.get("--community-nav-underline-x"), "84px");
    assert.equal(properties.get("--community-nav-underline-width"), "76px");

    updateUnderline(searchLink);
    assert.ok(!classes.has("has-community-nav-underline"), "the hidden desktop search item should not leave an underline visible");

    mockWindow.matchMedia = () => ({ matches: false });
    updateUnderline(friendLink);
    assert.ok(!classes.has("has-community-nav-underline"), "mobile and coarse-pointer layouts should not enable the desktop underline");
});

test("the desktop Community page scrollbar reuses the template's draggable custom rail", () => {
    const template = fs.readFileSync(path.join(root, "resource/template/semi-rounded-corner.html"), "utf8");
    const scrollbarScript = fs.readFileSync(path.join(root, "script/community-page-scrollbar.js"), "utf8");
    assert.match(home, /class="community-scrollbar community-page-scrollbar" aria-hidden="true"><div class="community-scrollbar-thumb"><\/div><\/div>/);
    assert.match(home, /community-page-scrollbar\.js\?v=20270101-template-scrollbar-v1/);
    assert.match(home, /\.community-page-scrollbar \{ position: fixed; z-index: 8999; top: calc\(var\(--community-navbar-height\) \+ 16px\); \}/);
    for (const rule of [
        ".community-scrollbar-thumb { position: absolute; top: 6px; right: 4px; left: 4px; border-radius: 999px; background: #a5a5a5; }",
        ".community-scrollbar:hover .community-scrollbar-thumb, .community-scrollbar.is-dragging .community-scrollbar-thumb { background: #858585; }",
        "html.dark-mode .community-scrollbar-thumb { background: #7b8b98; }"
    ]) {
        assert.ok(template.includes(rule), `template is missing ${rule}`);
        assert.ok(home.includes(rule), `Community is missing the reused template rule ${rule}`);
    }
    assert.match(scrollbarScript, /window\.matchMedia\('\(min-width: 768px\) and \(hover: hover\) and \(pointer: fine\)'\)/);
    assert.match(scrollbarScript, /function createScrollbar\(/);
    assert.match(scrollbarScript, /track\.addEventListener\('pointerdown'/);
    assert.match(scrollbarScript, /track\.addEventListener\('wheel'/);
    assert.match(scrollbarScript, /current\.scroller\.scrollTop = Math\.max\(0, Math\.min\(1, progress\)\) \* current\.range/);
    assert.match(scrollbarScript, /document\.documentElement\.classList\.add\('has-community-scrollbars'\)/);
});

test("notification page loads the Web Push client and keeps the permission request user-initiated", () => {
    assert.match(home, /id="communityNotificationPermissionPrompt"[^>]*role="group"[^>]*hidden/);
    assert.match(home, /id="communityNotificationPermissionStatus"[^>]*role="status"[^>]*aria-live="polite"/);
    assert.match(home, /data-i18n="communityNotificationPermissionAllow"/);
    assert.match(home, /data-i18n="communityNotificationPermissionClose"/);
    assert.doesNotMatch(home, /communityNotificationPageDescription/);
    const footer = fs.readFileSync(path.join(root, "script/community-home-feed-footer.js"), "utf8");
    const pushClient = fs.readFileSync(path.join(root, "script/community-web-push.js"), "utf8");
    const serviceWorker = fs.readFileSync(path.join(root, "service-worker.js"), "utf8");
    assert.match(home, /community-web-push\.js\?v=20261222-android-readonly-inspect-v1/);
    assert.match(home, /community-home-feed-footer\.js\?v=20270102-community-friend-request-empty-state-v1/);
    assert.match(footer, /contactLayout\.append\(communicationItems, alphabetNav\)/, "the alphabet rail should share the communication layout and scroll position");
    assert.doesNotMatch(footer, /syncCommunityFriendAlphabetBounds|communityFriendAlphabetCommunicationSection/, "alphabet positioning should not be recalculated during scroll");
    assert.match(footer, /CommunityWebPush/);
    assert.match(pushClient, /Notification\.requestPermission\(\)/);
    assert.match(pushClient, /Notification\.requestPermission\(\)/);
    assert.match(pushClient, /registration\.pushManager\.subscribe\(/);
    assert.match(pushClient, /community-api\/push-subscriptions/);
    assert.match(serviceWorker, /addEventListener\("push"/);
    assert.match(serviceWorker, /showNotification\(/);
    assert.match(footer, /communityNotificationPermissionSnoozeDuration = 7 \* 24 \* 60 \* 60 \* 1000/);
});

test("all eight Community locales provide notification, friend-request, and search placeholder labels", () => {
    const languageDirectory = path.join(root, "resource/language");
    const locales = fs.readdirSync(languageDirectory).filter(file => file.endsWith(".json"));
    const keys = [
        "communityNotifications",
        "communityFriendRequestAccept",
        "communityFriendRequestError", "communityFriendRequestRateLimit",
        "communityNotificationPermissionTitle", "communityNotificationPermissionDescription",
        "communityNotificationPermissionUnsupported", "communityNotificationPermissionBlocked",
        "communityNotificationPermissionAllow", "communityNotificationPermissionClose",
        "communityNotificationPushSetupInProgress", "communityNotificationPushSetupWaiting",
        "communityNotificationLoading", "communityNotificationLoadError",
        "communityNotificationEmptyTitle", "communityNotificationEmptyDescription",
        "communityNotificationRetry",
        "communityNotificationFriendRequest", "communityNotificationFriendAccepted", "communityNotificationAccepting",
        "communityNotificationAcceptError", "communityNotificationDecline", "communityNotificationDeclineError",
        "communityFriendLoading", "communityFriendLoadError", "communityNavSearchPlaceholder",
        "communityFriendRequestsEmptyInvitations"
    ];
    assert.equal(locales.length, 8);
    const simplifiedChinese = JSON.parse(fs.readFileSync(path.join(languageDirectory, "zh-cn.json"), "utf8")).community;
    assert.equal(simplifiedChinese.communityNavSearchPlaceholder, "搜索 Liuyanlin Community");
    assert.equal(simplifiedChinese.communityFriendRequestsEmptyInvitations, "没有未决的邀请");
    assert.equal(simplifiedChinese.communityNavSearch, "搜索", "the mobile navigation label should remain short");
    for (const locale of locales) {
        const dictionary = JSON.parse(fs.readFileSync(path.join(languageDirectory, locale), "utf8")).community;
        for (const key of keys) {
            assert.equal(typeof dictionary[key], "string", `${locale} is missing ${key}`);
            assert.ok(dictionary[key].trim(), `${locale} has an empty ${key}`);
        }
        for (const key of [
            "communityFriendRemoved", "communityFriendRemoving", "communityFriendRequestSending",
            "communityFriendRequestSent", "communityFriendRequestAlreadySent",
            "communityFriendRequestAccepted", "communityFriendRequestAlreadyFriends"
        ]) {
            assert.equal(dictionary[key], undefined, `${locale} must not reintroduce friend-operation success notices`);
        }
    }
});
