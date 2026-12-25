const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const localeDir = path.resolve(__dirname, '../../resource/language/user-pages');
const key = 'Enabled date: {value1}';
const expected = {
  'de.json': 'Aktivierungsdatum: {value1}',
  'en-gb.json': 'Enabled date: {value1}',
  'fr.json': 'Date d’activation : {value1}',
  'ru.json': 'Дата включения: {value1}',
  'zh-cn.json': '启用日期：{value1}',
  'zh-hk.json': '啟用日期：{value1}',
  'zh-mo.json': '啟用日期：{value1}',
  'zh-tw.json': '啟用日期：{value1}'
};

test('authenticator enabled date label is translated in every supported locale', () => {
  for (const [file, translation] of Object.entries(expected)) {
    const dictionary = JSON.parse(fs.readFileSync(path.join(localeDir, file), 'utf8'));
    assert.equal(dictionary.settings?.__autoText?.[key], translation, `${file}: enabled date label`);
  }
});

test('authenticator enabled date uses the account date format and never falls back to a timestamp', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../../specialgo-accountcentre.html'), 'utf8');
  assert.match(html, /const enabledDate = Number\.isNaN\(date\.getTime\(\)\) \? '' : formatAccountDisplayDate\(date\);/);
  assert.match(html, /authenticatorEnabledAt\.textContent = enabledDate \? `Enabled date: \$\{enabledDate\}` : '';/);
  assert.doesNotMatch(html, /Enabled:\s*\$\{enabledAt\}/);
  assert.match(html, /function formatAccountDisplayDate\(value\)[\s\S]*?formatter\.formatDate\(date, locale, settings\)/);
});
