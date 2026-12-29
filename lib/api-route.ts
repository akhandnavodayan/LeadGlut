import { NextRequest, NextResponse } from "next/server";
import {
  logger,
  resolveRequestId,
  runWithRequestContext,
} from "./structured-logger";

function attachRequestIdHeader(response: Response, requestId: string): Response {
  try {
    response.headers.set("x-request-id", requestId);
    return response;
  } catch {
    const headers = new Headers(response.headers);
    headers.set("x-request-id", requestId);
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

    return runWithRequestContext({ requestId, route, method }, async () => {
      try {
        const response = await handler(...args);
        const durationMs = Date.now() - startedAt;
        const status = response?.status ?? 200;
        if (route !== "/api/health" || status >= 400 || durationMs >= 500 || process.env.LOG_HEALTH_CHECKS === "true") {
          const level = status >= 500 ? "error" : status >= 400 ? "warn" : "info";
          logger[level]("http.request", { route, method, status, durationMs });
        }
        return attachRequestIdHeader(response, requestId);
      } catch (error) {
        const durationMs = Date.now() - startedAt;
        logger.error("http.unhandled_error", { route, method, status: 500, durationMs, error });
        const fallback = NextResponse.json(
          { error: "An unexpected server error occurred. Please try again." },
          { status: 500, headers: { "Cache-Control": "no-store" } },
        );
        return attachRequestIdHeader(fallback, requestId);
      }
    });
  };
}
