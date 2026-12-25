// Migration item 6: account avatar upload (POST /api/account/avatar), signed
// reads (GET /api/community/avatars/:uid/:file), avatarUrl in profile/feed and
// cleanup of replaced objects. Expected statuses/messages follow Render
// (server.js 5140-5249, avatar-image.js, AVATAR_UPLOAD.md).
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { createMemoryAvatarStorage, type MemoryAvatarStorage } from "../src/lib/avatar-storage.ts";
import { parseAvatarMultipart } from "../src/lib/avatar-multipart.ts";
import { createAccount, call, withServer, COMMUNITY_ORIGIN, type Account, type Ctx } from "./community-helpers.ts";
import { avatarFixture, type AvatarFixture } from "./avatar-fixtures.ts";
import { fakeMultipartRequest, multipartBody, nodeAvatarCodecs } from "./avatar-helpers.ts";

interface UploadRes { status: number; json: Record<string, unknown> | null; headers: Headers; bytes: Uint8Array }

async function upload(ctx: Pick<Ctx, "base">, account: Account | null, fixture: AvatarFixture | Uint8Array, options: { mime?: string; field?: string; filename?: string; parts?: number } = {}): Promise<UploadRes> {
    const data = fixture instanceof Uint8Array ? fixture : avatarFixture(fixture);
    const mime = options.mime ?? "image/jpeg";
    const parts = [];
    for (let i = 0; i < (options.parts ?? 1); i++) parts.push({ name: options.field ?? "avatar", filename: options.filename ?? "me.jpg", contentType: mime, data });
    const { body, contentType } = multipartBody(parts);
    const headers: Record<string, string> = { "Content-Type": contentType, Origin: "https://specialgo.net" };
    if (account) headers.Cookie = account.cookie;
    const res = await fetch(`${ctx.base}/api/account/avatar`, { method: "POST", headers, body: body as unknown as BodyInit });
    const bytes = new Uint8Array(await res.arrayBuffer());
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>; } catch { /* not JSON */ }
    return { status: res.status, json, headers: res.headers, bytes };
}

/** Signed URLs use the configured test origin; send them to the local server. */
async function fetchSigned(ctx: Pick<Ctx, "base">, url: string): Promise<{ status: number; headers: Headers; bytes: Uint8Array }> {
    const parsed = new URL(url);
    const res = await fetch(`${ctx.base}${parsed.pathname}${parsed.search}`);
    return { status: res.status, headers: res.headers, bytes: new Uint8Array(await res.arrayBuffer()) };
}

function avatarOptions(storage: MemoryAvatarStorage = createMemoryAvatarStorage()) {
    return { storage, options: { avatars: storage, avatarCodecs: nodeAvatarCodecs(), avatarBaseUrl: "https://avatars.test" } };
}

async function storedKey(ctx: Ctx, account: Account): Promise<string | null> {
    return (ctx.d1._raw.prepare("SELECT avatar_key FROM account_profiles WHERE account_id = ?").get(account.accountId) as { avatar_key: string | null }).avatar_key;
}

async function dimensions(bytes: Uint8Array): Promise<{ width: number; height: number }> {
    const image = await nodeAvatarCodecs().decode("webp", bytes);
    return { width: image.width, height: image.height };
}

test("multipart parser keeps Render's multer limits and error mapping", async () => {
    const jpeg = avatarFixture("jpeg320");
    const parse = async (parts: Parameters<typeof multipartBody>[0]) => {
        const { body, contentType } = multipartBody(parts);
        return parseAvatarMultipart(fakeMultipartRequest(contentType, body));
    };
    const ok = await parse([{ name: "avatar", filename: "a.jpg", contentType: "image/jpeg", data: jpeg }]);
    assert.equal(ok.ok, true);
    assert.ok(ok.ok && ok.file && Buffer.compare(Buffer.from(ok.file.buffer), Buffer.from(jpeg)) === 0);

    assert.deepEqual(await parseAvatarMultipart(fakeMultipartRequest("application/json", new Uint8Array([123]))), { ok: false, status: 415, message: "Upload the avatar as multipart form data." });
    assert.deepEqual(await parseAvatarMultipart(fakeMultipartRequest("multipart/form-data", new Uint8Array(0))), { ok: false, status: 400, message: "The avatar upload request is invalid." });
    assert.deepEqual(await parse([]), { ok: true, file: null });
    assert.equal((await parse([{ name: "note", data: "hello" }])).ok, false); // fields: 0
    assert.equal((await parse([{ name: "a".repeat(65), filename: "a.jpg", contentType: "image/jpeg", data: jpeg }])).ok, false); // fieldNameSize: 64
    assert.equal((await parse([{ name: "photo", filename: "a.jpg", contentType: "image/jpeg", data: jpeg }])).ok, false); // single("avatar")
    assert.equal((await parse([
        { name: "avatar", filename: "a.jpg", contentType: "image/jpeg", data: jpeg },
        { name: "avatar", filename: "b.jpg", contentType: "image/jpeg", data: jpeg }
    ])).ok, false); // files: 1 / parts: 1
    assert.deepEqual(await parse([{ name: "avatar", filename: "a.gif", contentType: "image/gif", data: avatarFixture("gif") }]),
        { ok: false, status: 415, message: "Use a JPEG, PNG, or WebP image." });
    assert.equal((await parse([{ name: "avatar", filename: "a.jpg", data: jpeg }])).ok, false); // no Content-Type
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    assert.deepEqual(await parse([{ name: "avatar", filename: "a.jpg", contentType: "image/jpeg", data: big }]),
        { ok: false, status: 413, message: "The avatar must be 5 MB or smaller." });
});

test("avatar upload: auth, multipart errors and Render's check order", async () => {
    const { storage, options } = avatarOptions();
    await withServer(async ctx => {
        const account = await createAccount(ctx, "avatar-errors@example.test");
        assert.equal((await upload(ctx, null, "jpeg320")).status, 401);
        const plain = await fetch(`${ctx.base}/api/account/avatar`, { method: "POST", headers: { Cookie: account.cookie, "Content-Type": "application/json", Origin: "https://specialgo.net" }, body: "{}" });
        assert.equal(plain.status, 415);
        assert.equal(((await plain.json()) as Record<string, unknown>).message, "Upload the avatar as multipart form data.");

        const empty = multipartBody([]);
        const noFile = await fetch(`${ctx.base}/api/account/avatar`, { method: "POST", headers: { Cookie: account.cookie, "Content-Type": empty.contentType, Origin: "https://specialgo.net" }, body: empty.body as unknown as BodyInit });
        assert.equal(noFile.status, 400);
        assert.equal(((await noFile.json()) as Record<string, unknown>).message, "Choose one avatar image to upload.");

        const two = await upload(ctx, account, "jpeg320", { parts: 2 });
        assert.equal(two.status, 400);
        assert.equal(two.json!.message, "The avatar upload request is invalid.");
        const gif = await upload(ctx, account, "gif", { mime: "image/gif" });
        assert.equal(gif.status, 415);
        assert.equal(gif.json!.message, "Use a JPEG, PNG, or WebP image.");
        const tooBig = await upload(ctx, account, new Uint8Array(5 * 1024 * 1024 + 1), { mime: "image/jpeg" });
        assert.equal(tooBig.status, 413);
        assert.equal(tooBig.json!.message, "The avatar must be 5 MB or smaller.");
        assert.equal(storage.objects.size, 0);
        assert.equal(await storedKey(ctx, account), null);
    }, options);
});

test("avatar upload: image validation mirrors avatar-image.js", async () => {
    const { storage, options } = avatarOptions();
    await withServer(async ctx => {
        const account = await createAccount(ctx, "avatar-image@example.test");
        // [fixture, declared MIME, expected message]; "" = success.
        const cases: [AvatarFixture, string, string, number?][] = [
            ["gif", "image/png", "Use a JPEG, PNG, or WebP image.", 415],
            ["jpeg320", "image/png", "The image content type does not match the uploaded file."],
            ["jpeg320", "image/jpg", ""],
            ["jpeg320", "image/png", "The image content type does not match the uploaded file."],
            ["animated_webp", "image/webp", "Animated images are not supported for avatars."],
            ["apng", "image/png", "Animated images are not supported for avatars."],
            ["png_huge", "image/png", "The uploaded image dimensions exceed the limit."],
            ["truncated_jpeg", "image/jpeg", "The uploaded file is not a valid image."]
        ];
        for (const [fixture, mime, message, status = 400] of cases) {
            const res = await upload(ctx, account, fixture, { mime });
            if (message === "") {
                assert.equal(res.status, 200, `${fixture}: ${JSON.stringify(res.json)}`);
                continue;
            }
            assert.equal(res.status, status, `${fixture} as ${mime}: ${JSON.stringify(res.json)}`);
            assert.equal(res.json!.message, message, `${fixture} as ${mime}`);
        }
        const garbage = await upload(ctx, account, new TextEncoder().encode("hello world"), { mime: "image/png" });
        assert.equal(garbage.status, 400);
        assert.equal(garbage.json!.message, "The uploaded file is not a valid image.");
        // Only the image/jpg success produced an object.
        assert.equal(storage.objects.size, 1);
    }, options);
});

test("avatar upload: normalization (inside 512, no enlargement, EXIF rotation) and signed read", async () => {
    const { storage, options } = avatarOptions();
    await withServer(async ctx => {
        const account = await createAccount(ctx, "avatar-ok@example.test");
        const expectations: [AvatarFixture, string, { width: number; height: number }][] = [
            ["jpeg320", "image/jpeg", { width: 320, height: 240 }],
            ["png300x150", "image/png", { width: 300, height: 150 }],
            ["webp1000x500", "image/webp", { width: 512, height: 256 }],
            ["jpeg_orient6", "image/jpeg", { width: 32, height: 64 }]
        ];
        for (const [fixture, mime, size] of expectations) {
            const res = await upload(ctx, account, fixture, { mime, filename: `${fixture}.bin` });
            assert.equal(res.status, 200, `${fixture}: ${JSON.stringify(res.json)}`);
            assert.equal(res.json!.success, true);
            const url = res.json!.avatarUrl as string;
            assert.match(url, new RegExp(`^https://avatars\\.test/api/community/avatars/${account.uid}/[0-9a-f-]{36}\\.webp\\?exp=\\d+&sig=[A-Za-z0-9_-]+$`));
            const key = (await storedKey(ctx, account))!;
            assert.match(key, new RegExp(`^specialgo-avatar/${account.uid}/[0-9a-f-]{36}\\.webp$`));
            assert.ok(url.includes(key.split("/").at(-1)!));
            const object = storage.objects.get(key)!;
            assert.equal(object.contentType, "image/webp");
            assert.equal(object.cacheControl, "private, max-age=300");
            assert.deepEqual(object.metadata, { purpose: "account-avatar" });
            assert.equal(new TextDecoder().decode(object.body.subarray(8, 12)), "WEBP");
            assert.deepEqual(await dimensions(object.body), size, fixture);
            const fetched = await fetchSigned(ctx, url);
            assert.equal(fetched.status, 200);
            assert.equal(fetched.headers.get("content-type"), "image/webp");
            assert.equal(fetched.headers.get("cache-control"), "private, max-age=300");
            assert.equal(fetched.headers.get("x-content-type-options"), "nosniff");
            assert.deepEqual(fetched.bytes, object.body);
            // Replaced objects are removed once unreferenced.
            assert.equal(storage.objects.size, 1);
        }

        // Signed URL failures: tampered signature, wrong uid, expiry, missing object.
        const profile = await call(ctx, "GET", "/api/account/profile", { cookie: account.cookie });
        assert.equal(profile.status, 200);
        const avatarUrl = profile.json!.avatarUrl as string;
        assert.equal((await fetchSigned(ctx, avatarUrl)).status, 200);
        const tampered = avatarUrl.replace(/sig=(.)/, (_, c: string) => `sig=${c === "A" ? "B" : "A"}`);
        assert.equal((await fetchSigned(ctx, tampered)).status, 403);
        const wrongUid = avatarUrl.replace(`/avatars/${account.uid}/`, `/avatars/${account.uid + 1}/`);
        assert.equal((await fetchSigned(ctx, wrongUid)).status, 403);
        assert.equal((await fetchSigned(ctx, avatarUrl.replace(/exp=\d+/, "exp=abc"))).status, 403);
        const unsigned = new URL(avatarUrl);
        unsigned.searchParams.delete("sig");
        assert.equal((await fetchSigned(ctx, unsigned.toString())).status, 403);
        assert.equal((await fetch(`${ctx.base}/api/community/avatars/${account.uid}/not-a-uuid.webp?exp=1&sig=x`)).status, 403);
        ctx.clock.t += 901_000;
        const expired = await fetchSigned(ctx, avatarUrl);
        assert.equal(expired.status, 403);
        assert.equal(expired.headers.get("cache-control"), "no-store");
        ctx.clock.t -= 901_000;
        const key = (await storedKey(ctx, account))!;
        storage.objects.delete(key);
        assert.equal((await fetchSigned(ctx, avatarUrl)).status, 404);
    }, options);
});

test("avatar upload: 503s for missing storage and put failure; uncertain update keeps the object", async () => {
    await withServer(async ctx => {
        const account = await createAccount(ctx, "avatar-unconfigured@example.test");
        const res = await upload(ctx, account, "jpeg320");
        assert.equal(res.status, 503);
        assert.equal(res.json!.message, "Avatar storage is not configured yet.");
    });

    const { storage, options } = avatarOptions();
    await withServer(async ctx => {
        const account = await createAccount(ctx, "avatar-failures@example.test");
        storage.failPut();
        const put = await upload(ctx, account, "jpeg320");
        assert.equal(put.status, 503);
        assert.equal(put.json!.message, "Unable to store the avatar right now.");
        storage.failPut(null);
        const fixed = await upload(ctx, account, "jpeg320");
        assert.equal(fixed.status, 200, JSON.stringify(fixed.json));

        // Storage delete failure on replacement does not fail the upload.
        storage.failDelete();
        const second = await upload(ctx, account, "png300x150", { mime: "image/png" });
        assert.equal(second.status, 200, JSON.stringify(second.json));
        assert.equal(storage.objects.size, 2);
    }, options);

    // An UPDATE that throws may or may not have committed: keep the new object.
    const uncertain = avatarOptions();
    await withServer(async ctx => {
        const account = await createAccount(ctx, "avatar-uncertain@example.test");
        ctx.d1.hooks.beforeExecute = sql => {
            if (/update "account_profiles" set "avatar_key"/i.test(sql)) throw new Error("D1 unavailable");
        };
        const res = await upload(ctx, account, "jpeg320");
        ctx.d1.hooks.beforeExecute = null;
        assert.equal(res.status, 503);
        assert.equal(res.json!.message, "Unable to save the avatar right now.");
        assert.equal(uncertain.storage.objects.size, 1);
    }, uncertain.options);
});

test("avatar upload: concurrent change fails the CAS with 409 and deletes the new object", async () => {
    const { storage, options } = avatarOptions();
    await withServer(async ctx => {
        const account = await createAccount(ctx, "avatar-cas@example.test");
        assert.equal((await upload(ctx, account, "jpeg320")).status, 200);
        const firstKey = (await storedKey(ctx, account))!;
        let fired = false;
        ctx.d1.hooks.beforeExecute = sql => {
            if (!fired && /update "account_profiles" set "avatar_key"/i.test(sql)) {
                fired = true;
                ctx.d1._raw.prepare("UPDATE account_profiles SET avatar_key = ? WHERE account_id = ?")
                    .run(`avatars/${account.uid}/${randomBytes(16).toString("hex")}.webp`, account.accountId);
            }
        };
        const res = await upload(ctx, account, "png300x150", { mime: "image/png" });
        ctx.d1.hooks.beforeExecute = null;
        assert.equal(fired, true);
        assert.equal(res.status, 409);
        assert.equal(res.json!.message, "Your avatar changed in another request. Please try again.");
        assert.equal(storage.objects.size, 1);
        assert.equal(storage.objects.has(firstKey), true);
    }, options);
});

test("avatar cleanup: old object kept while Community references it, removed after sync", async () => {
    const { storage, options } = avatarOptions();
    await withServer(async ctx => {
        const account = await createAccount(ctx, "avatar-sync@example.test");
        assert.equal((await upload(ctx, account, "jpeg320")).status, 200);
        const firstKey = (await storedKey(ctx, account))!;

        // Community SSO login + registration copies the avatar key.
        const { registerCommunity } = await import("./community-helpers.ts");
        const community = await registerCommunity(ctx, account);
        assert.equal((ctx.d1._raw.prepare("SELECT avatar_key FROM community_profiles WHERE account_id = ?").get(account.accountId) as { avatar_key: string }).avatar_key, firstKey);
        const feed = await call(ctx, "GET", "/api/community/posts", { cookie: community, origin: COMMUNITY_ORIGIN });
        assert.equal(feed.status, 200, JSON.stringify(feed.json));
        const viewerUrl = (feed.json!.viewer as Record<string, unknown>).avatarUrl as string;
        assert.match(viewerUrl, /^https:\/\/avatars\.test\/api\/community\/avatars\/\d+\//);
        assert.equal((await fetchSigned(ctx, viewerUrl)).status, 200);

        const second = await upload(ctx, account, "png300x150", { mime: "image/png" });
        assert.equal(second.status, 200, JSON.stringify(second.json));
        const secondKey = (await storedKey(ctx, account))!;
        assert.notEqual(secondKey, firstKey);
        assert.equal(storage.objects.has(firstKey), true, "Community still references the first avatar");

        const sync = await call(ctx, "POST", "/api/account/community-profile/sync", { cookie: account.cookie, body: { selectedProfileFields: ["avatar"] } });
        assert.equal(sync.status, 200, JSON.stringify(sync.json));
        assert.equal((ctx.d1._raw.prepare("SELECT avatar_key FROM community_profiles WHERE account_id = ?").get(account.accountId) as { avatar_key: string }).avatar_key, secondKey);
        assert.equal(storage.objects.has(firstKey), false, "replaced Community avatar removed after sync");
        assert.equal(storage.objects.has(secondKey), true);

        // Unlinked accounts have no community copy: the previous object goes away.
        const other = await createAccount(ctx, "avatar-plain@example.test");
        assert.equal((await upload(ctx, other, "jpeg320")).status, 200);
        const otherFirst = (await storedKey(ctx, other))!;
        assert.equal((await upload(ctx, other, "webp1000x500", { mime: "image/webp" })).status, 200);
        assert.equal(storage.objects.has(otherFirst), false);
    }, options);
});

test("avatar upload: 404 when the account profile row is missing", async () => {
    const { options } = avatarOptions();
    await withServer(async ctx => {
        const account = await createAccount(ctx, "avatar-noprofile@example.test");
        ctx.d1._raw.prepare("DELETE FROM account_profiles WHERE account_id = ?").run(account.accountId);
        const res = await upload(ctx, account, "jpeg320");
        assert.equal(res.status, 404);
        assert.equal(res.json!.message, "Account profile not found.");
    }, options);
});
