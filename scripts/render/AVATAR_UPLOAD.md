# Account avatar upload

The backend accepts an authenticated `POST /api/account/avatar` request with a single multipart form field named `avatar`. The service decodes and validates JPEG, PNG, or WebP input (maximum 5 MiB), rejects animation and excessive dimensions, re-encodes it as WebP at up to 512 × 512 pixels, writes it to a private Cloudflare R2 bucket, and updates the signed-in account's `account_profiles.avatar_key`.

Example browser request:

```js
const form = new FormData();
form.append("avatar", file);

const response = await fetch("https://<account-api-origin>/api/account/avatar", {
  method: "POST",
  credentials: "include",
  body: form
});
const result = await response.json();
```

Do not set the multipart `Content-Type` manually; the browser supplies its boundary. The API uses the existing session authentication and origin checks. The endpoint ignores any client-supplied UID, username, object key, or path. On success it returns `{ "success": true, "avatarUrl": "<short-lived signed URL>" }`. `GET /api/account/profile` also returns `avatarUrl` (or `null`). Signed read URLs expire after 15 minutes, so the client should refresh the profile URL when needed. The bucket remains private; no public bucket URL or R2 credentials are sent to the browser.

## Render environment variables

Configure these only in the Render service's server-side environment, never in HTML, browser JavaScript, or a committed `.env` file:

- `R2_ACCOUNT_ID`: Cloudflare account ID.
- `R2_BUCKET_NAME`: the dedicated avatar bucket name.
- `R2_ACCESS_KEY_ID`: an R2 S3 API token's Access Key ID.
- `R2_SECRET_ACCESS_KEY`: the same token's Secret Access Key.

Create a dedicated R2 S3 API token with object read/write permission scoped to the avatar bucket only. The S3 endpoint is constructed server-side as `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`; SDK region is `auto`. Do not use the general Cloudflare API token as an S3 secret. The bucket must be enabled/created in Cloudflare before live upload testing.

Before enabling uploads, apply [`migrations/001_account_avatar.sql`](./migrations/001_account_avatar.sql) to the PostgreSQL database. It idempotently adds the nullable `avatar_key` column and preserves existing profiles. It is intentionally a separate migration, not run at service startup; until applied, profile reads remain compatible and upload attempts return a setup-pending error. R2 objects use generated immutable keys; on replacement, the database is updated first and the previous object is removed best-effort. The database stores the object key, not a signed URL.
