const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const browser = process.env.CHROMIUM_PATH || spawnSync('which', ['chromium'], { encoding: 'utf8' }).stdout?.trim() || '';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('pressed badges enlarge directly without a separate rebound on real mouse and touch input', { skip: !browser ? 'Chromium is not installed' : typeof WebSocket !== 'function' ? 'Node WebSocket is not available' : false, timeout: 60000 }, async () => {
    const home = fs.readFileSync(path.join(root, 'community.html'), 'utf8');
    const styles = [...home.matchAll(/<style\b[^>]*>[\s\S]*?<\/style>/gi)].map(match => match[0]).join('\n');
    const source = fs.readFileSync(path.join(root, 'script/community-home-feed-footer.js'), 'utf8');
    const begin = source.indexOf('    function initializeBadgeDetails(panel) {');
    const end = source.indexOf('    function createCommunityAvatarBadgeSlot(', begin);
    assert.ok(begin >= 0 && end > begin, 'expected the actual badge initializer');
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'community-badge-press-'));
    const file = path.join(temp, 'fixture.html');
    fs.writeFileSync(file, `<!doctype html><html><head>${styles}</head><body>
      <section class="community-profile-badges-panel has-badges" style="width: 400px; padding: 32px">
        <span class="community-profile-badge community-profile-badge-organization" data-badge-detail-title="Organization" data-badge-detail-description="Organization description"><span class="community-profile-badge-organization-icon" style="background: orange"></span></span>
        <div class="community-profile-badges-community-row"><span class="community-profile-badge community-profile-badge-membership" data-badge-detail-title="Membership" data-badge-detail-description="Membership description"><span class="community-profile-badge-icon"></span></span></div>
      </section><button id="outside">Outside</button>
      <script>
        function translate(value) { return value; }
        function setBadgeDescriptionKeys() {}
        ${source.slice(begin, end)}
        const panel = document.querySelector('.community-profile-badges-panel');
        document.addEventListener('touchstart', () => {}, { passive: true });
        initializeBadgeDetails(panel);
        window.selectBadge = kind => panel.querySelector('.community-profile-badge-' + kind);
        window.rect = element => { const r = element.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
        window.snapshot = kind => {
          const badge = selectBadge(kind);
          const icon = badge.querySelector('.community-profile-badge-icon, .community-profile-badge-organization-icon');
          const detail = panel.querySelector('.community-profile-badge-detail');
          return { badge: rect(badge), icon: rect(icon), translate: getComputedStyle(badge).translate,
            filter: getComputedStyle(badge).filter, expanded: badge.getAttribute('aria-expanded'),
            detail: !!detail, detailRect: detail ? rect(detail) : null,
            animations: badge.getAnimations().map(a => ({ type: a.constructor.name, currentTime: a.currentTime })) };
        };
        panel.addEventListener('click', event => {
          const badge = event.target.closest('.community-profile-badge[tabindex="0"]');
          if (!badge || badge.getAttribute('aria-expanded') !== 'true') return;
          window.opening = snapshot(badge.classList.contains('community-profile-badge-organization') ? 'organization' : 'membership');
        });
      </script></body></html>`);

    const chromium = spawn(browser, [
        '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
        '--disable-background-networking', '--remote-debugging-port=0', '--remote-allow-origins=*',
        `--user-data-dir=${path.join(temp, 'browser')}`, pathToFileURL(file).href
    ], { stdio: 'ignore', detached: true });
    let socket;
    try {
        const portFile = path.join(temp, 'browser', 'DevToolsActivePort');
        for (let i = 0; i < 200 && !fs.existsSync(portFile); i++) await sleep(25);
        assert.ok(fs.existsSync(portFile), 'Chromium did not start its debugging endpoint');
        const port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]);
        let page;
        for (let i = 0; i < 200; i++) {
            const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
            page = pages.find(candidate => candidate.type === 'page' && candidate.url === pathToFileURL(file).href);
            if (page) break;
            await sleep(25);
        }
        assert.ok(page?.webSocketDebuggerUrl, 'fixture page was not available for input');
        socket = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
        let id = 0;
        const pending = new Map();
        socket.onmessage = event => {
            const message = JSON.parse(event.data);
            const waiter = pending.get(message.id);
            if (!waiter) return;
            pending.delete(message.id);
            if (message.error) waiter.reject(new Error(message.error.message));
            else waiter.resolve(message.result);
        };
        const send = (method, params = {}) => new Promise((resolve, reject) => {
            const next = ++id;
            pending.set(next, { resolve, reject });
            socket.send(JSON.stringify({ id: next, method, params }));
        });
        const evaluate = async expression => {
            const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
            return result.result.value;
        };
        await send('Runtime.enable');
        for (let i = 0; i < 200 && !await evaluate('typeof window.snapshot === "function"'); i++) await sleep(25);
        assert.equal(await evaluate('typeof window.snapshot'), 'function', 'fixture did not initialise');

        for (const input of ['mouse', 'touch']) {
            await send('Emulation.setTouchEmulationEnabled', { enabled: input === 'touch' });
            for (const kind of ['membership', 'organization']) {
                for (const theme of ['light', 'dark']) {
                  for (const hold of [40, 180]) {
                    await evaluate(`document.getElementById('outside').focus(); panel.communityResetBadgeDetails(); document.documentElement.classList.toggle('dark-mode', ${theme === 'dark'}); window.opening = null`);
                    const normal = await evaluate(`snapshot('${kind}')`);
                    const x = normal.badge[0] + normal.badge[2] / 2;
                    const y = normal.badge[1] + normal.badge[3] / 2;
                    if (input === 'mouse') {
                        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
                        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
                    } else {
                        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 0 }] });
                    }
                    if (input === 'mouse') await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
                    await sleep(hold);
                    const pressed = await evaluate(`snapshot('${kind}')`);
                    // Headless Chromium's desktop touch emulation may defer :active until release.
                    if (input === 'mouse') {
                        assert.ok(pressed.icon[0] > normal.icon[0] && pressed.icon[1] > normal.icon[1], `${input}/${kind}/${theme}/${hold}ms: badge must sink while pressed: ${JSON.stringify(pressed)}`);
                        assert.ok(pressed.filter.startsWith('brightness(') && parseFloat(pressed.filter.slice(11)) < 1, `${input}/${kind}/${theme}/${hold}ms: badge should dim while pressed`);
                    }
                    if (input === 'mouse') {
                        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
                    } else {
                        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                    }
                    const opening = await evaluate('window.opening');
                    assert.ok(opening?.detail && opening.expanded === 'true', `${input}/${kind}/${theme}: one card should open on release: ${JSON.stringify(opening)}`);
                    assert.equal(opening.translate, 'none', `${input}/${kind}/${theme}: press translate must not rebound during enlargement`);
                    assert.equal(opening.filter, 'none', `${input}/${kind}/${theme}: press dimming must not transition during enlargement`);
                    assert.deepEqual(opening.animations.map(a => a.type), ['Animation'], `${input}/${kind}/${theme}: only the enlargement animation should run on the badge`);
                    assert.ok(opening.icon.every((value, index) => Math.abs(value - pressed.icon[index]) < .4), `${input}/${kind}/${theme}: enlargement must start at the pressed position: ${JSON.stringify({ pressed, opening })}`);
                    assert.ok(Math.abs(opening.detailRect[0] - (normal.badge[0] - normal.badge[2] * .175)) < .4 && Math.abs(opening.detailRect[1] - (normal.badge[1] - normal.badge[3] * .175)) < .4, `${input}/${kind}/${theme}: card must be anchored to the unpressed badge location`);
                    await sleep(80);
                    const progress = await evaluate(`snapshot('${kind}')`);
                    await sleep(300);
                    const opened = await evaluate(`snapshot('${kind}')`);
                    assert.ok(progress.detail && opened.detail && opened.expanded === 'true', `${input}/${kind}/${theme}: card must remain open after natural animation`);
                    assert.ok(opening.icon[2] < opened.icon[2] && progress.icon[2] >= opening.icon[2] && progress.icon[2] <= opened.icon[2], `${input}/${kind}/${theme}: badge should enlarge continuously`);
                    const openX = opened.badge[0] + opened.badge[2] / 2;
                    const openY = opened.badge[1] + opened.badge[3] / 2;
                    if (input === 'mouse') {
                        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: openX, y: openY });
                        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: openX, y: openY, button: 'left', buttons: 1, clickCount: 1 });
                        await sleep(70);
                        const closingPress = await evaluate(`snapshot('${kind}')`);
                        assert.equal(closingPress.translate, 'none', 'expanded badge must not acquire a second press translation');
                        assert.equal(closingPress.filter, 'none', 'expanded badge must not dim during its closing click');
                        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: openX, y: openY, button: 'left', buttons: 0, clickCount: 1 });
                    } else {
                        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: openX, y: openY, id: 0 }] });
                        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                    }
                    await sleep(350);
                    const closed = await evaluate(`snapshot('${kind}')`);
                    assert.equal(closed.detail, false, `${input}/${kind}/${theme}: a second click should close the card`);
                    assert.equal(closed.expanded, 'false', `${input}/${kind}/${theme}: badge should be restored`);
                  }
                }
            }
        }
    } finally {
        socket?.close();
        try {
            if (globalThis.process.platform === 'win32') chromium.kill('SIGTERM');
            else globalThis.process.kill(-chromium.pid, 'SIGTERM');
        } catch (_) {}
        await new Promise(resolve => { if (chromium.exitCode !== null || chromium.signalCode !== null) resolve(); else chromium.once('exit', resolve); });
        await sleep(100);
        fs.rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
});
