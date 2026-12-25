const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.resolve(__dirname, '../../specialgo-accountcentre.html'), 'utf8');

test('authenticator setup accepts the SVG QR data URL returned by the Cloudflare API', () => {
  assert.ok(
    html.includes('data:image\\/(?:png|svg\\+xml);base64,'),
    'the setup response validator must allow both SVG and PNG data URLs'
  );
});

test('current authenticator code prompt is translated in every supported account-centre locale', () => {
  const key = 'Enter the current 6-digit code from your authenticator app.';
  for (const locale of ['en-gb', 'zh-cn', 'zh-hk', 'zh-mo', 'zh-tw', 'ru', 'de', 'fr']) {
    const dictionary = JSON.parse(fs.readFileSync(
      path.resolve(__dirname, `../../resource/language/user-pages/${locale}.json`),
      'utf8'
    ));
    assert.ok(dictionary.settings?.__autoText?.[key], `missing authenticator prompt translation for ${locale}`);
  }
});
