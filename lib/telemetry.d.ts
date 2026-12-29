import type { Context, Span, SpanKind } from "@opentelemetry/api";

export interface TelemetrySpanOptions {
  kind?: SpanKind | "SERVER" | "CLIENT" | "INTERNAL";
  attributes?: Record<string, unknown>;
  parentContext?: Context;
}

export interface RecordedSpanSummary {
  spanId: string;
  parentSpanId: string | null;
  name: string;
  durationMs: number;
  statusCode: number;
  attributes: Record<string, unknown>;
}

export interface TelemetrySnapshot {
  serviceName: string;
  initialized: boolean;
  totalSpans: number;
  slowThresholdMs: number;
  recentSlowSpans: Array<Record<string, unknown>>;
  recentTraces: Array<{
    traceId: string;
    rootName: string;
    requestId: string | null;
    startedAt: number;
    totalMs: number;
    spans: RecordedSpanSummary[];
  }>;
}

export function initOpenTelemetry(serviceName?: string): unknown;
export function extractParentContext(headersOrRequest: unknown): Context;
export function injectTraceHeaders(headers?: Record<string, string>): Record<string, string>;
export function withSpan<T>(
  name: string,
  optionsOrFn: TelemetrySpanOptions | ((span: Span) => Promise<T> | T),
  maybeFn?: (span: Span) => Promise<T> | T,
): Promise<T>;
export function traceFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  spanName?: string,
): Promise<Response>;
export function getTelemetrySnapshot(limit?: number): TelemetrySnapshot;
export function resetTelemetryForTest(): void;
