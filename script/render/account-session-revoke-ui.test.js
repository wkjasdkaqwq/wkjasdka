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
