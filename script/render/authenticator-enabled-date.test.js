const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const localeDir = path.resolve(__dirname, '../../resource/language/user-pages');
const key = 'Enabled time: {value1}';
const expected = {
  'de.json': 'Aktivierungszeit: {value1}',
  'en-gb.json': 'Enabled time: {value1}',
  'fr.json': 'Heure d’activation : {value1}',
  'ru.json': 'Время включения: {value1}',
  'zh-cn.json': '启用时间：{value1}',
  'zh-hk.json': '啟用時間：{value1}',
  'zh-mo.json': '啟用時間：{value1}',
  'zh-tw.json': '啟用時間：{value1}'
};

test('authenticator enabled time label is translated in every supported locale', () => {
  for (const [file, translation] of Object.entries(expected)) {
    const dictionary = JSON.parse(fs.readFileSync(path.join(localeDir, file), 'utf8'));
    assert.equal(dictionary.settings?.__autoText?.[key], translation, `${file}: enabled time label`);
  }
});

test('authenticator enabled time uses the account date format and never falls back to a timestamp', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../../specialgo-accountcentre.html'), 'utf8');
  assert.match(html, /const enabledDate = Number\.isNaN\(date\.getTime\(\)\) \? '' : formatAccountDisplayDate\(date\);/);
  assert.match(html, /authenticatorEnabledAt\.textContent = enabledDate \? `Enabled time: \$\{enabledDate\}` : '';/);
  assert.doesNotMatch(html, /Enabled:\s*\$\{enabledAt\}/);
  const formatter = html.match(/function formatAccountDisplayDate\(value\) \{([\s\S]*?)\n      \}/)?.[1] || '';
  assert.match(formatter, /const preferredSettings = window\.accountCentreLanguagePreferences\?\.getDisplayFormat\?\.\(\);/);
  assert.match(formatter, /formatter\?\.normalize\?\.\(preferredSettings\) \|\| formatter\?\.DEFAULT_DISPLAY_FORMAT/);
  assert.match(formatter, /formatter\.formatDate\(date, locale, settings\)/);
  assert.match(formatter, /new Intl\.DateTimeFormat\(locale, \{ dateStyle: 'medium' \}\)/);
  assert.match(html, /function formatAuthenticatorDateAdded\(value\) \{\s*if \(value == null \|\| value === ''\) return '';/);
  assert.match(html, /const enabledAt = result\.enabled \? formatAuthenticatorDateAdded\(result\.enabledAt\) : '';/);
  assert.match(html, /enabledAt \? `Enabled time: \$\{enabledAt\}` : 'Authenticator enabled'/);
  assert.match(html, /setAccountSignInOptionSummary\('authenticator', 'Checking status…'\)/);
  assert.match(html, /setAccountSignInOptionSummary\('authenticator', 'Status unavailable'\)/);
  assert.match(html, /field !== 'authenticator' && isValidAccountSignInOptionSummary/);
  assert.match(html, /field === 'authenticator' \|\| accountSignInOptionFreshFields\.has\(field\)/);
  assert.match(html, /id="accountAuthenticatorStatusText"[^>]*>Checking status…<\/span>/);
});
