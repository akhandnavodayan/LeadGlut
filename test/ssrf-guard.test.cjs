const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  assertSafeOutboundUrl,
  isPrivateOrReservedIp,
  safeOutboundFetch,
} = require("../lib/ssrf-guard");

const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];

test("SSRF guard rejects loopback, metadata IP, CGNAT, non-HTTP schemes, and private DNS resolutions", async () => {
  assert.equal(isPrivateOrReservedIp("169.254.169.254"), true);
  assert.equal(isPrivateOrReservedIp("100.64.0.1"), true);
  assert.equal(isPrivateOrReservedIp("127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("93.184.216.34"), false);

  await assert.rejects(() => assertSafeOutboundUrl("file:///etc/passwd", { allowHttp: true, lookup: publicDns }));
  await assert.rejects(() => assertSafeOutboundUrl("http://127.0.0.1:3000/admin", { allowHttp: true, lookup: publicDns }));
  await assert.rejects(() => assertSafeOutboundUrl("http://169.254.169.254/latest/meta-data/", { allowHttp: true, lookup: publicDns }));
  await assert.rejects(() => assertSafeOutboundUrl("http://metadata.google.internal/", { allowHttp: true, lookup: publicDns }));
  await assert.rejects(() =>
    assertSafeOutboundUrl("https://evil.example/hook", {
      lookup: async () => [{ address: "192.168.1.10" }],
    }),
  );
  assert.equal(
    await assertSafeOutboundUrl("https://hooks.example.com/alert", { lookup: publicDns }),
    "https://hooks.example.com/alert",
  );
});

test("safeOutboundFetch validates every HTTP redirect hop and strips sensitive headers cross-origin", async () => {
  // 1. Refuse redirect from public domain into metadata / loopback IP
  await assert.rejects(
    () =>
      safeOutboundFetch(
        "https://public.example.com/start",
        {},
        {
          lookup: publicDns,
          allowRedirects: true,
          fetchImpl: async (url) => {
            if (url === "https://public.example.com/start") {
              return new Response(null, {
                status: 302,
                headers: { Location: "http://169.254.169.254/latest/meta-data/" },
              });
            }
            throw new Error("Should never fetch private redirect target!");
          },
        },
      ),
    /https:\/\/|Private/i,
  );

  // 2. Follow validated public redirect while dropping Authorization header cross-origin
  const seenRequests = [];
  const res = await safeOutboundFetch(
    "https://a.example.com/step1",
    { headers: { Authorization: "Bearer secret-token" } },
    {
      lookup: publicDns,
      allowRedirects: true,
      fetchImpl: async (url, init) => {
        seenRequests.push({ url, auth: new Headers(init.headers).get("authorization") });
        if (url === "https://a.example.com/step1") {
          return new Response(null, {
            status: 302,
            headers: { Location: "https://b.example.com/final" },
          });
        }
        return new Response("ok", { status: 200 });
      },
    },
  );
  assert.equal(res.status, 200);
  assert.equal(seenRequests[0].auth, "Bearer secret-token");
  assert.equal(seenRequests[1].url, "https://b.example.com/final");
  assert.equal(seenRequests[1].auth, null);
});

test("discovery-runner, sms-integration, and error-tracker all wire ssrf-guard", () => {
  for (const rel of [
    "../lib/error-tracker.js",
    "../lib/sms-integration.js",
    "../workers/discovery-runner.mjs",
  ]) {
    const content = fs.readFileSync(path.join(__dirname, rel), "utf8");
    assert.match(content, /ssrf-guard/);
  }
});
