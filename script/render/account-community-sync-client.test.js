const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'specialgo-accountcentre.html'), 'utf8');
const preferences = fs.readFileSync(path.join(root, 'script/account-language-preferences.js'), 'utf8');
const slice = (source, start, end) => {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `missing source section: ${start}`);
  return source.slice(from, to);
};
const plain = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const response = (ok = true, value = { success: true }) => ({ ok, status: ok ? 200 : 500, json: async () => value });

function preferenceHarness() {
  const calls = [];
  const context = {
    window: { dispatchEvent() {} }, Event: class { constructor(type) { this.type = type; } },
    console: { warn() {}, error() {} },
    fetch: (url, options) => { const gate = deferred(); calls.push({ url, options, gate }); return gate.promise; },
    appearanceMutationPending: false, appearanceInputs: [{ disabled: false }],
    accountLanguageAuthHeaders: {}, APPEARANCE_PREFERENCES_API_URL: '/appearance',
    DISPLAY_FORMAT_PREFERENCES_API_URL: '/display', LANGUAGE_PREFERENCES_API_URL: '/language',
    accountLanguageSaveQueue: Promise.resolve(), displayFormatLoaded: true, applyingDisplayFormat: false, displayFormatSaveQueue: Promise.resolve(),
    currentDisplayFormat: () => ({ dateOrder: 'DMY' }),
    setThemePreference(value) { context.theme = value; return value; }
  };
  const state = slice(preferences, '    const communityPreferenceSaves =', '    let languageDragState =');
  const appearance = slice(preferences, '    async function saveAppearancePreference(', '    function currentDisplayFormat()');
  const display = slice(preferences, '    function saveDisplayFormatPreference()', '    function blockLanguageWaitEvent');
  const language = slice(preferences, '    async function requestAccountLanguagePreferences(', '    async function loadAccountLanguagePreferences');
  vm.runInNewContext(`${state}\n${appearance}\n${display}\n${language}\nthis.state = getCommunitySyncState; this.begin = beginCommunityPreferenceSave; this.saveAppearance = saveAppearancePreference; this.saveDisplay = saveDisplayFormatPreference; this.requestLanguage = requestAccountLanguagePreferences;`, context);
  return { context, calls };
}

function syncHarness() {
  const names = ['name', 'avatar', 'gender', 'birthDate', 'phone', 'email', 'language', 'appearance', 'displayFormat'];
  const fields = names.map(name => ({ checked: false, disabled: false, dataset: { communitySyncField: name } }));
  const status = { hidden: true, dataset: {}, removeAttribute() {} };
  const button = { disabled: false, dataset: {}, removeAttribute() {} };
  const requests = [];
  let preferenceState = { pending: false, failed: false };
  const context = {
    communityProfileSyncPanel: { hidden: true }, communityProfileSyncFields: fields,
    communityProfileSyncStatus: status, communityProfileSyncButton: button,
    communitySyncSelectionInitialized: false, communitySyncInFlight: false,
    communityContactSaves: { phone: { pending: 0, failed: false }, email: { pending: 0, failed: false } },
    savedProfileValues: { username: 'alice', nickname: 'Alice', gender: 'female', birthDate: '2000-01-02' },
    profileNickname: { value: 'Alice' }, profileGenderInputs: [{ value: 'female', checked: true }, { value: 'male', checked: false }],
    getProfileBirthDate() { return context.birthDate; }, birthDate: '2000-01-02',
    selectedAvatarFile: null, avatarSaving: false, avatarSaveIncludesFile: false, profileSaving: false, profileSaveIncludesUsername: false,
    phoneNumberForm: { hidden: true }, phoneNumberInput: { value: '' }, API_BASE: 'https://specialgo.net',
    window: { SiteI18n: { apply() {} }, accountCentreLanguagePreferences: { getCommunitySyncState: () => preferenceState }, location: { replace() {} } },
    clearSession() {}, getLoginUrl() { return '/login'; },
    fetch(url, options) { const gate = deferred(); requests.push({ url, options, gate }); return gate.promise; }
  };
  const block = slice(html, '      function setCommunityProfileSyncStatus(', '      function updateProfile(result)');
  vm.runInNewContext(`${block}\nthis.update = updateCommunityProfileSyncControls; this.availability = updateCommunityProfileSyncAvailability; this.retrieve = retrieveCommunityProfileFields; this.getState = communityProfileSyncState; this.beginContact = beginCommunityContactSave;`, context);
  const select = (...names) => fields.forEach(input => { input.checked = names.includes(input.dataset.communitySyncField); });
  return { context, fields, status, button, requests, select, setPreference(value) { preferenceState = value; } };
}

test('partial profile responses cannot hide the panel or replace a user selection', () => {
  const h = syncHarness();
  h.context.update({ communityLinked: true, communityLastManualProfileFields: ['name', 'avatar'] });
  assert.equal(h.context.communityProfileSyncPanel.hidden, false);
  assert.deepEqual(h.fields.filter(x => x.checked).map(x => x.dataset.communitySyncField), ['name', 'avatar']);
  h.select('gender');
  h.context.update({ nickname: 'updated' });
  h.context.update({ communityLinked: 'false', communitySelectedProfileFields: ['email'] });
  h.context.update({ communityLinked: true, communitySelectedProfileFields: ['email'] });
  assert.equal(h.context.communityProfileSyncPanel.hidden, false);
  assert.deepEqual(h.fields.filter(x => x.checked).map(x => x.dataset.communitySyncField), ['gender']);
  h.context.update({ communityLinked: false });
  assert.equal(h.context.communityProfileSyncPanel.hidden, true);
  h.context.update({ communityLinked: true });
  assert.equal(h.context.communityProfileSyncPanel.hidden, false);
  assert.equal(h.fields.find(x => x.dataset.communitySyncField === 'gender').checked, true);
});

test('only selected dirty account fields block a manual copy; no implicit profile save occurs', async () => {
  const h = syncHarness();
  h.context.update({ communityLinked: true });
  h.context.profileNickname.value = 'Unsaved';
  h.context.selectedAvatarFile = {};
  h.context.birthDate = '2001-02-03';
  h.context.phoneNumberForm.hidden = false;
  h.context.phoneNumberInput.value = '+12345678';
  for (const field of ['name', 'avatar', 'birthDate', 'phone']) {
    h.select(field);
    await h.context.retrieve();
    assert.match(h.status.textContent, /Save or undo/);
    assert.equal(h.requests.length, 0);
  }
  h.select('gender');
  const copy = h.context.retrieve();
  assert.equal(h.requests.length, 1);
  assert.deepEqual(JSON.parse(h.requests[0].options.body), { selectedProfileFields: ['gender'] });
  h.requests[0].gate.resolve(response());
  await copy;
  assert.equal(h.status.dataset.state, 'success');
});

test('selected saves disable copying; unrelated saves do not, and failed contact saves cannot succeed', async () => {
  const h = syncHarness(); h.context.update({ communityLinked: true });
  h.select('name');
  h.context.profileSaving = true;
  h.context.availability();
  assert.equal(h.button.disabled, true);
  assert.match(h.status.textContent, /still saving/);
  await h.context.retrieve();
  assert.equal(h.requests.length, 0);
  h.select('email'); h.context.availability();
  assert.equal(h.button.disabled, false, 'unrelated profile save must not block email');
  h.context.profileSaveIncludesUsername = true; h.context.availability();
  assert.equal(h.button.disabled, true, 'username changes move all linked account records');
  h.context.profileSaveIncludesUsername = false; h.context.availability();
  const finish = h.context.beginContact('email');
  assert.equal(h.button.disabled, true);
  finish(false);
  assert.equal(h.button.disabled, false);
  assert.match(h.status.textContent, /could not be verified or saved/);
  await h.context.retrieve();
  assert.equal(h.requests.length, 0);
  const retry = h.context.beginContact('email'); retry(true);
  const copy = h.context.retrieve();
  h.requests[0].gate.resolve(response()); await copy;
  assert.equal(h.status.dataset.state, 'success');
});

test('avatar saves and preference saves block only their selected fields', async () => {
  const h = syncHarness(); h.context.update({ communityLinked: true });
  h.select('avatar'); h.context.avatarSaving = true; h.context.avatarSaveIncludesFile = true;
  h.context.availability(); assert.equal(h.button.disabled, true);
  h.context.avatarSaveIncludesFile = false; h.context.availability(); assert.equal(h.button.disabled, false);
  h.select('language'); h.setPreference({ pending: true, failed: false }); h.context.availability();
  assert.equal(h.button.disabled, true);
  await h.context.retrieve(); assert.equal(h.requests.length, 0);
  h.setPreference({ pending: false, failed: true }); h.context.availability();
  await h.context.retrieve(); assert.equal(h.requests.length, 0);
  assert.equal(h.status.dataset.state, 'error');
  h.setPreference({ pending: false, failed: false });
  const copy = h.context.retrieve(); h.requests[0].gate.resolve(response()); await copy;
  assert.equal(h.status.dataset.state, 'success');
});

test('sync is manual, prevents duplicate clicks, keeps its field snapshot, and reports network failure', async () => {
  const h = syncHarness(); h.context.update({ communityLinked: true });
  await h.context.retrieve(); assert.equal(h.requests.length, 0); assert.match(h.status.textContent, /Select at least/);
  h.select('name', 'email');
  const first = h.context.retrieve();
  assert.equal(h.button.disabled, true);
  assert.ok(h.fields.every(item => item.disabled));
  await h.context.retrieve(); assert.equal(h.requests.length, 1);
  assert.deepEqual(JSON.parse(h.requests[0].options.body), { selectedProfileFields: ['name', 'email'] });
  h.requests[0].gate.resolve(response(false, { success: false })); await first;
  assert.equal(h.status.dataset.state, 'error');
  assert.equal(h.button.disabled, false); assert.ok(h.fields.every(item => !item.disabled));
  assert.equal(h.requests.length, 1);
});

test('language, appearance and queued format writes expose pending and failure independently', async () => {
  const { context: c, calls } = preferenceHarness();
  const language = c.requestLanguage('/order', { method: 'PUT' });
  assert.deepEqual(plain(c.state(['language'])), { pending: true, failed: false });
  assert.deepEqual(plain(c.state(['appearance'])), { pending: false, failed: false });
  await tick();
  calls[0].gate.resolve(response(false));
  await assert.rejects(language);
  assert.deepEqual(plain(c.state(['language'])), { pending: false, failed: true });
  const retry = c.requestLanguage('/primary', { method: 'PUT' });
  await tick();
  calls[1].gate.resolve(response()); await retry;
  assert.deepEqual(plain(c.state(['language'])), { pending: false, failed: false });
  const appearance = c.saveAppearance('dark', 'light');
  assert.deepEqual(plain(c.state(['appearance'])), { pending: true, failed: false });
  calls[2].gate.resolve(response(false)); await appearance;
  assert.equal(c.theme, 'light'); assert.equal(c.state(['appearance']).failed, true);
  c.saveDisplay(); c.saveDisplay();
  assert.equal(c.state(['displayFormat']).pending, true);
  await tick(); assert.equal(calls.length, 4);
  calls[3].gate.resolve(response(false)); await tick();
  assert.equal(calls.length, 5); assert.equal(c.state(['displayFormat']).pending, true);
  calls[4].gate.resolve(response()); await tick();
  assert.deepEqual(plain(c.state(['displayFormat'])), { pending: false, failed: false });
});

test('multiple language writes stay pending and reach the server in user order', async () => {
  const { context: c, calls } = preferenceHarness();
  const first = c.requestLanguage('/primary', { method: 'PUT' });
  const second = c.requestLanguage('/order', { method: 'PUT' });
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/language/primary');
  calls[0].gate.resolve(response());
  await first; await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, '/language/order');
  assert.equal(c.state(['language']).pending, true);
  calls[1].gate.resolve(response()); await second;
  assert.deepEqual(plain(c.state(['language'])), { pending: false, failed: false });
});

test('a failed latest format save and failed initial language load remain unsafe', async () => {
  const { context: c, calls } = preferenceHarness();
  c.saveDisplay(); await tick(); calls[0].gate.resolve(response(false)); await tick();
  assert.equal(c.state(['displayFormat']).failed, true);
  const load = c.requestLanguage('', { method: 'GET' }); calls[1].gate.resolve(response(false));
  await assert.rejects(load); assert.equal(c.state(['language']).failed, true);
  assert.equal(c.state(['appearance']).failed, false);
});

test('all account-centre locales include translations for each new sync warning', () => {
  const keys = [
    'Selected account changes are still saving. Please wait.',
    'Save or undo the selected account changes before retrieving.',
    'Selected account information could not be verified or saved. Retry the affected settings or reload before retrieving.'
  ];
  for (const locale of ['en-gb', 'zh-cn', 'zh-tw', 'zh-hk', 'zh-mo', 'de', 'fr', 'ru']) {
    const dictionary = JSON.parse(fs.readFileSync(path.join(root, 'resource/language/user-pages', `${locale}.json`), 'utf8'));
    for (const key of keys) assert.ok(dictionary.settings.__autoText[key], `${locale}: ${key}`);
  }
  assert.match(html, /SiteI18n\?\.apply\(communityProfileSyncStatus, \{ namespace: 'settings' \}\)/);
  assert.match(html, /profileForm\.querySelectorAll\('input'\)\.forEach\(input => \{ input\.disabled = true; \}\)/);
  assert.match(html, /profileForm\.querySelectorAll\('input'\)\.forEach\(input => \{ input\.disabled = false; \}\)/);
});

test('real account page waits for profile and appearance saves and preserves the selected fields', { skip: process.env.RUN_ACCOUNT_SYNC_BROWSER_TESTS !== '1' }, async () => {
  const { chromium } = require('playwright-core');
  const browser = await chromium.launch({ headless: true, executablePath: process.env.ACCOUNT_CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const profileGate = deferred(), appearanceGate = deferred();
  const writes = [], syncs = [], errors = [];
  const profile = { username: 'alice', nickname: 'Alice', firstName: 'Alice', lastName: 'Smith', gender: 'female', birthDate: '2000-01-02', uid: 1, email: 'alice@example.com', communityLinked: true, communitySelectedProfileFields: ['name'], communityLastManualProfileFields: [] };
  const format = { dateOrder: 'YMD', monthDisplay: 'numeric', dateSeparator: 'period', timeFormat: '12-hour', midnightHour: 'zero', amPmMarker: 'shown' };
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request(); const url = new URL(request.url()); const pathname = url.pathname;
    if (pathname === '/account-centre') return route.fulfill({ status: 200, contentType: 'text/html', body: html });
    if (pathname.startsWith('/api/')) {
      const method = request.method();
      let body = { success: true };
      if (pathname === '/api/account/profile' && method === 'GET') body = profile;
      else if (pathname === '/api/account/profile' && method === 'PUT') {
        writes.push({ pathname, data: request.postDataJSON() });
        await profileGate.promise;
        body = { ...profile, ...request.postDataJSON() };
        delete body.communityLinked; delete body.communitySelectedProfileFields; delete body.communityLastManualProfileFields;
      } else if (pathname === '/api/account/language-preferences') body = { success: true, primaryLocale: 'en', additionalLocales: [] };
      else if (pathname === '/api/account/appearance-preference' && method === 'GET') body = { success: true, appearancePreference: 'system', preferenceSaved: true };
      else if (pathname === '/api/account/appearance-preference' && method === 'PUT') {
        writes.push({ pathname, data: request.postDataJSON() }); await appearanceGate.promise;
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false }) });
      } else if (pathname === '/api/account/display-format-preference') body = { success: true, displayFormat: format };
      else if (pathname === '/api/account/sessions') body = { success: true, sessions: [] };
      else if (pathname === '/api/account/emails') body = { success: true, emailAddresses: [] };
      else if (pathname === '/api/account/community-profile/sync') { syncs.push(request.postDataJSON()); body = { success: true }; }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    }
    if (url.hostname === 'specialgo.net' && (pathname.startsWith('/script/') || pathname.startsWith('/resource/language/'))) {
      const file = path.join(root, pathname);
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        const ext = path.extname(file);
        return route.fulfill({ status: 200, contentType: ext === '.js' ? 'application/javascript' : ext === '.json' ? 'application/json' : 'text/css', body: fs.readFileSync(file) });
      }
    }
    return route.abort();
  });
  try {
    await page.goto('https://specialgo.net/account-centre', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.documentElement.classList.contains('account-centre-ready') && !document.querySelector('#profileCard').hidden);
    await page.locator('#profileNickname').fill('New nickname');
    await page.locator('#tab-security').click();
    await page.locator('#communityProfileSyncButton').click();
    assert.match(await page.locator('#communityProfileSyncStatus').textContent(), /Save or undo/);
    assert.deepEqual(syncs, []); assert.deepEqual(writes, []);
    await page.evaluate(() => window.SiteI18n.setLocale('zh-CN', { persist: false }));
    await page.waitForFunction(() => document.querySelector('#communityProfileSyncStatus').textContent.includes('请先保存或撤销'));
    await page.locator('#tab-personal').click();
    await page.locator('#saveProfileButton').click();
    await page.waitForFunction(() => document.querySelector('#profileNickname').disabled);
    await page.locator('#tab-security').click();
    assert.equal(await page.locator('#communityProfileSyncButton').isDisabled(), true);
    assert.deepEqual(syncs, []);
    profileGate.resolve();
    await page.waitForFunction(() => !document.querySelector('#communityProfileSyncButton').disabled);
    assert.equal(await page.locator('#communityProfileSyncPanel').isHidden(), false);
    assert.equal(await page.locator('[data-community-sync-field="name"]').isChecked(), true);
    await page.locator('#communityProfileSyncButton').click();
    assert.deepEqual(syncs, [{ selectedProfileFields: ['name'] }]);
    await page.waitForFunction(() => document.querySelector('#communityProfileSyncStatus').dataset.state === 'success');
    await page.locator('#tab-preferences').click();
    await page.locator('input[name="appearancePreference"][value="dark"]').check({ force: true });
    await page.waitForFunction(() => document.querySelector('input[name="appearancePreference"][value="dark"]').disabled);
    await page.locator('#tab-security').click();
    await page.locator('[data-community-sync-field="name"]').uncheck();
    await page.locator('[data-community-sync-field="appearance"]').check();
    assert.equal(await page.locator('#communityProfileSyncButton').isDisabled(), true);
    assert.equal(syncs.length, 1);
    appearanceGate.resolve();
    await page.waitForFunction(() => !document.querySelector('#communityProfileSyncButton').disabled);
    await page.locator('#communityProfileSyncButton').click();
    assert.equal(await page.locator('#communityProfileSyncStatus').getAttribute('data-state'), 'error');
    assert.equal(syncs.length, 1);
    assert.deepEqual(errors, []);
  } finally {
    profileGate.resolve(); appearanceGate.resolve();
    await browser.close();
  }
});
