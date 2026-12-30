import { NextRequest, NextResponse } from "next/server";
import {
  logger,
  resolveRequestId,
  runWithRequestContext,
} from "./structured-logger";
import {
  extractParentContext,
  initOpenTelemetry,
  withSpan,
} from "./telemetry";
import { recordRouteLatency } from "./latency-monitor";
import { recordSloSample } from "./slo-monitor";
import { beginTrackedRequest, isShuttingDown } from "./graceful-shutdown";

import {
  DEFAULT_REQUEST_DEADLINE_MS,
  TimeoutError,
  isTimeoutError,
} from "./timeout";

initOpenTelemetry(process.env.OTEL_SERVICE_NAME || "leadglut-web");

function attachTraceHeaders(response: Response, requestId: string, traceId?: string): Response {
  try {
    response.headers.set("x-request-id", requestId);
    if (traceId) response.headers.set("x-trace-id", traceId);
    return response;
  } catch {
    const headers = new Headers(response.headers);
    headers.set("x-request-id", requestId);
    if (traceId) headers.set("x-trace-id", traceId);
    return new NextResponse(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
}

export function withApiRoute<TArgs extends unknown[]>(
  route: string,
  handler: (...args: TArgs) => Promise<Response> | Response,
  options?: { deadlineMs?: number; disableDeadline?: boolean },
) {
  return async (...args: TArgs): Promise<Response> => {
    const maybeRequest = args[0] as NextRequest | undefined;
    const requestId = resolveRequestId(maybeRequest);
    const method = maybeRequest?.method || "GET";
    const startedAt = Date.now();
    const parentContext = extractParentContext(maybeRequest);
    const isStreaming = Boolean(options?.disableDeadline) || route === "/api/events/stream";
    const deadlineMs = Math.max(1000, Number(options?.deadlineMs ?? DEFAULT_REQUEST_DEADLINE_MS));
    const deadlineAtMs = isStreaming ? undefined : startedAt + deadlineMs;
    const controller = isStreaming ? null : new AbortController();
    const reqSignal = maybeRequest?.signal;

    const onClientAbort = () => {
      controller?.abort("CLIENT_ABORT");
    };
    if (controller && reqSignal) {
      if (reqSignal.aborted) {
        controller.abort("CLIENT_ABORT");
      } else if (typeof reqSignal.addEventListener === "function") {
        reqSignal.addEventListener("abort", onClientAbort, { once: true });
      }
    }

    const deadlineTimer = controller
      ? setTimeout(() => {
          controller.abort("DEADLINE_EXCEEDED");
        }, deadlineMs)
      : null;
    if (deadlineTimer && typeof deadlineTimer.unref === "function") {
      deadlineTimer.unref();
    }

    return runWithRequestContext(
      {
        requestId,
        route,
        method,
        ...(deadlineAtMs ? { deadlineAtMs } : {}),
        ...(controller ? { abortSignal: controller.signal } : {}),
      },
      async () => {
      if (isShuttingDown() && !route.startsWith("/api/health")) {
        if (deadlineTimer) clearTimeout(deadlineTimer);
        if (reqSignal && typeof reqSignal.removeEventListener === "function") {
          reqSignal.removeEventListener("abort", onClientAbort);
        }
        return attachTraceHeaders(
          NextResponse.json(
            { error: "Server is restarting gracefully. Please try again in a moment." },
            { status: 503, headers: { "Retry-After": "3", Connection: "close", "Cache-Control": "no-store" } },
          ),
          requestId,
        );
      }
      const endTracked = beginTrackedRequest();
      let activeTraceId = "";
      try {
        const response = await withSpan(
          `HTTP ${method} ${route}`,
          {
            kind: "SERVER",
            parentContext,
            attributes: {
              "http.method": method,
              "http.route": route,
              "http.request_id": requestId,
            },
          },
          async (span) => {
            activeTraceId = span.spanContext().traceId;
            const res = await handler(...args);
            const status = res?.status ?? 200;
            span.setAttribute("http.status_code", status);
            return res;
          },
        );
        const durationMs = Date.now() - startedAt;
        const status = response?.status ?? 200;
        recordRouteLatency(route, method, durationMs, status);
        recordSloSample(status, durationMs);
        if (route !== "/api/health" || status >= 400 || durationMs >= 500 || process.env.LOG_HEALTH_CHECKS === "true") {
          const level = status >= 500 ? "error" : status >= 400 ? "warn" : "info";
          logger[level]("http.request", { route, method, status, durationMs });
        }
        return attachTraceHeaders(response, requestId, activeTraceId);
      } catch (error) {
        const durationMs = Date.now() - startedAt;
        const status = isTimeoutError(error)
          ? error instanceof TimeoutError
            ? error.status
            : 504
          : 500;
        recordRouteLatency(route, method, durationMs, status);
        recordSloSample(status, durationMs);
        logger.error("http.unhandled_error", { route, method, status, durationMs, error });
        const fallback = NextResponse.json(
          {
            error:
              status === 499
                ? "Request was cancelled."
                : status === 504
                  ? "The request timed out. Please try again."
                  : "An unexpected server error occurred. Please try again.",
          },
          { status, headers: { "Cache-Control": "no-store" } },
        );
        return attachTraceHeaders(fallback, requestId, activeTraceId);
      } finally {
        if (deadlineTimer) clearTimeout(deadlineTimer);
        if (reqSignal && typeof reqSignal.removeEventListener === "function") {
          reqSignal.removeEventListener("abort", onClientAbort);
        }
        endTracked();
      }
      },
    );
  };
}
