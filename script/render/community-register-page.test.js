const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const registerPage = fs.readFileSync(path.join(root, "specialgo-community-register.html"), "utf8");
const accountCentre = fs.readFileSync(path.join(root, "specialgo-accountcentre.html"), "utf8");

function sharingGroup(label) {
    const start = registerPage.indexOf(`<span>${label}</span>`);
    assert.notEqual(start, -1, `connection page should retain its ${label} group`);
    const end = registerPage.indexOf("</details>", start);
    assert.notEqual(end, -1, `${label} group should be closed`);
    return registerPage.slice(start, end);
}

test("Community connection enables all non-contact fields by default and keeps contact fields off", () => {
    const group = sharingGroup("Basic information");
    for (const [field, label, checked] of [
        ["name", "Name", "true"],
        ["avatar", "Avatar", "true"],
        ["gender", "Gender", "true"],
        ["birthDate", "Date of birth", "true"]
    ]) {
        const button = group.match(new RegExp(`<button\\b[^>]*data-profile-field="${field}"[^>]*>`));
        assert.ok(button, `${label} should have a sharing switch`);
        assert.match(button[0], new RegExp(`aria-checked="${checked}"`), `${label} should have the expected default authorization state`);
    }
    for (const field of ["name", "avatar"]) {
        const button = group.match(new RegExp(`<button\\b[^>]*data-profile-field="${field}"[^>]*>`));
        assert.ok(button);
        assert.match(button[0], /aria-disabled="true"/);
        assert.match(button[0], /\sdisabled(?:\s|>)/);
    }

    const contact = sharingGroup("Contact information");
    for (const field of ["phone", "email"]) {
        const button = contact.match(new RegExp(`<button\\b[^>]*data-profile-field="${field}"[^>]*>`));
        assert.ok(button, `${field} should have a sharing switch`);
        assert.match(button[0], /aria-checked="false"/);
    }

    const preferences = sharingGroup("Preferences");
    for (const field of ["language", "appearance"]) {
        const button = preferences.match(new RegExp(`<button\\b[^>]*data-profile-field="${field}"[^>]*>`));
        assert.ok(button, `${field} should have a sharing switch`);
        assert.match(button[0], /aria-checked="true"/);
    }
});

test("the manual Community profile retrieval screen exposes gender and birth date", () => {
    assert.match(accountCentre, /data-community-sync-field="gender"/);
    assert.match(accountCentre, /data-community-sync-field="birthDate"/);
});

test("all supported account locales already translate the new connection option labels", () => {
    const localeDirectory = path.join(root, "resource/language/user-pages");
    const localeFiles = fs.readdirSync(localeDirectory).filter(file => file.endsWith(".json"));
    assert.ok(localeFiles.length > 0, "expected user-page locale dictionaries");
    for (const file of localeFiles) {
        const dictionary = JSON.parse(fs.readFileSync(path.join(localeDirectory, file), "utf8"));
        const serialized = JSON.stringify(dictionary);
        assert.match(serialized, /"Gender"/u, `${file} should contain a Gender translation`);
        assert.match(serialized, /"Date of birth"/u, `${file} should contain a Date of birth translation`);
    }
});
