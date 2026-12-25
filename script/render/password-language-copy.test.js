const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sourceKeys = {
  description: 'Please choose a strong password and do not reuse it for other accounts.',
  staticStrength: 'Password strength: Use at least 8 characters. For a stronger password, add uppercase and lowercase letters or special characters.',
  dynamicStrength: 'Password strength: Please use at least 8 characters. For a stronger password, add uppercase and lowercase letters or special characters.',
  otherDevices: 'After changing your password, you’ll be signed out on your other devices. You can also choose to keep them signed in.',
  signOutDevicesLabel: 'Sign out of other devices'
};

const expected = {
  'zh-cn': {
    description: '请设置一个安全系数高的密码，且不要将其重复用于其他账号。',
    strength: '密码强度：请至少使用 8 个字符。建议添加大小写字母或特殊字符以提高密码安全强度',
    otherDevices: '在修改密码后，其它设备将会被注销。当然你也可以选择保留登录活动。',
    signOutDevicesLabel: '注销已登录设备'
  },
  'zh-hk': {
    description: '請設定一個安全係數高的密碼，且不要將其重複用於其他帳戶。',
    strength: '密碼強度：請至少使用 8 個字元。建議加入大小寫字母或特殊字元，以提升密碼安全性',
    otherDevices: '在修改密碼後，其他裝置將會被登出。當然，您也可以選擇保留登入狀態。',
    signOutDevicesLabel: '登出已登入的裝置'
  },
  'zh-mo': {
    description: '請設定一個安全係數高的密碼，且不要將其重複用於其他帳戶。',
    strength: '密碼強度：請至少使用 8 個字元。建議加入大小寫字母或特殊字元，以提升密碼安全性',
    otherDevices: '在修改密碼後，其他裝置將會被登出。當然，您也可以選擇保留登入狀態。',
    signOutDevicesLabel: '登出已登入裝置'
  },
  'zh-tw': {
    description: '請設定一個安全係數高的密碼，且不要將其重複用於其他帳號。',
    strength: '密碼強度：請至少使用 8 個字元。建議加入大小寫字母或特殊字元，以提升密碼安全性',
    otherDevices: '在修改密碼後，其他裝置將會被登出。當然，您也可以選擇保留登入狀態。',
    signOutDevicesLabel: '登出已登入的裝置'
  }
};

test('password copy follows the approved simplified Chinese and corresponding traditional Chinese wording', () => {
  for (const [locale, copy] of Object.entries(expected)) {
    const dictionary = JSON.parse(fs.readFileSync(
      path.resolve(__dirname, `../../resource/language/user-pages/${locale}.json`),
      'utf8'
    ));
    const translations = dictionary.settings?.__autoText || {};
    assert.equal(translations[sourceKeys.description], copy.description, `${locale}: password guidance`);
    assert.equal(translations[sourceKeys.staticStrength], copy.strength, `${locale}: initial password strength guidance`);
    assert.equal(translations[sourceKeys.dynamicStrength], copy.strength, `${locale}: live password strength guidance`);
    assert.equal(translations[sourceKeys.otherDevices], copy.otherDevices, `${locale}: other-device sign-out explanation`);
    assert.equal(translations[sourceKeys.signOutDevicesLabel], copy.signOutDevicesLabel, `${locale}: sign-out devices label`);
  }
});
