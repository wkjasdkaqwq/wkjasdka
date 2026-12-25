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

test('authenticator code validation prompts are translated in every supported account-centre locale', () => {
  const keys = [
    'Enter the current 6-digit code from your authenticator app.',
    'Enter the 6-digit code shown in your authenticator app.'
  ];
  for (const locale of ['en-gb', 'zh-cn', 'zh-hk', 'zh-mo', 'zh-tw', 'ru', 'de', 'fr']) {
    const dictionary = JSON.parse(fs.readFileSync(
      path.resolve(__dirname, `../../resource/language/user-pages/${locale}.json`),
      'utf8'
    ));
    for (const key of keys) {
      assert.ok(dictionary.settings?.__autoText?.[key], `missing authenticator prompt translation for ${locale}: ${key}`);
      if (locale !== 'en-gb') assert.notEqual(dictionary.settings.__autoText[key], key, `untranslated prompt for ${locale}: ${key}`);
    }
  }
});

test('authenticator front-end status and error literals have translations in every supported locale', () => {
  const start = html.indexOf('function showAuthenticatorState(');
  const end = html.indexOf("window.addEventListener('pagehide', clearAuthenticatorSensitiveState)", start);
  assert.ok(start >= 0 && end > start, 'authenticator front-end section exists');
  const source = html.slice(start, end);
  const patterns = [
    /reportAuthenticatorError\('([^']+)'/g,
    /setAuthenticatorBusy\((?:true|false),\s*'([^']*)'/g,
    /showAuthenticatorRouteFeedback\('([^']+)'/g,
    /new Error\('([^']+)'\)/g
  ];
  const messages = [...new Set(patterns.flatMap(pattern => [...source.matchAll(pattern)].map(match => match[1])).filter(Boolean))];
  assert.equal(messages.length, 12, 'the authenticator front-end message inventory is complete');
  for (const locale of ['en-gb', 'zh-cn', 'zh-hk', 'zh-mo', 'zh-tw', 'ru', 'de', 'fr']) {
    const dictionary = JSON.parse(fs.readFileSync(
      path.resolve(__dirname, `../../resource/language/user-pages/${locale}.json`),
      'utf8'
    ));
    const translations = dictionary.settings?.__autoText || {};
    for (const message of messages) {
      assert.ok(translations[message], `missing authenticator UI translation for ${locale}: ${message}`);
      if (locale !== 'en-gb') assert.notEqual(translations[message], message, `untranslated authenticator UI message for ${locale}: ${message}`);
    }
  }
});

test('all authenticator API response messages have translations in every supported locale', () => {
  const routePath = path.resolve(__dirname, '../cloudflare/api/src/routes/account-mfa.ts');
  const route = fs.readFileSync(routePath, 'utf8');
  const start = route.indexOf('// --- authenticator ---');
  const end = route.indexOf('// --- two-step ---', start);
  assert.ok(start >= 0 && end > start, 'authenticator route section exists');
  const messages = [...new Set([...route.slice(start, end).matchAll(/message:\s*"([^"]+)"/g)].map(match => match[1]))];
  assert.equal(messages.length, 16, 'the authenticator route message inventory is complete');
  for (const locale of ['en-gb', 'zh-cn', 'zh-hk', 'zh-mo', 'zh-tw', 'ru', 'de', 'fr']) {
    const dictionary = JSON.parse(fs.readFileSync(
      path.resolve(__dirname, `../../resource/language/user-pages/${locale}.json`),
      'utf8'
    ));
    const translations = dictionary.settings?.__autoText || {};
    for (const message of messages) {
      assert.ok(translations[message], `missing authenticator API translation for ${locale}: ${message}`);
      if (locale !== 'en-gb') assert.notEqual(translations[message], message, `untranslated authenticator API message for ${locale}: ${message}`);
    }
  }
});
