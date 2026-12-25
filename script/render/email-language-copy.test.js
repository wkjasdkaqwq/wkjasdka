const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const localeDir = path.resolve(__dirname, '../../resource/language/user-pages');
const manageEmailKey = 'Manage the email address associated with your account.';
const removedUnverifiedKey = 'This email address will be added as unverified.';
const securityKeys = {
  contact: 'If you have trouble signing in, or if we detect suspicious activity, SpecialGo will contact you at your email address.',
  changed: 'If you change your email address, SpecialGo will continue sending sign-in verification codes and security information to your previous address for one month after the change.'
};

const chineseCopy = {
  'zh-cn': {
    contact: '当你在登录方面遇到问题时，或我们发现可疑活动时，Echo 将通过你的辅助邮箱与您联系。',
    changed: '辅助邮箱在发生变更后的一个月内，您依旧可以通过原本的辅助邮箱接收 Echo 发送登录的安全信息。'
  },
  'zh-hk': {
    contact: '當你在登入方面遇到問題時，或我們發現可疑活動時，Echo 將透過你的輔助電郵與你聯絡。',
    changed: '輔助電郵在變更後的一個月內，你仍可透過原本的輔助電郵接收 Echo 發送的登入安全資訊。'
  },
  'zh-mo': {
    contact: '當你在登入方面遇到問題時，或我們發現可疑活動時，Echo 將透過你的輔助電郵與你聯絡。',
    changed: '輔助電郵在變更後的一個月內，你仍可透過原本的輔助電郵接收 Echo 發送的登入安全資訊。'
  },
  'zh-tw': {
    contact: '當您在登入方面遇到問題時，或我們發現可疑活動時，Echo 將透過您的輔助電子郵件與您聯絡。',
    changed: '輔助電子郵件在變更後的一個月內，您仍可透過原本的輔助電子郵件接收 Echo 發送的登入安全資訊。'
  }
};

const localeFiles = fs.readdirSync(localeDir).filter(name => name.endsWith('.json'));

test('email description has no terminal punctuation and unverified helper text is removed in every locale', () => {
  assert.ok(localeFiles.length > 0, 'locale dictionaries should be present');
  for (const file of localeFiles) {
    const dictionary = JSON.parse(fs.readFileSync(path.join(localeDir, file), 'utf8'));
    const translations = dictionary.settings?.__autoText || {};
    assert.ok(Object.hasOwn(translations, manageEmailKey), `${file}: source-compatible email description key`);
    assert.doesNotMatch(translations[manageEmailKey], /[.!。！？]$/u, `${file}: email description has terminal punctuation`);
    assert.ok(!Object.hasOwn(translations, removedUnverifiedKey), `${file}: unverified helper translation removed`);
  }

  const html = fs.readFileSync(path.resolve(__dirname, '../../specialgo-accountcentre.html'), 'utf8');
  assert.ok(!html.includes(removedUnverifiedKey), 'the unverified helper copy should not appear in the page');
  assert.match(html, /emailAddModalHelper\.textContent\s*=\s*email\s*\?\s*'A verification code will be sent to this email address\.'\s*:\s*''/);
});

test('email security copy uses the approved Echo wording in the Chinese locales', () => {
  for (const [locale, copy] of Object.entries(chineseCopy)) {
    const dictionary = JSON.parse(fs.readFileSync(path.join(localeDir, `${locale}.json`), 'utf8'));
    const translations = dictionary.settings?.__autoText || {};
    assert.equal(translations[securityKeys.contact], copy.contact, `${locale}: auxiliary email contact copy`);
    assert.equal(translations[securityKeys.changed], copy.changed, `${locale}: changed auxiliary email copy`);
  }
});
