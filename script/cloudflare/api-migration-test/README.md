# Cloudflare API migration test environment

This isolated Worker and its D1 database are for testing the Render-to-Cloudflare migration. They are **not** the application API and must not receive production traffic. No user accounts, posts, sessions, or other legacy data are copied to this database. The existing Render service and its database have not been deleted.

`GET /healthz` executes `SELECT 1` against the D1 binding and returns a minimal readiness result. All other routes return 404. This smoke-test Worker does not expose business functionality.

## Schema status

The candidate `migrations/0001_initial.sql` and `migrations/0002_security_rate_limit.sql` were applied to the **isolated migration-test D1 database only** and recorded in `d1_migrations`. The first establishes 46 candidate business tables and the second adds a test-only security rate-limit table. They have also been exercised with local SQLite tests. The rate-limit UPSERT was checked with 20 concurrent calls against the remote D1 test database, and the test record was removed afterward.

**This schema is not production-ready.** Its current ASCII-only checks on indexed usernames, handles, and emails are a temporary safety restriction: the existing application permits Unicode usernames, so production cutover would cause a functionality regression. A reviewed, versioned Unicode identity-normalization and uniqueness design is needed first. Time/boolean/JSON conversions, foreign keys, query semantics, authentication and transaction behavior also require review and end-to-end tests. Do not apply this baseline to a production database or route production traffic to the test Worker.

Migrations should normally be applied with Wrangler. The first two were applied via an isolated, hash-allowlisted loader and then registered in Wrangler's migration bookkeeping table; the temporary loader has been deleted. Do not edit an already-applied migration and assume Wrangler will reapply it: use a new migration or recreate a disposable test database.

`identity-design.md` documents a Unicode identity-key proposal and a **local-only** empty-database rehearsal. `identity-rehearsal.sql` is not a D1 migration and must not be applied to a D1 database. The proposal changes some case-folding behavior, does not cover email ownership or delivery, and has not been verified in a real Worker; it is not an approved production identity contract. No `0003` identity migration has been created or applied.

## Unmounted route experiments

The `ported/` directory contains experimental Community post and interaction handlers with local SQLite/Express tests. They are **not imported or mounted** by the deployed `worker.mjs`. The unit tests use synthetic users and a test session guard; neither the complete Worker authentication implementation nor remote D1 integration is complete. The interaction adapter reuses the existing handlers but only permits a fixed allowlist of translated SQL; unknown statements fail closed. Local SQLite concurrency tests are not a substitute for a remote D1/Workers test.

The experimental post handler intentionally leaves profile lookup and author-filtered feeds unavailable by default pending a complete Unicode identity design. Do not enable its `identityComparisonVerified` flag as a workaround: the old database collation and the new identity contract must be verified, and full Unicode support added first. Both modules still require production-equivalent authorization, avatar signing, runtime integration and compatibility testing before they can be mounted. Retrying after a successfully committed write whose response failed may create duplicate posts or comments; idempotency has not been implemented.

The same directory includes experimental password/token primitives, account and Community session guards, and SSO/handoff exchange storage. They are not a complete authentication implementation and are not mounted. In particular, session authorization must be rechecked atomically by sensitive writes, and one-time-token batch behavior, error mapping, secrets, Node compatibility and CPU budgets still need real Workers/D1 and browser testing. A D1 batch does not roll back merely because a statement modifies zero rows. Read the individual module comments before use.

Experimental account session/logout, Community session, SSO authorize/callback and login handoff HTTP modules have local Express/SQLite tests. They are **not mounted in the deployed Worker** and do not implement registration or login. SSO/handoff issuance rechecks source identity and validity in the write; exchange uses the experimental single-use batch store. Its constraint failures cannot safely be distinguished from database failures: valid-format expired, mismatched or replayed tickets may produce 503 rather than the old 401, which can change frontend behavior and must be resolved before rollout. Handoff exchange does not record User-Agent; expired ticket/code cleanup, CORS/body-parser errors, rate limits, upstream log redaction and session-token identity reassignment require review. Failed exchange responses can follow a committed exchange; they must not issue the newly generated cookie or imply rollback. A Bearer guard may already have staged an existing-token migration cookie before a later issuance failure.

A temporary Worker tested **equivalent copied SSO/handoff batch SQL**, not the module itself, against this isolated D1: each group of 12 concurrent invocations produced one successful exchange; selected invalid input, expired source, zero-row update and injected SQL-failure cases did not create a session or consume an invalid ticket. A separate check confirmed that a zero-row update alone does not roll back earlier writes. This is not a multi-region or multi-request end-to-end test, and network errors can still leave commit status unknown. The temporary probe and its synthetic data were removed.

An unmounted subscription experiment preserves the existing HTTPS push-host allowlist, account-scoped deletion and expired diagnostics behavior. It does not send notifications. Its authorization and privacy properties require separate review, particularly same-endpoint rebinding across accounts and the timing between session revocation, notification creation and external delivery. Use only synthetic push subscriptions in tests.

The locally modified domain router includes a switch that defaults to the existing Render upstream and requires an explicit service binding to be enabled. **Do not enable it or deploy the incomplete API to the production route.** A temporary, synthetic service-binding probe verified selected request, CORS, redirect and multiple-cookie behavior on Cloudflare, but did not exercise the actual router, browser login, or this application's business handlers.

## Tests

From the repository root:

```sh
node --no-warnings --test script/cloudflare/api-migration-test/*.test.mjs script/cloudflare/api-migration-test/ported/*.test.mjs
node --test script/cloudflare/api-migration-audit/audit.test.cjs
node --test script/render/domain-router.test.js script/render/domain-router-worker-migration.test.js
```

These tests do not establish feature parity or production readiness. They require a Node.js release that supports `node:sqlite` and the existing Express dependencies installed under `script/render`.

The separate [`local-workerd/`](local-workerd/README.md) experiment runs selected unmodified route modules and real session guards in an Express app on local workerd with Wrangler's local D1 and fictional users. Its registration endpoint is only a 501 guard probe; it does not implement registration. No remote bindings, real accounts or production traffic are used. It exercises only the documented paths and is not a substitute for a deployed Worker, remote D1 or browser end-to-end tests.

The optional Unicode 15.1 normalization corpus requires the separately downloaded, hash-verified upstream files; without `IDENTITY_UCD_DIR` its corpus test is skipped. See `identity-design.md` for the test command and source hashes.

Production cutover, login/registration and SSO, database queries and transactions, R2, notifications, secrets, and cross-browser testing still require implementation and verification. Existing static route audit output is an inventory, not proof that an endpoint has been implemented.
