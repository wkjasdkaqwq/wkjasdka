const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const page = fs.readFileSync(path.resolve(__dirname, '../../sponsor/index.html'), 'utf8');

test('Sponsor page keeps navigation while leaving the content area empty', () => {
  assert.match(page, /<nav class="navbar" id="navbar">/);
  assert.match(page, /<main class="content" id="mainContent" aria-label="Sponsor page content"><\/main>/);
  assert.doesNotMatch(page, /id="infoCard[12]"|class="project-card"|class="projects-section"|<footer>/);
  assert.doesNotMatch(page, /getElementById\('infoCard|cardContainer/);
});

test('Sponsor navbar restores a keyboard-accessible account avatar menu linking to the account centre', () => {
  assert.match(page, /id="siteAccountAvatarFallback"/);
  assert.match(page, /id="siteAccountAvatar"/);
  assert.match(page, /id="siteAccountMenuToggle"[^>]*aria-controls="siteAccountMenu"[^>]*aria-expanded="false"/);
  assert.match(page, /id="siteAccountMenu" role="menu"[\s\S]*?href="https:\/\/account\.specialgo\.net\/" role="menuitem">Account centre<\/a>/);
  assert.match(page, /site-account-avatar\.js\?v=/);
  assert.match(page, /community-account-menu\.js\?v=20261221-avatar-account-menu-v1/);
});
