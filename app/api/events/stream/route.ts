import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { resolveWorkspaceForUser } from "../../../../lib/team-store";
import { tryMongoCollection } from "../../../../lib/mongo-client";
import { formatSseFrame } from "../../../../lib/sse-events";
import { subscribeWorkspaceEvents } from "../../../../lib/realtime-bus";
import { withApiRoute } from "../../../../lib/api-route";
import { traceFetch } from "../../../../lib/telemetry";

export const runtime = "nodejs";

function workerBaseConfig() {
  const url = (process.env.WHATSAPP_SERVER_URL || process.env.INSTAGRAM_SERVER_URL || "")
    .trim()
    .replace(/\/+$/, "");
  const apiKey = (process.env.WHATSAPP_SERVER_API_KEY || "").trim();
  return url && apiKey ? { url, apiKey } : null;
}

async function fetchWorkerJson(endpointUrl: string, apiKey: string) {
  try {
    const res = await traceFetch(endpointUrl, {
      headers: { "x-api-key": apiKey },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    return (await res.json().catch(() => null)) as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`events-stream:${user.uid}`, 40, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many live stream connections. Please wait briefly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const ownerUid = workspace.workspaceOwnerUid;
    const rawChannels = (request.nextUrl.searchParams.get("channels") || "whatsapp,sms")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const channels = new Set(rawChannels);
    const startChannel = request.nextUrl.searchParams.get("start") === "1";
    const discoveryJobId = (request.nextUrl.searchParams.get("discoveryJobId") || "").trim();
    const worker = workerBaseConfig();

    const encoder = new TextEncoder();
    const startedAt = Date.now();
    const maxStreamMs = 90_000;
    let firstPass = true;
    const lastPayloads = new Map<string, string>();
    let cancelled = false;
    let unsubscribeBus: (() => void) | null = null;

    request.signal.addEventListener("abort", () => {
      cancelled = true;
      unsubscribeBus?.();
      unsubscribeBus = null;
    });

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const pushFrame = (event: string, data: unknown) => {
          if (cancelled) return;
          const serialized = JSON.stringify(data ?? {});
          if (event !== "ready" && lastPayloads.get(event) === serialized) return;
          lastPayloads.set(event, serialized);
          try {
            controller.enqueue(encoder.encode(formatSseFrame(event, data)));
          } catch {
            cancelled = true;
          }
        };

        unsubscribeBus = subscribeWorkspaceEvents(ownerUid, (msg) => {
          pushFrame(msg.event, msg.data);
        });

        pushFrame("ready", { connected: true, channels: [...channels] });

        try {
          while (!cancelled && Date.now() - startedAt < maxStreamMs) {
            if (channels.has("whatsapp") && worker) {
              const target = new URL(`${worker.url}/api/whatsapp/status`);
              target.searchParams.set("userId", ownerUid);
              if (firstPass && startChannel) target.searchParams.set("start", "1");
              const data = await fetchWorkerJson(target.toString(), worker.apiKey);
              if (data) pushFrame("whatsapp_status", data);
            }

            if (channels.has("sms") && worker) {
              const target = new URL(`${worker.url}/api/google-messages/status`);
              target.searchParams.set("userId", ownerUid);
              if (firstPass && startChannel) target.searchParams.set("start", "1");
              const data = await fetchWorkerJson(target.toString(), worker.apiKey);
              if (data) pushFrame("sms_status", data);
            }

            if (channels.has("discovery") && discoveryJobId) {
              const jobsCol = await tryMongoCollection<Record<string, unknown>>("discovery_jobs");
              if (jobsCol) {
                const job = await jobsCol.findOne({ _id: discoveryJobId, userId: ownerUid } as never).catch(() => null);
                if (job) {
                  pushFrame("discovery_job", {
                    id: String(job._id || discoveryJobId),
                    status: job.status || "queued",
                    found: Number(job.found ?? 0),
                    saved: Number(job.saved ?? 0),
                    message: job.message || "",
                    error: job.error || null,
                    autoSave: Boolean(job.autoSave),
                  });
                }
              }
            }

            firstPass = false;
            controller.enqueue(encoder.encode(": keep-alive\n\n"));
            await new Promise((resolve) => setTimeout(resolve, 2500));
          }
        } catch {
          // Graceful close on client disconnect or timeout
        } finally {
          unsubscribeBus?.();
          unsubscribeBus = null;
          if (!cancelled) {
            try {
              controller.close();
            } catch {
              // Ignore already closed stream
            }
          }
        }
      },
      cancel() {
        cancelled = true;
        unsubscribeBus?.();
        unsubscribeBus = null;
      },
    });

    return new NextResponse(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "private, no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    const resolved = resolveApiError(error, "Live event stream could not start.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/events/stream", handleGet);
