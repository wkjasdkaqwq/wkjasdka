const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'wkjasdka.html'), 'utf8');
const localeDir = path.join(root, 'resource/language');
const expectedLabels = {
  'de.json': 'Unterstützen',
  'en-gb.json': 'Sponsor',
  'fr.json': 'Soutenir',
  'ru.json': 'Спонсорство',
  'zh-cn.json': '赞助',
  'zh-hk.json': '贊助',
  'zh-mo.json': '贊助',
  'zh-tw.json': '贊助'
};

test('main site sponsor link appears directly above About with the Valentine icon', () => {
  const sponsorIndex = html.indexOf('id="sponsor-link"');
  const aboutIndex = html.indexOf('id="about-link"');
  assert.ok(sponsorIndex >= 0 && sponsorIndex < aboutIndex, 'Sponsor must appear before About');
  const sponsorTag = html.slice(html.lastIndexOf('<li', sponsorIndex), html.indexOf('</li>', sponsorIndex));
  assert.match(sponsorTag, /href="https:\/\/sponsor\.wkjasdka\.net"/);
  assert.match(sponsorTag, /resource\/icon\/bootstrap-icons\/valentine\.svg/);
  assert.match(sponsorTag, /data-i18n="sponsorLink"/);
  assert.ok(fs.existsSync(path.join(root, 'resource/icon/bootstrap-icons/valentine.svg')));
  assert.match(html, /\.dark-mode \.sponsor-link-icon \{\s*filter:\s*invert\(1\);\s*\}/);
});

test('sponsor menu label is translated in every supported home locale', () => {
  for (const [file, expected] of Object.entries(expectedLabels)) {
    const dictionary = JSON.parse(fs.readFileSync(path.join(localeDir, file), 'utf8'));
    assert.equal(dictionary.home?.sponsorLink, expected, `${file}: sponsor label`);
  }
});
