const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const page = fs.readFileSync(path.resolve(__dirname, '../../specialgo-accountcentre.html'), 'utf8');
const preferences = fs.readFileSync(path.resolve(__dirname, '../account-language-preferences.js'), 'utf8');

function createAccountDateFormatter(overrides = {}) {
  const start = page.indexOf('function formatAccountDisplayDate(value) {');
  const end = page.indexOf('\n      function formatEmailPreferenceDate', start);
  assert.ok(start >= 0 && end > start, 'account date formatter exists');
  return vm.runInNewContext(`(${page.slice(start, end).trim()})`, {
    window: {
      SiteI18n: { locale: 'en-GB' },
      CommunityDisplayFormat: overrides.formatter,
      accountCentreLanguagePreferences: overrides.preferences
    },
    document: { documentElement: { lang: 'en-GB' } }
  });
}

test('account-centre date formatter reads the selected account display format', () => {
  assert.match(preferences, /getDisplayFormat\(\)\s*\{\s*return currentDisplayFormat\(\) \|\| window\.CommunityDisplayFormat\?\.DEFAULT_DISPLAY_FORMAT/);
  assert.match(page, /function formatAccountDisplayDate\(value\)[\s\S]*?getDisplayFormat\?\.\(\)[\s\S]*?formatter\.formatDate\(date, locale, settings\)/);
  assert.doesNotMatch(page, /formatAccountDisplayDate\([^)]*,\s*true\)/);
  assert.doesNotMatch(page, /function formatAccountDisplayDate\(value\)[\s\S]*?formatDateTime\(/);
});

test('device and authenticator dates wait until the saved account display format has loaded', () => {
  assert.match(page, /const accountDisplayFormatPreferencesReady = new Promise\(resolve => \{\s*resolveAccountDisplayFormatPreferencesReady = resolve;\s*\}\);/);
  assert.match(page, /async function loadSignedInDevices\(\) \{\s*try \{\s*await accountDisplayFormatPreferencesReady;/);
  assert.match(page, /async function loadAuthenticatorStatus\(\) \{[\s\S]*?try \{\s*await accountDisplayFormatPreferencesReady;\s*if \(!authenticatorRouteIsCurrent\(token\)\) return;\s*const result = await requestAuthenticator/);
  assert.match(page, /async function loadAccountAuthenticatorOptionStatus\(\) \{[\s\S]*?try \{\s*await accountDisplayFormatPreferencesReady;\s*const response = await fetch\(`\$\{API_BASE\}\/api\/account\/authenticator\/status`/);
  assert.match(page, /await window\.accountCentreLanguagePreferences\.loadLanguagePreferences\(headers\);[\s\S]*?finally \{\s*resolveAccountDisplayFormatPreferencesReady\(\);\s*\}/);
  assert.match(page, /finally \{\s*resolveAccountDisplayFormatPreferencesReady\(\);\s*if \(resolveAccountEmailDataReady\)/);
});

test('account date formatter falls back to Intl when the shared formatter is absent, empty, or throws', () => {
  const value = '2026-12-24T07:00:10.000Z';
  const expected = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' }).format(new Date(value));
  const formatters = [
    createAccountDateFormatter(),
    createAccountDateFormatter({ formatter: { normalize: () => ({}), formatDate: () => '' } }),
    createAccountDateFormatter({ formatter: { normalize: () => ({}), formatDate: () => { throw new Error('broken date formatter'); } } }),
    createAccountDateFormatter({ formatter: { normalize: () => { throw new Error('broken formatter'); } } }),
    createAccountDateFormatter({ preferences: { getDisplayFormat: () => { throw new Error('broken preferences'); } } })
  ];
  for (const formatDate of formatters) assert.equal(formatDate(value), expected);
  assert.equal(formatters[0](Date.parse(value)), expected, 'millisecond timestamps are supported');
  assert.equal(formatters[0](Math.floor(Date.parse(value) / 1000)), expected, 'second timestamps are supported');
});

test('security-option dates no longer hard-code a date order or locale time format', () => {
  for (const functionName of [
    'formatEmailPreferenceDate',
    'formatPasswordChangedAt',
    'showAuthenticatorState',
    'formatRecoveryCodeCreatedAt',
    'formatAuthenticatorDateAdded',
    'formatSessionTimestamp'
  ]) {
    const start = page.indexOf(`function ${functionName}(`);
    assert.ok(start >= 0, `${functionName} exists`);
    const nextFunction = page.indexOf('\n      function ', start + 1);
    const block = page.slice(start, nextFunction >= 0 ? nextFunction : page.length);
    assert.match(block, /formatAccountDisplayDate\(/, `${functionName} uses the shared account display formatter`);
  }
  assert.doesNotMatch(page, /new Intl\.DateTimeFormat\('en-GB',[\s\S]{0,250}function formatSessionTimestamp/);
});

test('sign-in dates skip invalid candidates and fall back to session creation time using the account format', () => {
  assert.match(page, /function formatSessionTimestamp\(\.\.\.values\)[\s\S]*?for \(const value of values\)[\s\S]*?if \(!Number\.isFinite\(date\.getTime\(\)\)\) continue;[\s\S]*?formatAccountDisplayDate\(date\)/);
  assert.match(page, /formatSessionTimestamp\(session\.firstLoginAt, session\.createdAt\)/);
  assert.match(page, /formatSessionTimestamp\(session\.lastLoginAt, session\.createdAt\)/);
});
