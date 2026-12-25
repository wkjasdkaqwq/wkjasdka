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
