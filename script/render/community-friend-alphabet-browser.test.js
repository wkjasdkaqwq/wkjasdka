'use strict';

// Optional browser test. Install playwright-core outside the repository and run:
// NODE_PATH=/path/to/node_modules RUN_FRIEND_RAIL_BROWSER_TESTS=1 FRIEND_RAIL_CHROMIUM_PATH=/path/to/chromium node --test script/render/community-friend-alphabet-browser.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const enabled = process.env.RUN_FRIEND_RAIL_BROWSER_TESTS === '1';
const root = path.join(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'community.html'), 'utf8');
const css = [...html.matchAll(/<style>([\s\S]*?)<\/style>/gi)].map(match => match[1]).join('\n');
const script = fs.readFileSync(path.join(root, 'script/community-home-feed-footer.js'), 'utf8');
const start = script.indexOf('    function updateCommunityFriendAlphabetHeight() {');
const end = script.indexOf("    window.addEventListener('resize', updateCommunityFriendAlphabetHeight", start);
assert.ok(start >= 0 && end > start);
const updater = script.slice(start, end);
const trackingStart = script.indexOf('    function isCommunityFriendScrollOverscrolling() {');
assert.ok(trackingStart >= 0 && trackingStart < start);
const tracking = script.slice(trackingStart, start);

function fixture(groupCount) {
    const groups = Array.from({ length: groupCount }, (_, i) => `<section class="community-friend-letter-group" id="group-${i}">${i}</section>`).join('');
    const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((letter, i) => `<button class="community-friend-alphabet-link" aria-controls="group-${i}" ${i >= groupCount ? 'disabled' : ''}><span class="community-friend-alphabet-label">${letter}</span></button>`).join('');
    return `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style>
    <style>#mainContent{display:flex}.navbar{position:fixed;top:0;height:var(--community-navbar-height);left:0;right:0}.test-head{height:260px}.community-friend-letter-group{height:110px}.community-home-bottom-nav-inner{height:60px}</style></head>
    <body><div class="navbar"></div><main id="mainContent"><div class="community-home-page"><div class="test-head"></div><div id="communityFriendList" class="community-friend-list"><section class="community-friend-section"><div class="community-friend-contact-layout"><div class="community-friend-contact-groups">${groups}</div><nav class="community-friend-alphabet"><span class="community-friend-alphabet-indicator"></span>${letters}</nav></div></section></div></div></main><div class="community-home-bottom-nav"><div class="community-home-bottom-nav-inner"></div></div></body></html>`;
}

async function runCheck(page, state) {
    await page.evaluate(() => window.updateCommunityFriendAlphabetHeight());
    await page.waitForTimeout(55);
    const rects = await page.evaluate(() => {
        const rect = selector => {
            const el = document.querySelector(selector);
            const r = el.getBoundingClientRect();
            return { top: r.top, bottom: r.bottom, height: r.height, visibility: getComputedStyle(el).visibility };
        };
        return {
            rail: rect('.community-friend-alphabet'),
            groups: rect('.community-friend-contact-groups'),
            navbar: rect('.navbar'),
            bottom: rect('.community-home-bottom-nav-inner'),
            main: { scrollHeight: document.querySelector('#mainContent').scrollHeight, overscroll: getComputedStyle(document.querySelector('#mainContent')).overscrollBehaviorY }
        };
    });
    const minTop = Math.max(rects.groups.top, rects.navbar.bottom + 16);
    const maxBottom = Math.min(rects.groups.bottom, rects.bottom.top - 46);
    const available = Math.max(0, maxBottom - minTop);
    if (available < 14) {
        assert.equal(rects.rail.visibility, 'hidden', `${state}: insufficient room should hide the rail`);
    } else {
        assert.equal(rects.rail.visibility, 'visible', `${state}: rail should be visible`);
        assert.ok(rects.rail.top >= minTop - 0.75, `${state}: rail top ${rects.rail.top} must not cross ${minTop}`);
        assert.ok(rects.rail.bottom <= maxBottom + 0.75, `${state}: rail bottom ${rects.rail.bottom} must not cross ${maxBottom}`);
        assert.ok(rects.rail.height <= available + 0.75, `${state}: rail height ${rects.rail.height} must not exceed ${available}`);
    }
    return rects;
}

test('friend rail is bounded during scrolling and simulated bottom bounce in a real browser', { skip: !enabled }, async () => {
    const { chromium } = require('playwright-core');
    const browser = await chromium.launch({ headless: true, executablePath: process.env.FRIEND_RAIL_CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
    try {
        for (const width of [320, 390, 600, 601, 1024]) {
            const page = await browser.newPage({ viewport: { width, height: 844 } });
            try {
                await page.setContent(fixture(20));
                await page.addScriptTag({ content: `const communityFriendList=document.getElementById('communityFriendList');let communityFriendAlphabetHeightFrame=0;${updater}\nwindow.updateCommunityFriendAlphabetHeight=updateCommunityFriendAlphabetHeight;window.addEventListener('scroll',updateCommunityFriendAlphabetHeight);document.getElementById('mainContent').addEventListener('scroll',updateCommunityFriendAlphabetHeight);` });
                await runCheck(page, `${width}px start`);
                await page.evaluate(() => {
                    if (innerWidth <= 600) document.querySelector('#mainContent').scrollTop = 1000;
                    else window.scrollTo(0, 1000);
                });
                await page.waitForTimeout(55);
                await runCheck(page, `${width}px middle`);
                await page.evaluate(() => {
                    if (innerWidth <= 600) document.querySelector('#mainContent').scrollTop = document.querySelector('#mainContent').scrollHeight;
                    else window.scrollTo(0, document.documentElement.scrollHeight);
                });
                await page.waitForTimeout(55);
                const bottom = await runCheck(page, `${width}px bottom`);
                if (width <= 600) assert.equal(bottom.main.overscroll, 'contain', `${width}px page bounce must remain enabled`);
                // Chromium cannot generate iOS native rubber-band scrolling in
                // headless mode. Translate the scrolling friend groups while
                // verifying the viewport-fixed rail does not follow their bounce.
                for (const displacement of [-30, -80, -160, 0]) {
                    await page.evaluate(value => { document.querySelector('.community-friend-contact-groups').style.transform = `translateY(${value}px)`; }, displacement);
                    const during = await runCheck(page, `${width}px bounce ${displacement}`);
                    assert.ok(Math.abs(during.rail.top - bottom.rail.top) < 0.75, `${width}px: rail top must stay fixed while list content bounces`);
                    if (displacement < 0) assert.ok(during.rail.height <= bottom.rail.height + 0.75, `${width}px: bounce must not lengthen the rail`);
                    else assert.ok(Math.abs(during.rail.height - bottom.rail.height) < 0.75, `${width}px: rail size should recover after bounce`);
                }
            } finally {
                await page.close();
            }
        }
        const shortPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
        try {
            await shortPage.setContent(fixture(1));
            await shortPage.addScriptTag({ content: `const communityFriendList=document.getElementById('communityFriendList');let communityFriendAlphabetHeightFrame=0;${updater}\nwindow.updateCommunityFriendAlphabetHeight=updateCommunityFriendAlphabetHeight;` });
            const first = await runCheck(shortPage, 'short list');
            for (let i = 0; i < 5; i++) await runCheck(shortPage, `short list ${i}`);
            const last = await runCheck(shortPage, 'short list final');
            assert.ok(last.rail.height <= last.groups.height + 0.75, 'a short list must not be stretched by its own rail');
            assert.equal(last.main.scrollHeight, first.main.scrollHeight, 'recalculation must not grow the scroll area');
        } finally {
            await shortPage.close();
        }
    } finally {
        await browser.close();
    }
});

test('friend rail letters do not move or change selection during simulated elastic overscroll', { skip: !enabled }, async () => {
    const { chromium } = require('playwright-core');
    const browser = await chromium.launch({ headless: true, executablePath: process.env.FRIEND_RAIL_CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 500 } });
        try {
            await page.setContent(fixture(20));
            await page.addScriptTag({ content: `const communityFriendList=document.getElementById('communityFriendList');const mainContent=document.getElementById('mainContent');let communityFriendAlphabetHeightFrame=0,communityFriendActiveLetterFrame=0,communityFriendPendingActiveGroupId='',communityFriendPendingActiveDeadline=0,communityFriendAlphabetOverscrolling=false;${tracking}${updater}\nwindow.updateCommunityFriendAlphabetHeight=updateCommunityFriendAlphabetHeight;window.updateCommunityFriendActiveLetter=updateCommunityFriendActiveLetter;mainContent.addEventListener('scroll',updateCommunityFriendAlphabetHeight);mainContent.addEventListener('scroll',updateCommunityFriendActiveLetter);` });
            await page.evaluate(() => { const main = document.querySelector('#mainContent'); main.scrollTop = main.scrollHeight; });
            await page.waitForTimeout(650);
            await page.evaluate(() => { window.updateCommunityFriendAlphabetHeight(); window.updateCommunityFriendActiveLetter(); });
            await page.waitForTimeout(250);
            const measure = () => page.evaluate(() => {
                const rail = document.querySelector('.community-friend-alphabet');
                return { current: rail.querySelector('.is-current')?.textContent, scroll: rail.scrollTop, letterTop: rail.querySelectorAll('button')[10].getBoundingClientRect().top };
            });
            const before = await measure();
            assert.ok(before.current, 'a normal bottom scroll should select a letter');
            assert.ok(before.scroll > 0, 'the small viewport should exercise the rail internal scroll');
            // Model WebKit's out-of-range scrollTop during a native elastic
            // overscroll while moving the content, which Chromium cannot do.
            await page.evaluate(() => {
                const main = document.querySelector('#mainContent');
                const native = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
                window.__elasticDistance = 0;
                Object.defineProperty(main, 'scrollTop', { configurable: true, get() { return native.get.call(this) + window.__elasticDistance; }, set(value) { native.set.call(this, value); } });
            });
            for (const distance of [30, 60, 90, 120, 150, 120, 90, 60, 30]) {
                await page.evaluate(value => {
                    window.__elasticDistance = value;
                    document.querySelector('.community-friend-contact-groups').style.transform = `translateY(${-value}px)`;
                    document.querySelector('#mainContent').dispatchEvent(new Event('scroll'));
                }, distance);
                await page.waitForTimeout(60);
                const during = await measure();
                assert.equal(during.current, before.current, `overscroll ${distance}: current letter should not flicker`);
                assert.ok(Math.abs(during.scroll - before.scroll) < 1, `overscroll ${distance}: internal scroll should remain steady`);
                assert.ok(Math.abs(during.letterTop - before.letterTop) < 1, `overscroll ${distance}: letter should not jump inside the rail`);
            }
            await page.evaluate(() => {
                window.__elasticDistance = 0;
                document.querySelector('.community-friend-contact-groups').style.transform = '';
                document.querySelector('#mainContent').dispatchEvent(new Event('scrollend'));
                window.updateCommunityFriendAlphabetHeight();
                window.updateCommunityFriendActiveLetter();
            });
            await page.waitForTimeout(300);
            const after = await measure();
            assert.equal(after.current, before.current, 'selection should be restored after bounce');
            assert.ok(Math.abs(after.scroll - before.scroll) < 1, 'rail scroll should not jump when bounce ends');
            await page.evaluate(() => {
                const rail = document.querySelector('.community-friend-alphabet');
                const scroll = rail.scrollTo.bind(rail);
                window.__railScrollBehaviors = [];
                rail.scrollTo = options => { window.__railScrollBehaviors.push(options.behavior); scroll(options); };
                rail.scrollTo({ top: rail.scrollHeight, behavior: 'smooth' });
            });
            await page.waitForTimeout(45);
            await page.evaluate(() => {
                window.__elasticDistance = 60;
                document.querySelector('.community-friend-contact-groups').style.transform = 'translateY(-60px)';
                document.querySelector('#mainContent').dispatchEvent(new Event('scroll'));
            });
            await page.waitForTimeout(120);
            const frozen = await measure();
            await page.waitForTimeout(250);
            assert.ok(Math.abs((await measure()).scroll - frozen.scroll) < 1, 'ongoing smooth rail motion should be cancelled during bounce');
            assert.equal(await page.evaluate(() => window.__railScrollBehaviors.filter(behavior => behavior === 'instant').length), 1, 'the active rail animation should be cancelled once');
            await page.evaluate(() => {
                window.__elasticDistance = 0;
                document.querySelector('.community-friend-contact-groups').style.transform = '';
                document.querySelector('#mainContent').dispatchEvent(new Event('scroll'));
            });
            await page.waitForTimeout(300);
            await page.evaluate(() => { const main = document.querySelector('#mainContent'); main.scrollTop -= 300; });
            await page.waitForTimeout(350);
            assert.notEqual((await measure()).current, before.current, 'normal scrolling should still automatically update the letter');
        } finally {
            await page.close();
        }
    } finally {
        await browser.close();
    }
});
