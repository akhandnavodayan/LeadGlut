#!/usr/bin/env node
import dns from "node:dns/promises";
import { pathToFileURL } from "node:url";

export async function checkDomainDns({
  domain = "leadglut.in",
  expectedIp = "98.70.48.223",
  checkSubdomains = ["", "www"],
  resolve4 = dns.resolve4,
} = {}) {
  const results = [];
  for (const sub of checkSubdomains) {
    const fqdn = sub ? `${sub}.${domain}` : domain;
    try {
      const addresses = await resolve4(fqdn);
      const matches = Array.isArray(addresses) && addresses.includes(expectedIp);
      results.push({ fqdn, ok: matches, addresses, error: matches ? null : `Expected ${expectedIp}` });
    } catch (error) {
      results.push({
        fqdn,
        ok: false,
        addresses: [],
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return {
    domain,
    expectedIp,
    allMatched: results.every((r) => r.ok),
    records: results,
  };
}

export async function checkDomainHttps({
  origins = ["https://leadglut.in", "https://www.leadglut.in"],
  fetchImpl = fetch,
} = {}) {
  const checks = [];
  for (const origin of origins) {
    const clean = origin.replace(/\/+$/, "");
    try {
      const res = await fetchImpl(`${clean}/api/health/live`, { signal: AbortSignal.timeout(6000) });
      const data = await res.json().catch(() => ({}));
      checks.push({
        origin: clean,
        ok: res.status === 200 && Boolean(data?.ok),
        status: res.status,
      });
    } catch (error) {
      checks.push({
        origin: clean,
        ok: false,
        status: 0,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return {
    allHealthy: checks.every((c) => c.ok),
    checks,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const domain = args.includes("--domain")
    ? args[args.indexOf("--domain") + 1] || "leadglut.in"
    : "leadglut.in";
  const expectedIp = args.includes("--ip")
    ? args[args.indexOf("--ip") + 1] || "98.70.48.223"
    : "98.70.48.223";

  const dnsResult = await checkDomainDns({ domain, expectedIp });
  const httpsResult = dnsResult.allMatched
    ? await checkDomainHttps({ origins: [`https://${domain}`, `https://www.${domain}`] })
    : { allHealthy: false, skipped: "DNS A records do not point to VM IP yet." };

  console.log(JSON.stringify({ dns: dnsResult, https: httpsResult }, null, 2));
  if (!dnsResult.allMatched || !httpsResult.allHealthy) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
