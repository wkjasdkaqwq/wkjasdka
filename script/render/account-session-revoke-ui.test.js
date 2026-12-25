const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.resolve(__dirname, '../../specialgo-accountcentre.html'), 'utf8');

test('device sign-out confirmation prevents duplicate submissions while the dialog closes', () => {
  assert.match(html, /function openSignedInDeviceSignOutConfirm\(session, actionButton, returnFocusTarget\) \{\s*pendingSignedInDeviceSignOut = \{ session, actionButton, returnFocusTarget \};\s*confirmSignedInDeviceSignOut\.disabled = false;/);
  assert.match(html, /confirmSignedInDeviceSignOut\.addEventListener\('click', async \(\) => \{\s*const pending = pendingSignedInDeviceSignOut;\s*if \(!pending \|\| confirmSignedInDeviceSignOut\.disabled\) return;\s*confirmSignedInDeviceSignOut\.disabled = true;\s*await closeSignedInDeviceDialog/);
});

test('a device already revoked by a duplicate request is treated as success and the list refreshes', () => {
  const start = html.indexOf('async function signOutOtherDevice(session, actionButton)');
  const end = html.indexOf('\n      function openSignedInDeviceRename(', start);
  assert.ok(start >= 0 && end > start, 'sign-out handler is present');
  const handler = html.slice(start, end);
  assert.match(handler, /if \(!response\.ok && response\.status !== 404\) throw new Error/);
  assert.match(handler, /await loadSignedInDevices\(\);\s*signedInDevicesStatus\.hidden = true;/);
});

test('close-account action is hold-gated and opens an information-only dialog', () => {
  const start = html.indexOf('const CLOSE_ACCOUNT_HOLD_DURATION_MS = 800;');
  const end = html.indexOf("signoutButton.addEventListener('click'", start);
  assert.ok(start >= 0 && end > start, 'the close-account hold handler is present before the independent sign-out handler');
  const holdHandler = html.slice(start, end);

  assert.match(html, /id="signoutButton"[^>]*>[\s\S]*?id="closeAccountButton"/);
  assert.match(html, /id="closeAccountButton"[^>]*aria-haspopup="dialog"[^>]*aria-controls="closeAccountDialog"[^>]*aria-describedby="closeAccountHint"/);
  assert.match(html, /class="close-account-sr-only" id="closeAccountHint" data-i18n="closeAccountHoldHint"/);
  assert.match(html, /id="closeAccountTooltip" role="tooltip" data-i18n="closeAccountHoldTooltip" hidden>Press and hold<\/span>/);
  assert.doesNotMatch(html, /class="close-account-hint"|<p[^>]*id="closeAccountHint"/, 'the hold hint must not render as a separate visible line');
  assert.match(html, /html:has\(#closeAccountDialog\[open\]\), body:has\(#closeAccountDialog\[open\]\)\s*\{\s*overflow:\s*hidden;\s*overscroll-behavior:\s*none;\s*\}/, 'the page should not scroll while the information dialog is open');
  assert.match(html, /\.close-account-button::after\s*\{[^}]*inset:\s*1px;[^}]*transform:\s*scaleX\(0\);[^}]*transform-origin:\s*left/);
  assert.match(html, /\.close-account-button\.is-holding::after\s*\{[^}]*transform:\s*scaleX\(1\);\s*transition:\s*transform\s+\.8s\s+linear/);
  assert.match(html, /\.close-account-label\s*\{[^}]*z-index:\s*1/);
  assert.match(html, /\.authenticator-danger-button\s*\{\s*background:\s*#b42318;\s*\}/);
  assert.match(html, /\.authenticator-danger-button:hover\s*\{\s*background:\s*#8f1d14;/);
  assert.match(html, /class="signout-button authenticator-danger-button" id="recoveryCodeDisableButton"/);
  assert.match(html, /class="signout-button authenticator-danger-button close-account-button" id="closeAccountButton"/);
  assert.doesNotMatch(html, /html\.dark-mode \.close-account-button\s*\{/);
  assert.match(holdHandler, /setTimeout\(\(\) => \{[\s\S]*?closeAccountDialog\.showModal\(\)/);
  assert.match(holdHandler, /event\.detail === 0\) \{[\s\S]*?openCloseAccountInformation\(\)/, 'keyboard activation should remain accessible');
  assert.match(holdHandler, /closeAccountButton\.addEventListener\('click', event => \{[\s\S]*?showCloseAccountTooltip\(\)/, 'a pointer click should display the hold tooltip');
  assert.match(holdHandler, /closeAccountButton\.addEventListener\('blur', hideCloseAccountTooltip\)/, 'the tooltip should hide when the button loses focus');
  assert.match(holdHandler, /closeAccountHoldTriggered = true;[\s\S]*?if \(closeAccountHoldTriggered\) \{\s*closeAccountHoldTriggered = false;\s*return;/, 'a successful hold should not display the tooltip on pointer release');
  assert.doesNotMatch(holdHandler, /fetch\(|API_BASE|\/api\//, 'opening the information dialog must not submit an account action');
  assert.match(html, /closeAccountInformationOnly/);
  assert.match(html, /\.signed-in-device-signout-dialog\[open\]\.is-closing[^}]*\{[^}]*animation:\s*signed-in-device-dialog-out/);
  assert.match(html, /closeAccountDialogDismiss\.addEventListener\('click', \(\) => closeSignedInDeviceDialog\(closeAccountDialog\)\)/, 'the close button should play the exit animation');
  assert.match(html, /closeAccountDialog\.addEventListener\('cancel', event => \{\s*event\.preventDefault\(\);\s*closeSignedInDeviceDialog\(closeAccountDialog\);\s*\}\)/, 'Escape should play the exit animation');

  const languageDirectory = path.resolve(__dirname, '../../resource/language/user-pages');
  for (const locale of ['de.json', 'en-gb.json', 'fr.json', 'ru.json', 'zh-cn.json', 'zh-hk.json', 'zh-mo.json', 'zh-tw.json']) {
    const settings = JSON.parse(fs.readFileSync(path.join(languageDirectory, locale), 'utf8')).settings.__autoText;
    for (const key of ['closeAccountAction', 'closeAccountHoldHint', 'closeAccountHoldTooltip', 'closeAccountInformationOnly']) {
      assert.equal(typeof settings[key], 'string', `${locale} is missing ${key}`);
      assert.ok(settings[key].trim(), `${locale} has an empty ${key}`);
    }
  }
});

test('pointer-opened dialogs suppress transient focus outlines without removing designated return-focus rings', () => {
  const firstScript = html.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1] || '';
  assert.match(firstScript, /addEventListener\('pointerdown',[\s\S]*?classList\.add\('pointer-focus-active'\)[\s\S]*?, true\)/);
  assert.match(firstScript, /addEventListener\('keydown',[\s\S]*?classList\.remove\('pointer-focus-active'\)[\s\S]*?, true\)/);
  assert.match(html, /html\.pointer-focus-active :focus-visible:not\(\.is-email-modal-return-focus\):not\(\.is-dialog-return-focus\) \{ outline: none !important; box-shadow: none !important; \}/);
  assert.match(html, /html\.pointer-focus-active \.email-modal-close\.is-email-modal-initial-focus:focus \{ outline: none !important; \}/);
  assert.match(html, /html\.pointer-focus-active \.email-input-capsule:has\(input:focus-visible\) \{ outline: none !important; \}/);
  assert.doesNotMatch(html, /\.country-close:focus\s*\{/);
  assert.match(html, /\.email-add-button\.is-email-modal-return-focus:focus/);
  assert.match(html, /\.signed-in-device-more\.is-dialog-return-focus/);
});
