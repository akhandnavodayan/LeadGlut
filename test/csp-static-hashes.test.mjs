import assert from "node:assert/strict";
import test from "node:test";
import { addHashesToReportOnlyCsp, collectNextBootstrapHashes } from "../scripts/patch-csp-static-hashes.mjs";

test("collects hashes only for inline Next bootstrap scripts", () => {
  const html = [
    '<script src="/app.js">ignored</script>',
    "<script>(self.__next_f=self.__next_f||[]).push([0])</script>",
    '<script>self.__next_f.push([1,"flight data"])</script>',
    '<script type="application/ld+json">{"@type":"Organization"}</script>',
  ].join("");

  const hashes = collectNextBootstrapHashes(html);
  assert.equal(hashes.length, 2);
  assert.ok(hashes.every((hash) => /^'sha256-[A-Za-z0-9+/]+=*'$/.test(hash)));
});

test("adds exact bootstrap hashes to report-only CSP without changing other directives", () => {
  const manifest = {
    headers: [{
      source: "/:path*",
      headers: [{
        key: "Content-Security-Policy-Report-Only",
        value: "default-src 'self'; script-src 'self' 'sha256-theme'; style-src 'self'",
      }],
    }],
  };
  const additions = ["'sha256-next-one'", "'sha256-next-two'"];

  assert.equal(addHashesToReportOnlyCsp(manifest, additions), 2);
  assert.equal(addHashesToReportOnlyCsp(manifest, additions), 0);
  assert.equal(
    manifest.headers[0].headers[0].value,
    "default-src 'self'; script-src 'self' 'sha256-theme' 'sha256-next-one' 'sha256-next-two'; style-src 'self'",
  );
});
