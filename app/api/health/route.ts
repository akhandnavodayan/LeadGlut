import { NextResponse } from "next/server";
import { pingMongoHealth } from "../../../lib/mongo-client";
import { traceFetch } from "../../../lib/telemetry";
import { getLatencySummary } from "../../../lib/latency-monitor";
import { getSloSnapshot } from "../../../lib/slo-monitor";
import { pingRedisHealth } from "../../../lib/ttl-cache";
import { withApiRoute } from "../../../lib/api-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGet() {
  const startedAt = Date.now();
  const [mongo, redis] = await Promise.all([pingMongoHealth(), pingRedisHealth()]);
  const whatsappUrl = process.env.WHATSAPP_SERVER_URL?.trim();
  let whatsapp: { ok: boolean; status?: number; latencyMs?: number } | null = null;

  if (whatsappUrl) {
    const waStart = Date.now();
    try {
      const res = await traceFetch(`${whatsappUrl.replace(/\/$/, "")}/health`, {
        cache: "no-store",
        signal: AbortSignal.timeout(3000),
      });
      whatsapp = {
        ok: res.ok,
        status: res.status,
        latencyMs: Date.now() - waStart,
      };
    } catch {
      whatsapp = { ok: false, latencyMs: Date.now() - waStart };
    }
  }

  const ok = mongo.configured ? mongo.ok : true;
  const memMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
  const latencyReport = getLatencySummary();
  const slo = getSloSnapshot();
  return NextResponse.json(
    {
      ok,
      service: "leadglut-web",
      uptimeSec: Math.round(process.uptime()),
      memoryMb: memMb,
      latencyMs: Date.now() - startedAt,
      slo,
      latencySummary: {
        trackedRoutes: latencyReport.trackedRoutes,
        activeBreaches: latencyReport.activeBreachCount,
        worstP95Ms: latencyReport.worstP95Ms,
      },
      mongo: {
        ok: mongo.ok,
        configured: mongo.configured,
        latencyMs: mongo.latencyMs,
        maxPoolSize: mongo.maxPoolSize ?? null,
      },
      redis,
      ...(whatsapp ? { whatsapp } : {}),
    },
    {
      status: ok ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}

export const GET = withApiRoute("/api/health", handleGet);
