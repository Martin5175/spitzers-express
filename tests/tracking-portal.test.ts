import { test } from "node:test";
import assert from "node:assert/strict";
import { TRACKING_RE, cleanTrackingNumber, newTrackingNumber, trackingSteps } from "../lib/shipments-core.ts";
import { keyPrefix, looksLikeApiKey, newApiKey, newLoginCode, newWebhookSecret, readSession, sha256, signSession, webhookUrlProblem } from "../lib/apiKeys.ts";

test("tracking number: SX + 12, no look-alike letters, at most 30 characters, all different", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 2000; i++) {
    const t = newTrackingNumber();
    assert.match(t, TRACKING_RE);
    assert.equal(t.length, 14);
    assert.doesNotMatch(t.slice(2), /[01OIL]/);
    seen.add(t);
  }
  assert.equal(seen.size, 2000);
});

test("tracking number: typed with spaces, dashes or small letters is understood", () => {
  assert.equal(cleanTrackingNumber("sx7kq-4m9t z2hab"), "SX7KQ4M9TZ2HAB");
  assert.equal(cleanTrackingNumber(" SX7KQ4M9TZ2HAB "), "SX7KQ4M9TZ2HAB");
  assert.equal(cleanTrackingNumber("GM-1001"), null);
  assert.equal(cleanTrackingNumber("SX7KQ4M9TZ2HA0"), null); // 0 is never used
  assert.equal(cleanTrackingNumber(""), null);
  assert.equal(cleanTrackingNumber(null), null);
});

test("tracking page steps follow the status", () => {
  const base = { created_at: "2026-12-07T15:00:00Z", picked_up_at: "2026-12-08T13:00:00Z", arriving_soon_at: "2026-12-08T15:00:00Z", delivered_at: "2026-12-08T16:10:00Z" };
  const done = (st: any) => trackingSteps({ ...base, status: st }).filter((x) => x.done).map((x) => x.key);
  assert.deepEqual(done("scheduled"), ["scheduled"]);
  assert.deepEqual(done("picked_up"), ["scheduled", "picked_up"]);
  assert.deepEqual(done("arriving_soon"), ["scheduled", "picked_up", "arriving_soon"]);
  assert.deepEqual(done("delivered"), ["scheduled", "picked_up", "arriving_soon", "delivered"]);
  assert.deepEqual(done("cancelled"), []);
  // a time from an undone step isn't shown
  const s = trackingSteps({ ...base, status: "picked_up" });
  assert.equal(s[3].at, null);
  assert.equal(s[1].at, base.picked_up_at);
});

test("API keys: format, prefix, hash", () => {
  const k = newApiKey();
  assert.ok(looksLikeApiKey(k));
  assert.equal(keyPrefix(k), k.slice(0, 13));
  assert.ok(k.startsWith("sxk_live_"));
  assert.notEqual(newApiKey(), k);
  assert.equal(sha256(k).length, 64);
  assert.ok(!looksLikeApiKey("my-old-vercel-key"));
  assert.match(newWebhookSecret(), /^whsec_[0-9A-Za-z]{40}$/);
  assert.match(newLoginCode(), /^\d{6}$/);
});

test("portal session: signed, expires, can't be changed", () => {
  const secret = "test-secret";
  const id = "6f1c2a3b-0000-4000-8000-000000000001";
  const now = Date.UTC(2026, 11, 7);
  const t = signSession(id, "dev@example.com", secret, now);
  assert.deepEqual(readSession(t, secret, now + 1000), { clientId: id, email: "dev@example.com" });
  assert.equal(readSession(t, "other-secret", now), null);
  assert.equal(readSession(t, secret, now + 31 * 86400_000), null); // after 30 days
  const parts = t.split(".");
  const otherId = "6f1c2a3b-0000-4000-8000-000000000002";
  assert.equal(readSession([otherId, ...parts.slice(1)].join("."), secret, now), null);
  assert.equal(readSession(undefined, secret, now), null);
  assert.equal(readSession("a.b.c", secret, now), null);
});

test("webhook address: https and a public name only", () => {
  assert.equal(webhookUrlProblem("https://api.gemsli.com/hooks/spitzers"), null);
  assert.ok(webhookUrlProblem("http://api.gemsli.com/hooks"));
  assert.ok(webhookUrlProblem("https://localhost/x"));
  assert.ok(webhookUrlProblem("https://10.0.0.5/x"));
  assert.ok(webhookUrlProblem("https://[::1]/x"));
  assert.ok(webhookUrlProblem("not a url"));
});
