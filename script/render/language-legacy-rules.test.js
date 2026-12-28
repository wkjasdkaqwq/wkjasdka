const test = require('node:test');
const assert = require('node:assert/strict');
const snapshot = require('../cloudflare/language-legacy-redirect-rules.json');

test('legacy redirect rules cover non-main subdomains without host-specific routes', () => {
  assert.equal(snapshot.phase, 'http_request_dynamic_redirect');
  assert.deepEqual(snapshot.rules.map(rule => rule.ref), [
    'language_legacy_with_query',
    'language_legacy_no_query',
    'language_legacy_fallback'
  ]);
  for (const rule of snapshot.rules) {
    assert.equal(rule.enabled, true);
    assert.equal(rule.action, 'redirect');
    assert.match(rule.expression, /ends_with\(lower\(http\.host\), "\.wkjasdka\.net"\)/);
    assert.match(rule.expression, /lower\(http\.host\) ne "liuyanlin\.wkjasdka\.net"/);
    assert.match(rule.expression, /http\.request\.uri\.path eq "\/language\/sync\/start"/);
    assert.match(rule.expression, /http\.request\.method in \{"GET" "HEAD"\}/);
    assert.doesNotMatch(rule.expression, /(?:sponsor|about)\.wkjasdka\.net/);
    const redirect = rule.action_parameters.from_value;
    assert.equal(redirect.status_code, 302);
    assert.equal(redirect.preserve_query_string, false);
    assert.match(redirect.target_url.expression, /^concat\("https:\/\/", http\.host,/);
    assert.match(redirect.target_url.expression, /wkjasdka_language_sync=skipped#"\)$/);
  }
});

test('legacy redirect rules validate known return paths and default to the same-host root', () => {
  for (const rule of snapshot.rules.slice(0, 2)) {
    for (const path of ['/', '/index.html', '/about.html', '/community', '/community.html']) {
      assert.ok(rule.expression.includes(` eq "${path}"`), `${rule.ref}: ${path}`);
    }
    assert.match(rule.expression, /len\(url_decode\(http\.request\.uri\.args\["return"\]\[0\]\)\) le 1024/);
    assert.match(rule.expression, /not \(lower\(http\.request\.uri\.query\) contains "%0"\)/);
    assert.match(rule.expression, /not \(lower\(http\.request\.uri\.query\) contains "%1"\)/);
    assert.match(rule.expression, /not \(lower\(http\.request\.uri\.query\) contains "%7f"\)/);
  }
  assert.match(snapshot.rules[0].action_parameters.from_value.target_url.expression, /&wkjasdka_language_sync/);
  assert.match(snapshot.rules[1].action_parameters.from_value.target_url.expression, /\?wkjasdka_language_sync/);
  assert.equal(snapshot.rules[2].action_parameters.from_value.target_url.expression,
    'concat("https://", http.host, "/?wkjasdka_language_sync=skipped#")');
});
