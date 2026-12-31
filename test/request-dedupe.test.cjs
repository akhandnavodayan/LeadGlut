const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

test("concurrent callers requesting the same resource share one network call until bypassed/invalidated", async () => {
  const modPath = path.join(__dirname, "../lib/request-dedupe.ts");
  const { dedupeRequest, invalidateDedupedRequests } = await import(
    pathToFileURL(modPath).href
  );

  let fetchCalls = 0;
  const loader = async () => {
    fetchCalls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return { count: fetchCalls };
  };

  const [a, b, c] = await Promise.all([
    dedupeRequest("ws:u1:analytics", loader, { ttlMs: 500 }),
    dedupeRequest("ws:u1:analytics", loader, { ttlMs: 500 }),
    dedupeRequest("ws:u1:analytics", loader, { ttlMs: 500 }),
  ]);

  assert.equal(fetchCalls, 1);
  assert.deepEqual(a, { count: 1 });
  assert.deepEqual(b, { count: 1 });
  assert.deepEqual(c, { count: 1 });

  invalidateDedupedRequests("ws:u1:");
  const freshRes = await dedupeRequest("ws:u1:analytics", loader, { ttlMs: 500 });
  assert.equal(fetchCalls, 2);
  assert.deepEqual(freshRes, { count: 2 });
});

test("bypassing cached data still coalesces callers while a fresh request is in flight", async () => {
  const modPath = path.join(__dirname, "../lib/request-dedupe.ts");
  const { dedupeRequest, invalidateDedupedRequests } = await import(
    pathToFileURL(modPath).href
  );
  const key = "ws:bypass-inflight";
  invalidateDedupedRequests(key);
  let fetchCalls = 0;
  let release;
  const loader = () => {
    fetchCalls += 1;
    return new Promise((resolve) => {
      release = () => resolve(fetchCalls);
    });
  };

  const first = dedupeRequest(key, loader, { ttlMs: 500, bypass: true });
  const second = dedupeRequest(key, loader, { ttlMs: 500, bypass: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetchCalls, 1);
  release();
  assert.deepEqual(await Promise.all([first, second]), [1, 1]);
  invalidateDedupedRequests(key);
});
