const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const page = fs.readFileSync(path.resolve(__dirname, '../../specialgo-accountcentre.html'), 'utf8');
const preferences = fs.readFileSync(path.resolve(__dirname, '../account-language-preferences.js'), 'utf8');

test('account-centre date formatter reads the selected account display format', () => {
  assert.match(preferences, /getDisplayFormat\(\)\s*\{\s*return currentDisplayFormat\(\) \|\| window\.CommunityDisplayFormat\?\.DEFAULT_DISPLAY_FORMAT/);
  assert.match(page, /function formatAccountDisplayDate\(value\)[\s\S]*?getDisplayFormat\?\.\(\)[\s\S]*?formatter\.formatDate\(date, locale, settings\)/);
  assert.doesNotMatch(page, /formatAccountDisplayDate\([^)]*,\s*true\)/);
  assert.doesNotMatch(page, /function formatAccountDisplayDate\(value\)[\s\S]*?formatDateTime\(/);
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
