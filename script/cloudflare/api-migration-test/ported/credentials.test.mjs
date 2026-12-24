// EXPERIMENT ONLY. No production credentials, network, database or account
// operations. Run: node --test script/cloudflare/api-migration-test/ported/credentials.test.mjs
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { runInNewContext } from 'node:vm';
import {
    createPasswordHash, createPasswordChangeHash, derivePasswordHash, verifyPassword,
    generateHexToken, generateSessionToken, generateHandoffCode, generateSsoAuthorizationCode,
    generateCommunitySessionToken, generateLoginChallengeToken, generateRegistrationToken,
    generateSsoStateOrVerifier, generateSsoState, generateSsoVerifier, hashSessionToken,
    hmacRegistrationValue, safeHexEqual, safeStringEqual, s256Challenge
} from './credentials.mjs';

const salt16 = '00112233445566778899aabbccddeeff';
const salt32 = salt16 + salt16;
const password = 'correct horse battery staple';
// Python hashlib.scrypt n=16384,r=8,p=1,dklen=64 over UTF-8 salt TEXT.
const hash16 = '5699cfee2c5c280e66678242092f368ce88ff05305af2c75a9e629d473deb2165b3797e0e31ec3cda30414573befb697f928384c38b187e8c176107e5be20f01';
const hash32 = '07dd715641de89c887d01cb7ea0e465505da7cf727927dae9ff240c489f52e2e7d7f5f224a59e05e1e0c91288555a6eee8402faf5838a3c78cb54f32cf4b4feb';
const mixedSaltHash = '6d2dff0817469c6e147a7230dc3cee99fe0d7c7ce06298ba7aa20769cfb9814f2b7e1cf6a31498144374bf49adc5ec62e1e60e64f82d0f263bcf559c68ffc484';
const publicKey = '0123456789abcdef0123456789abcdef'; // public fixture only
const require = createRequire(import.meta.url);
const originalSso = require('../../../render/community-sso.js');
const serverSource = readFileSync(new URL('../../../render/server.js', import.meta.url), 'utf8');

// Evaluate only the exact isolated, side-effect-free functions from server.js:
// do not import the server, start an app, touch its database or access secrets.
function originalServerFunction(name, globals = {}) {
    const expression = new RegExp(`(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`);
    const match = serverSource.match(expression);
    assert.ok(match, `original source function ${name} exists`);
    return runInNewContext(`(${match[0]})`, {
        crypto, Buffer, scryptAsync: promisify(crypto.scrypt), PASSWORD_KEY_LENGTH: 64, ...globals
    });
}
const sourceCreatePasswordHash = originalServerFunction('createPasswordHash');
const sourceHashSessionToken = originalServerFunction('hashSessionToken');
const sourceSafeHexEqual = originalServerFunction('safeHexEqual');
const sourceHmacRegistrationValue = originalServerFunction('hmacRegistrationValue', {
    getRegistrationHmacSecret: () => publicKey
});

function nodeScrypt(p, s) { return crypto.scryptSync(p, s, 64).toString('hex'); }
function assertHex(value, n) {
    assert.equal(typeof value, 'string');
    assert.equal(value.length, n);
    assert.match(value, /^[0-9a-f]+$/);
}
function assertBase64url32(value) {
    assert.equal(typeof value, 'string');
    assert.equal(value.length, 43);
    assert.match(value, /^[A-Za-z0-9_-]{43}$/);
    const decoded = Buffer.from(value, 'base64url');
    assert.equal(decoded.length, 32);
    assert.equal(decoded.toString('base64url'), value);
}

// Fixed vectors also detect the common bug of hex-decoding the salt first.
test('scrypt fixed independent vectors use UTF-8 hex text, not decoded salt', async () => {
    assert.equal(await derivePasswordHash(password, salt16), hash16);
    assert.equal(await derivePasswordHash('密碼🔒', salt32), hash32);
    assert.equal(await derivePasswordHash('PaSs wörD', 'AABBCCDDEEFF00112233445566778899'), mixedSaltHash);
    assert.notEqual(hash16, crypto.scryptSync(password, Buffer.from(salt16, 'hex'), 64).toString('hex'));
    assert.equal(nodeScrypt(password, salt16), hash16);
    assert.equal(nodeScrypt('密碼🔒', salt32), hash32);
});

test('Render createPasswordHash and password-change salts verify bidirectionally', async () => {
    const source = await sourceCreatePasswordHash(password);
    assertHex(source.salt, 32);
    assertHex(source.hash, 128);
    assert.equal(source.hash, await derivePasswordHash(password, source.salt));
    assert.equal(await verifyPassword(password, source.salt, source.hash), true);
    for (const [create, saltLength] of [[createPasswordHash, 32], [createPasswordChangeHash, 64]]) {
        const result = await create(password);
        assert.deepEqual(Object.keys(result).sort(), ['hash', 'salt']);
        assertHex(result.salt, saltLength);
        assertHex(result.hash, 128);
        assert.equal(result.hash, nodeScrypt(password, result.salt));
        assert.equal(await verifyPassword(password, result.salt, result.hash), true);
    }
});

test('verification preserves password and salt case, and hex hash comparison ignores case', async () => {
    assert.equal(await verifyPassword(password, salt16, hash16.toUpperCase()), true);
    assert.equal(await verifyPassword('Correct horse battery staple', salt16, hash16), false);
    assert.equal(await verifyPassword(password, 'ff' + salt16.slice(2), hash16), false);
    assert.equal(await verifyPassword(password, salt16.toUpperCase(), hash16), false);
    assert.notEqual(await derivePasswordHash(password, salt16.toUpperCase()), hash16);
    const x = await derivePasswordHash(' Password ', salt16);
    assert.notEqual(x, await derivePasswordHash('Password', salt16));
    assert.notEqual(await derivePasswordHash('é', salt16), await derivePasswordHash('e\u0301', salt16));
});

test('exact Node scrypt cost/length is fixed and no weaker knobs are accepted', async () => {
    const original = crypto.scrypt;
    let seen;
    const spy = mock.method(crypto, 'scrypt', function (p, s, keyLength, options, callback) {
        seen = { p, s, keyLength, options: { ...options } };
        return original.call(this, p, s, keyLength, options, callback);
    });
    try {
        assert.equal(await derivePasswordHash(password, salt16), hash16);
        assert.equal(seen.p, password);
        assert.equal(seen.s, salt16);
        assert.equal(seen.keyLength, 64);
        assert.deepEqual(seen.options, { N: 16384, r: 8, p: 1, maxmem: 33554432 });
        assert.equal(spy.mock.callCount(), 1);
        await assert.rejects(derivePasswordHash(password, salt16, { N: 2 }), TypeError);
        await assert.rejects(createPasswordHash(password, 1), TypeError);
        await assert.rejects(createPasswordChangeHash(password, 1), TypeError);
        await assert.rejects(verifyPassword(password, salt16, hash16, { N: 2 }), TypeError);
        assert.equal(spy.mock.callCount(), 1);
    } finally { spy.mock.restore(); }
});

test('password lengths/types and salt lengths/hex syntax are validated', async () => {
    for (const bad of [null, undefined, 1, {}, [], Buffer.from('x'), '', 'a'.repeat(1025)]) {
        await assert.rejects(derivePasswordHash(bad, salt16), TypeError);
        await assert.rejects(createPasswordHash(bad), TypeError);
        await assert.rejects(createPasswordChangeHash(bad), TypeError);
        await assert.rejects(verifyPassword(bad, salt16, hash16), TypeError);
    }
    for (const bad of [null, undefined, 1, {}, Buffer.from(salt16), '', 'a'.repeat(31), 'a'.repeat(33),
        'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(32), 'a'.repeat(31) + '\n', salt16 + '\n']) {
        await assert.rejects(derivePasswordHash(password, bad), TypeError);
        await assert.rejects(verifyPassword(password, bad, hash16), TypeError);
    }
    assert.equal(await derivePasswordHash('x', salt16), nodeScrypt('x', salt16));
    assert.equal(await derivePasswordHash('x'.repeat(1024), salt16), nodeScrypt('x'.repeat(1024), salt16));
});

test('malformed password hashes fail closed rather than Node permissive hex truncation', async () => {
    for (const bad of [null, undefined, 123, {}, Buffer.from(hash16), '', hash16.slice(1), hash16 + 'a',
        hash16 + '\n', hash16 + 'junk', 'g' + hash16.slice(1)]) {
        assert.equal(await verifyPassword(password, salt16, bad), false);
    }
    // The source login's Buffer decoder would accept trailing non-hex garbage;
    // this experiment deliberately rejects such corrupt stored hashes.
    assert.equal(Buffer.from(hash16 + 'junk', 'hex').length, 64);
    assert.equal(crypto.timingSafeEqual(Buffer.from(hash16, 'hex'), Buffer.from(hash16 + 'junk', 'hex')), true);
});

test('all token types use 32 secure random bytes encoded as lowercase hex', () => {
    const funcs = [generateHexToken, generateSessionToken, generateHandoffCode,
        generateSsoAuthorizationCode, generateCommunitySessionToken, generateLoginChallengeToken,
        generateRegistrationToken];
    const original = crypto.randomBytes;
    const sizes = [];
    const spy = mock.method(crypto, 'randomBytes', function (n) { sizes.push(n); return original.call(this, n); });
    try {
        const tokens = [];
        for (const fn of funcs) {
            for (let i = 0; i < 12; i++) {
                const token = fn();
                assertHex(token, 64);
                assert.equal(Buffer.from(token, 'hex').length, 32);
                tokens.push(token);
            }
            assert.throws(() => fn(1), TypeError);
        }
        assert.equal(new Set(tokens).size, tokens.length);
        assert.equal(sizes.length, funcs.length * 12);
        assert.ok(sizes.every(n => n === 32));
    } finally { spy.mock.restore(); }
});

test('new password salt generation requests the two exact source lengths', async () => {
    const original = crypto.randomBytes;
    const sizes = [];
    const spy = mock.method(crypto, 'randomBytes', function (n) { sizes.push(n); return original.call(this, n); });
    try {
        const a = await createPasswordHash(password);
        const b = await createPasswordHash(password);
        const c = await createPasswordChangeHash(password);
        const d = await createPasswordChangeHash(password);
        assert.deepEqual(sizes, [16, 16, 32, 32]);
        assert.notEqual(a.salt, b.salt);
        assert.notEqual(c.salt, d.salt);
        for (const [r, n] of [[a, 32], [b, 32], [c, 64], [d, 64]]) {
            assertHex(r.salt, n);
            assertHex(r.hash, 128);
        }
    } finally { spy.mock.restore(); }
});

test('SSO state/verifier are independent random 32-byte unpadded base64url', () => {
    const original = crypto.randomBytes;
    const sizes = [];
    const spy = mock.method(crypto, 'randomBytes', function (n) { sizes.push(n); return original.call(this, n); });
    try {
        const values = [];
        for (const fn of [generateSsoStateOrVerifier, generateSsoState, generateSsoVerifier]) {
            for (let i = 0; i < 20; i++) { const v = fn(); assertBase64url32(v); values.push(v); }
            assert.throws(() => fn(1), TypeError);
        }
        assert.equal(new Set(values).size, values.length);
        assert.equal(sizes.length, 60);
        assert.ok(sizes.every(n => n === 32));
    } finally { spy.mock.restore(); }
});

test('SHA-256 hashes token text without hex decoding, trimming or case conversion', () => {
    assert.equal(hashSessionToken('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    assert.equal(hashSessionToken('a'.repeat(64)), 'ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb');
    assert.equal(hashSessionToken('A'.repeat(64)), 'd53eda7a637c99cc7fb566d96e9fa109bf15c478410a3f5eb4d4c4e26cd081f6');
    assert.notEqual(hashSessionToken('a'.repeat(64)), hashSessionToken('A'.repeat(64)));
    assert.notEqual(hashSessionToken('  abc  '), hashSessionToken('abc'));
    assert.notEqual(hashSessionToken('a'.repeat(64)), crypto.createHash('sha256').update(Buffer.from('a'.repeat(64), 'hex')).digest('hex'));
    for (const token of ['abc', 'a'.repeat(64), 'A'.repeat(64), 'Z-_'.repeat(14) + 'x', 'é', 'a'.repeat(1024)]) {
        assert.equal(hashSessionToken(token), sourceHashSessionToken(token));
    }
    for (const bad of [null, undefined, 3, {}, [], Buffer.from('x'), '', 'x'.repeat(1025)]) {
        assert.throws(() => hashSessionToken(bad), TypeError);
    }
    assert.throws(() => hashSessionToken('abc', 'hex'), TypeError);
});

test('registration HMAC SHA-256 matches fixed vector and source Node operation', () => {
    assert.equal(hmacRegistrationValue('registration-ticket:AbC', publicKey),
        '01746705d092b6d27a69014bf8147dac176dd3bfbca60ca6d9ee2a114f106e40');
    for (const value of ['', 'abc', '密碼🔒', 'registration-ticket:AbC', 'registration-ticket:abc']) {
        assert.equal(hmacRegistrationValue(value, publicKey), crypto.createHmac('sha256', publicKey).update(value, 'utf8').digest('hex'));
        assert.equal(hmacRegistrationValue(value, publicKey), sourceHmacRegistrationValue(value));
    }
    assert.notEqual(hmacRegistrationValue('ABC', publicKey), hmacRegistrationValue('abc', publicKey));
    const unicodeKey = '🔑'.repeat(8); // exactly 32 UTF-8 bytes (not 32 JS code units)
    assert.equal(Buffer.byteLength(unicodeKey, 'utf8'), 32);
    assert.equal(hmacRegistrationValue('x', unicodeKey), crypto.createHmac('sha256', unicodeKey).update('x', 'utf8').digest('hex'));
    for (const bad of [null, undefined, 1, {}, [], Buffer.from(publicKey), '', 'a'.repeat(31), '🔑'.repeat(7)]) {
        assert.throws(() => hmacRegistrationValue('x', bad), TypeError);
    }
    for (const bad of [null, undefined, 1, {}, [], Buffer.from('x')]) {
        assert.throws(() => hmacRegistrationValue(bad, publicKey), TypeError);
    }
    assert.throws(() => hmacRegistrationValue('x', publicKey, 'sha1'), TypeError);
});

test('PKCE S256 fixed RFC vector and original community SSO behavior', () => {
    const v = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    assert.equal(s256Challenge(v), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    for (const verifier of [v, 'a'.repeat(43), 'A'.repeat(43), '-_'.repeat(21) + 'x', generateSsoVerifier()]) {
        assert.equal(s256Challenge(verifier), originalSso.s256Challenge(verifier));
        assert.equal(s256Challenge(verifier).length, 43);
    }
    assert.notEqual(s256Challenge('a'.repeat(43)), s256Challenge('A'.repeat(43)));
    for (const bad of [null, undefined, 1, {}, [], Buffer.from(v), '', 'x'.repeat(42), 'x'.repeat(44),
        'x'.repeat(42) + '=', 'x'.repeat(42) + '\n', 'x'.repeat(43) + '\n']) {
        assert.throws(() => s256Challenge(bad), TypeError);
    }
    assert.throws(() => s256Challenge(v, 'plain'), TypeError);
});

test('hex digest compare matches source including uppercase, but rejects malformed trailing text', () => {
    const h = 'aBcDeF0123456789'.repeat(4);
    const g = '0' + h.slice(1);
    for (const [a, b] of [[h, h.toLowerCase()], [h, h.toUpperCase()], [h, g], ['', ''], [h, 'x'], [null, h], [h, 4]]) {
        assert.equal(safeHexEqual(a, b), sourceSafeHexEqual(a, b));
    }
    // Even though Buffer.from(hex) is permissive, the source regex rejects
    // trailing text before comparing. The port does the same.
    assert.equal(sourceSafeHexEqual(h + '\n', h), false);
    assert.equal(safeHexEqual(h + '\n', h), false);
    assert.equal(safeHexEqual('z'.repeat(64), 'z'.repeat(64)), false);
});

test('safe string comparison matches source UTF-8 byte semantics and empty rejection', () => {
    for (const [a, b] of [['x', 'x'], ['x', 'X'], ['', ''], ['x', 'xy'], ['é', 'ab'],
        ['😀', 'abcd'], ['é', 'e\u0301'], ['\ud800', '\ufffd'], [null, 'x'], [[], []], [42, 42]]) {
        assert.equal(safeStringEqual(a, b), originalSso.safeStringEqual(a, b));
    }
});

test('equal-length valid password, hex and string comparisons call timingSafeEqual', async () => {
    const original = crypto.timingSafeEqual;
    const seen = [];
    const spy = mock.method(crypto, 'timingSafeEqual', function (a, b) {
        seen.push([a.length, b.length]);
        return original.call(this, a, b);
    });
    try {
        assert.equal(await verifyPassword(password, salt16, hash16), true);
        assert.equal(await verifyPassword('wrong', salt16, hash16), false);
        assert.equal(safeHexEqual('aa'.repeat(32), 'AA'.repeat(32)), true);
        assert.equal(safeHexEqual('aa'.repeat(32), 'bb'.repeat(32)), false);
        assert.equal(safeStringEqual('é', 'é'), true);
        assert.equal(safeStringEqual('é', 'ab'), false);
        assert.deepEqual(seen, [[64, 64], [64, 64], [32, 32], [32, 32], [2, 2], [2, 2]]);
        assert.equal(spy.mock.callCount(), 6);
        assert.equal(await verifyPassword(password, salt16, 'bad'), false);
        assert.equal(safeHexEqual('bad', 'bad'), false);
        assert.equal(safeStringEqual('', ''), false);
        assert.equal(safeStringEqual('x', 'longer'), false);
        assert.equal(spy.mock.callCount(), 6);
    } finally { spy.mock.restore(); }
});

test('credentials are not logged or echoed, including underlying crypto failures', async () => {
    const secretPassword = 'public-fixture-PASSWORD-DO-NOT-LOG!';
    const secretHmacKey = 'public-fixture-HMAC-KEY-DO-NOT-LOG!';
    const entries = [];
    const spies = ['log', 'info', 'warn', 'error', 'debug'].map(name =>
        mock.method(console, name, (...args) => entries.push(args)));
    try {
        const r = await createPasswordHash(secretPassword);
        const signature = hmacRegistrationValue('public-value', secretHmacKey);
        const serialized = JSON.stringify({ r, signature });
        assert.ok(!serialized.includes(secretPassword));
        assert.ok(!serialized.includes(secretHmacKey));
        const scryptSpy = mock.method(crypto, 'scrypt', () => { throw new Error(secretPassword); });
        try {
            await assert.rejects(derivePasswordHash(secretPassword, salt16), e =>
                e.message === 'Password derivation failed.' && !String(e.stack).includes(secretPassword) && e.cause === undefined);
        } finally { scryptSpy.mock.restore(); }
        const callbackSpy = mock.method(crypto, 'scrypt', (_p, _s, _n, _o, cb) => cb(new Error(secretPassword)));
        try {
            await assert.rejects(verifyPassword(secretPassword, salt16, hash16), e =>
                e.message === 'Password derivation failed.' && !String(e.stack).includes(secretPassword));
        } finally { callbackSpy.mock.restore(); }
        const hmacSpy = mock.method(crypto, 'createHmac', () => { throw new Error(secretHmacKey); });
        try {
            assert.throws(() => hmacRegistrationValue('x', secretHmacKey), e =>
                e.message === 'HMAC calculation failed.' && !String(e.stack).includes(secretHmacKey) && e.cause === undefined);
        } finally { hmacSpy.mock.restore(); }
        const randomSpy = mock.method(crypto, 'randomBytes', () => { throw new Error(secretPassword); });
        try {
            assert.throws(() => generateHexToken(), e => e.message === 'Secure random generation failed.' && !String(e.stack).includes(secretPassword));
            assert.throws(() => generateSsoState(), e => e.message === 'Secure random generation failed.' && !String(e.stack).includes(secretPassword));
            await assert.rejects(createPasswordHash(secretPassword), e => e.message === 'Secure random generation failed.' && !String(e.stack).includes(secretPassword));
        } finally { randomSpy.mock.restore(); }
        assert.deepEqual(entries, []);
    } finally { for (const spy of spies) spy.mock.restore(); }
});
