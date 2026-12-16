const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const accountCentrePath = path.resolve(__dirname, "../../specialgo-accountcentre.html");
const registerPath = path.resolve(__dirname, "../../specialgo-register.html");
const accountCentreSource = fs.readFileSync(accountCentrePath, "utf8");
const registerSource = fs.readFileSync(registerPath, "utf8");

test("visible account-centre radios use a centered orange dot when selected", () => {
    assert.match(accountCentreSource, /\.profile-gender-option input\[type="radio"\], \.regional-time-format-radio \{[^}]*border: 2px solid #AEB4BC; border-radius: 50%; background: var\(--surface\); -webkit-appearance: none; appearance: none;/);
    assert.match(accountCentreSource, /\.profile-gender-option input\[type="radio"\]::before, \.regional-time-format-radio::before \{ width: 8px; height: 8px; border-radius: 50%; background: var\(--accent\);/);
    assert.match(accountCentreSource, /\.regional-time-format-radio::before \{ transform: scale\(0\); opacity: 0; transition: transform \.14s ease, opacity \.14s ease; \}/);
    assert.match(accountCentreSource, /\.profile-gender-option input\[type="radio"\]:checked, \.regional-time-format-radio:checked \{ border-color: var\(--accent\); \}/);
    assert.match(accountCentreSource, /\.profile-gender-option input\[type="radio"\]:checked::before, \.regional-time-format-radio:checked::before \{ transform: scale\(1\); \}/);
    assert.match(accountCentreSource, /\.regional-time-format-radio:checked::before \{ opacity: 1; \}/);
    assert.doesNotMatch(accountCentreSource, /\.regional-time-format-choice input:checked \+ \.regional-time-format-choice-text/);
    assert.match(accountCentreSource, /\.profile-gender-option input:focus-visible \{ outline: 3px solid var\(--focus\); outline-offset: 2px; \}/);
    assert.match(accountCentreSource, /\.regional-time-format-radio \{ flex: 0 0 20px; width: 20px; height: 20px; margin: 0; cursor: pointer; \}/);
});

test("registration gender radios use the same centered orange dot treatment", () => {
    assert.match(registerSource, /\.gender-option input\[type="radio"\] \{ display: grid; place-items: center; padding: 0; border: 2px solid #AEB4BC; border-radius: 50%; background: var\(--surface\); -webkit-appearance: none; appearance: none;/);
    assert.match(registerSource, /\.gender-option input\[type="radio"\]::before \{ width: 8px; height: 8px; border-radius: 50%; background: var\(--accent\);/);
    assert.match(registerSource, /\.gender-option input\[type="radio"\]:checked \{ border-color: var\(--accent\); \}/);
    assert.match(registerSource, /\.gender-option input\[type="radio"\]:checked::before \{ transform: scale\(1\); \}/);
    assert.match(registerSource, /\.gender-option input:focus-visible \{ outline: 3px solid var\(--focus\); outline-offset: 3px; \}/);
});
