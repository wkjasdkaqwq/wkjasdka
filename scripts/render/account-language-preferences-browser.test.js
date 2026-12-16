// Optional browser regression test. Install playwright-core outside the project and run:
// NODE_PATH=/path/to/node_modules RUN_LANGUAGE_BROWSER_TESTS=1 node --test account-language-preferences-browser.test.js
// Set LANGUAGE_CHROMIUM_PATH and/or LANGUAGE_WEBKIT_PATH to locally installed browser executables.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const enabled = process.env.RUN_LANGUAGE_BROWSER_TESTS === '1';
const root = path.resolve(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'specialgo-accountcentre.html'), 'utf8')
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  .replace(/<link\b[^>]*>/gi, '');
const css = fs.readFileSync(path.join(root, 'scripts/language-picker.css'), 'utf8');
const client = fs.readFileSync(path.join(root, 'scripts/account-language-preferences.js'), 'utf8');

async function runBrowserChecks(engine, executablePath, webkit) {
  const playwright = require('playwright-core');
  const browser = await playwright[engine].launch({
    headless: true,
    executablePath,
    ...(webkit ? {} : { args: ['--no-sandbox'] })
  });
  try {
    for (const width of [320, 390, 720]) {
      for (const reducedMotion of [false, true]) {
        const context = await browser.newContext({
          viewport: { width, height: 844 },
          deviceScaleFactor: 3,
          isMobile: true,
          hasTouch: true,
          reducedMotion: reducedMotion ? 'reduce' : 'no-preference'
        });
        try {
          const page = await context.newPage();
          await page.route('**/*', route => route.abort());
          await page.setContent(html, { waitUntil: 'domcontentloaded' });
          await page.addStyleTag({ content: css });
          await page.evaluate(() => {
            document.documentElement.classList.add('account-centre-ready');
            document.querySelector('#accountSettings').hidden = false;
            document.querySelectorAll('.settings-panel').forEach(panel => { panel.hidden = panel.id !== 'panel-preferences'; });
            window.SiteI18n = {
              locale: 'en', init: () => Promise.resolve(), apply() {},
              setLocale(locale) { this.locale = locale; return Promise.resolve(locale); },
              loadLocale: () => Promise.resolve({})
            };
            window.__savedOrders = [];
            window.fetch = async (url, options = {}) => {
              let locales = ['en', 'fr', 'de'];
              if (url.endsWith('/order')) {
                locales = JSON.parse(options.body).locales;
                window.__savedOrders.push(locales);
              }
              return { ok: true, json: async () => ({ success: true, primaryLocale: locales[0], additionalLocales: locales.slice(1) }) };
            };
          });
          await page.addScriptTag({ content: client });
          await page.evaluate(async () => {
            window.preferences = AccountCentreLanguagePreferences.init(document);
            await window.preferences.loadLanguagePreferences();
          });
          const selectedLanguageNames = await page.locator('.language-current').evaluateAll(labels =>
            labels.map(label => ({ text: label.textContent, translate: label.getAttribute('translate') })));
          assert.deepEqual(selectedLanguageNames, [
            { text: 'English', translate: 'no' },
            { text: 'Français', translate: 'no' },
            { text: 'Deutsch', translate: 'no' }
          ], `${engine} ${width}px: selected language labels should preserve official names`);

          await page.locator('#regionalDateOrderLabel').click();
          assert.equal(await page.locator('#regionalDateOrderOptions').evaluate(item => item.hidden), true,
            `${engine} ${width}px: clicking the field title must not open the dropdown`);
          await page.locator('#regionalDateOrder').click();
          assert.equal(await page.locator('#regionalDateOrderOptions').evaluate(item => item.hidden), false,
            `${engine} ${width}px: clicking the actual selector must still open the dropdown`);
          await page.locator('#regionalDateOrder').click();

          const session = webkit ? null : await context.newCDPSession(page);
          async function touch(type, x, y) {
            if (!webkit) {
              await session.send('Input.dispatchTouchEvent', {
                type: { down: 'touchStart', move: 'touchMove', up: 'touchEnd', cancel: 'touchCancel' }[type],
                touchPoints: type === 'up' || type === 'cancel' ? [] : [{ x, y, id: 1 }]
              });
            } else {
              // WebKit on Linux does not expose CDP touch input; retain its actual layout and animation engine.
              await page.evaluate(({ type, x, y }) => {
                const target = type === 'down' ? document.elementFromPoint(x, y) : document;
                target.dispatchEvent(new PointerEvent(`pointer${type}`, {
                  bubbles: true, cancelable: true, pointerId: 17, pointerType: 'touch',
                  isPrimary: true, button: 0, clientX: x, clientY: y
                }));
              }, { type, x, y });
            }
          }
          async function metrics() {
            return page.evaluate(() => {
              const root = document.documentElement;
              const content = document.querySelector('.is-language-dragging .language-current-content');
              const handle = content?.querySelector('.language-current-icon-button--drag').getBoundingClientRect();
              return {
                innerWidth, clientWidth: root.clientWidth, scrollWidth: root.scrollWidth,
                scale: visualViewport.scale, visualWidth: visualViewport.width,
                clipped: document.querySelector('.language-drag-viewport').classList.contains('is-language-drag-clipped'),
                dragging: !!content, handleX: handle ? handle.x + handle.width / 2 : null,
                handleY: handle ? handle.y + handle.height / 2 : null
              };
            });
          }
          async function assertViewport(stage) {
            const value = await metrics();
            assert.equal(value.clientWidth, width, `${engine} ${width}px ${stage}: client width`);
            assert.equal(value.innerWidth, width, `${engine} ${width}px ${stage}: layout viewport`);
            assert.ok(value.scrollWidth <= width + 1, `${engine} ${width}px ${stage}: scrollWidth ${value.scrollWidth}`);
            assert.equal(value.scale, 1, `${engine} ${width}px ${stage}: visual scale`);
            assert.ok(Math.abs(value.visualWidth - width) < 1, `${engine} ${width}px ${stage}: visual width`);
            return value;
          }
          const handle = page.locator('.language-current-icon-button--drag').first();
          await handle.scrollIntoViewIfNeeded();
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const box = await handle.boundingBox();
          const shellBefore = await page.locator('#accountSettings').boundingBox();
          const x = Math.round(box.x + box.width / 2);
          const y = Math.round(box.y + box.height / 2);
          const hit = await page.evaluate(({ x, y }) => ({
            stack: document.elementsFromPoint(x, y).slice(0, 5).map(item => item.className),
            button: (() => { const item = document.querySelector('.language-current-icon-button--drag'); const style = getComputedStyle(item); return { rect: item.getBoundingClientRect().toJSON(), visibility: style.visibility, pointerEvents: style.pointerEvents, disabled: item.disabled, inert: !!item.closest('[inert]') }; })()
          }), { x, y });
          await assertViewport('before');
          assert.equal(await page.locator('.language-selected-row:nth-child(2) > .language-divider-line').evaluate(item => getComputedStyle(item).opacity), '0');
          await touch('down', x, y);
          await page.waitForTimeout(450); // long press plus the grow animation
          let value = await assertViewport('hold');
          assert.equal(value.dragging, true, `${engine} ${width}px reducedMotion=${reducedMotion}: hold must start dragging at (${x}, ${y}), hit=${JSON.stringify(hit)}`);
          assert.equal(value.clipped, true, `${engine} ${width}px reducedMotion=${reducedMotion}: clip during hold`);
          assert.equal(await page.locator('.is-language-dragging .language-current-content').evaluate(item => getComputedStyle(item).scale), '1.3');
          assert.equal(await page.locator('.language-selected-row:nth-child(2) > .language-divider-line').evaluate(item => getComputedStyle(item).opacity), '1');
          const shellDuring = await page.locator('#accountSettings').boundingBox();
          for (const key of ['x', 'y', 'width', 'height']) {
            assert.ok(Math.abs(shellDuring[key] - shellBefore[key]) < 1, `${engine} ${width}px: layout ${key} changed on hold (${shellBefore[key]} -> ${shellDuring[key]})`);
          }
          const targetX = width - 6;
          const targetY = y + 40;
          await touch('move', targetX, targetY);
          await page.waitForTimeout(40);
          value = await assertViewport('move right');
          assert.ok(Math.abs(value.handleX - targetX) < 3, `${engine} ${width}px: horizontal pointer tracking`);
          assert.ok(Math.abs(value.handleY - targetY) < 5, `${engine} ${width}px: vertical pointer tracking`);
          assert.equal(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.is-language-dragging .language-current-icon-button--drag'), { x: targetX, y: targetY }), true, `${engine} ${width}px: handle stays visible at the screen edge`);
          await touch('up', targetX, targetY);
          await page.waitForTimeout(25);
          value = await assertViewport('return animation');
          if (!reducedMotion) assert.equal(value.clipped, true, 'clipping remains until the animation finishes');
          await page.waitForTimeout(320);
          value = await assertViewport('returned');
          assert.equal(value.clipped, false);
          assert.equal(await page.locator('.language-selected-row:nth-child(2) > .language-divider-line').evaluate(item => getComputedStyle(item).opacity), '0');
          assert.deepEqual(await page.evaluate(() => window.__savedOrders[0]), ['fr', 'en', 'de']);
          const rows = await page.locator('.language-selected-row').evaluateAll(items => items.map(item => item.dataset.locale));
          assert.deepEqual(rows, ['fr', 'en', 'de']);

          const newHandle = page.locator('.language-current-icon-button--drag').first();
          const next = await newHandle.boundingBox();
          const nextX = Math.round(next.x + next.width / 2);
          const nextY = Math.round(next.y + next.height / 2);
          await touch('down', nextX, nextY);
          await page.waitForTimeout(230);
          await touch('move', 5, nextY + 40);
          await assertViewport('move left');
          await touch('cancel', 5, nextY + 40);
          await page.waitForTimeout(50);
          value = await assertViewport('cancelled');
          assert.equal(value.clipped, false);
          assert.equal(value.dragging, false);
          assert.deepEqual(await page.locator('.language-selected-row').evaluateAll(items => items.map(item => item.dataset.locale)), ['fr', 'en', 'de']);
          assert.equal(await page.evaluate(() => window.__savedOrders.length), 1);
          assert.ok(await page.evaluate(() => { window.scrollTo(0, 100); return window.scrollY > 0; }), `${engine} ${width}px: page remains scrollable`);
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
}

test('Chromium mobile language dragging cannot enlarge the viewport', { skip: !enabled }, async () => {
  await runBrowserChecks('chromium', process.env.LANGUAGE_CHROMIUM_PATH, false);
});

test('WebKit mobile language dragging cannot enlarge the viewport', { skip: !enabled || !process.env.LANGUAGE_WEBKIT_PATH }, async () => {
  await runBrowserChecks('webkit', process.env.LANGUAGE_WEBKIT_PATH, true);
});
