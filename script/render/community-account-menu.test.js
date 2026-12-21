const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "../..");
const source = fs.readFileSync(path.join(root, "script/community-account-menu.js"), "utf8");
const pages = [
  fs.readFileSync(path.join(root, "community.html"), "utf8"),
  fs.readFileSync(path.join(root, "script/render/_protected/community.html"), "utf8")
];

function harness() {
  const handlers = {};
  const documentHandlers = {};
  const classes = new Set();
  const toggle = {
    attrs: { "aria-expanded": "false" }, hidden: false,
    addEventListener(type, fn) { handlers[`toggle:${type}`] = fn; },
    setAttribute(name, value) { this.attrs[name] = value; },
    getAttribute(name) { return this.attrs[name]; },
    contains(target) { return target === this; },
    focus() { this.focused = true; }
  };
  const link = { closest(selector) { return selector === "a" ? this : null; } };
  const menu = {
    hidden: true,
    classList: {
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      contains(name) { return classes.has(name); }
    },
    addEventListener(type, fn) { handlers[`menu:${type}`] = fn; },
    contains(target) { return target === this || target === link; }
  };
  const document = {
    getElementById(id) { return id === "siteAccountMenuToggle" ? toggle : id === "siteAccountMenu" ? menu : null; },
    addEventListener(type, fn) { documentHandlers[type] = fn; }
  };
  const window = {
    requestAnimationFrame(fn) { fn(); }, clearTimeout() {}, setTimeout(fn) { fn(); return 1; },
    matchMedia() { return { matches: false }; }
  };
  vm.runInNewContext(source, { window, document });
  return { toggle, menu, handlers, documentHandlers, link };
}

test("account avatar opens and toggles the left-aligned account menu", () => {
  const h = harness();
  h.handlers["toggle:click"]();
  assert.equal(h.menu.hidden, false);
  assert.equal(h.menu.classList.contains("is-open"), true);
  assert.equal(h.toggle.getAttribute("aria-expanded"), "true");
  h.handlers["toggle:click"]();
  assert.equal(h.toggle.getAttribute("aria-expanded"), "false");
  assert.equal(h.menu.hidden, true);
});

test("outside click closes the account menu and Escape restores focus", () => {
  const h = harness();
  h.handlers["toggle:click"]();
  h.documentHandlers.pointerdown({ target: {} });
  assert.equal(h.toggle.getAttribute("aria-expanded"), "false");
  h.handlers["toggle:click"]();
  let prevented = false;
  h.documentHandlers.keydown({ key: "Escape", preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(h.toggle.focused, true);
  assert.equal(h.toggle.getAttribute("aria-expanded"), "false");
});

test("Community pages place a localized account-centre link in a left-opening avatar menu", () => {
  for (const page of pages) {
    assert.match(page, /id="siteAccountMenuToggle"[^>]*aria-controls="siteAccountMenu"/);
    assert.match(page, /class="site-account-menu" id="siteAccountMenu"[\s\S]*?href="https:\/\/account\.specialgo\.net\/" role="menuitem" data-i18n="accountCentre"/);
    assert.match(page, /community-account-menu\.js\?v=20261221-avatar-account-menu-v1/);
    assert.match(page, /\.site-account-menu \{[^}]*right: 4\.125rem/);
  }
  for (const locale of ["de", "en-gb", "fr", "ru", "zh-cn", "zh-hk", "zh-mo", "zh-tw"]) {
    const data = JSON.parse(fs.readFileSync(path.join(root, `resource/language/${locale}.json`), "utf8"));
    assert.ok(data.community.accountCentre);
    assert.ok(data.community.accountMenuLabel);
    assert.ok(data.community.accountMenuToggle);
  }
});
