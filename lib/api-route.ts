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
import { beginTrackedRequest, isShuttingDown } from "./graceful-shutdown";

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
) {
  return async (...args: TArgs): Promise<Response> => {
    const maybeRequest = args[0] as NextRequest | undefined;
    const requestId = resolveRequestId(maybeRequest);
    const method = maybeRequest?.method || "GET";
    const startedAt = Date.now();
    const parentContext = extractParentContext(maybeRequest);

    return runWithRequestContext({ requestId, route, method }, async () => {
      if (isShuttingDown() && !route.startsWith("/api/health")) {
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
        if (route !== "/api/health" || status >= 400 || durationMs >= 500 || process.env.LOG_HEALTH_CHECKS === "true") {
          const level = status >= 500 ? "error" : status >= 400 ? "warn" : "info";
          logger[level]("http.request", { route, method, status, durationMs });
        }
        return attachTraceHeaders(response, requestId, activeTraceId);
      } catch (error) {
        const durationMs = Date.now() - startedAt;
        recordRouteLatency(route, method, durationMs, 500);
        logger.error("http.unhandled_error", { route, method, status: 500, durationMs, error });
        const fallback = NextResponse.json(
          { error: "An unexpected server error occurred. Please try again." },
          { status: 500, headers: { "Cache-Control": "no-store" } },
        );
        return attachTraceHeaders(fallback, requestId, activeTraceId);
      } finally {
        endTracked();
      }
    });
  };
}
