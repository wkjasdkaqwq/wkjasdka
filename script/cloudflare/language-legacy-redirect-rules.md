# Legacy language redirect rules

`language-legacy-redirect-rules.json` is a snapshot of the three Cloudflare zone rules in the `http_request_dynamic_redirect` phase. They are a compatibility layer for cached versions of the language scripts; current scripts do not start the language SSO on non-main origins.

The rules match proxied `*.wkjasdka.net` hosts except `liuyanlin.wkjasdka.net`, and only GET/HEAD requests to `/language/sync/start`. They return to the same host with a `wkjasdka_language_sync=skipped` marker. Known legacy page paths and their safe queries are retained; missing, unsafe or unrecognized return targets fall back to `/`. The empty fragment prevents a request fragment from being inherited. The main origin retains its existing SSO endpoint and callback.

The JSON is a **partial ruleset**, not a complete replacement for the zone's ruleset. When updating Cloudflare, merge these three rules with existing rules instead of replacing other rules, retain their relative order, and check for higher-priority redirects that could take precedence. In particular, the zone's existing `www` redirect is separate and can apply first. Revalidate the actual edge behavior after any rule or ordering change.

A new host must still have a correctly configured proxied DNS record, HTTPS certificate and origin/Worker routing. These rules neither create DNS records nor make a missing site work. Universal SSL coverage may not include deeper nested names. Account-language reads on other subdomains remain subject to cookie and CORS policy; the redirect compatibility layer does not grant cross-origin access.
