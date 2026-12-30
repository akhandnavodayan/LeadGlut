"use strict";

const { AsyncLocalStorage } = require("node:async_hooks");
const crypto = require("node:crypto");
const otel = require("@opentelemetry/api");
const {
  logger,
  getRequestContext,
  runWithRequestContext,
  scrubLogData,
} = require("./structured-logger");

const {
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  TraceFlags,
  context: otelContext,
  defaultTextMapGetter,
  defaultTextMapSetter,
  isSpanContextValid,
  propagation,
  trace,
} = otel;

const MAX_RECORDED_SPANS = 300;
const SLOW_SPAN_THRESHOLD_MS = Math.max(50, Number(process.env.OTEL_SLOW_SPAN_MS || 400));
const TRACEPARENT_REGEX = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i;

function getState() {
  if (!globalThis.__leadglutOtelState) {
    globalThis.__leadglutOtelState = {
      initialized: false,
      serviceName: process.env.OTEL_SERVICE_NAME || "leadglut-web",
      als: new AsyncLocalStorage(),
      spans: [],
      slowSpans: [],
      totalSpans: 0,
      exportQueue: [],
      exportTimer: null,
    };
  }
  return globalThis.__leadglutOtelState;
}

class AsyncHooksContextManager {
  constructor(als) {
    this._als = als;
  }
  active() {
    return this._als.getStore() || ROOT_CONTEXT;
  }
  with(ctx, fn, thisArg, ...args) {
    return this._als.run(ctx || ROOT_CONTEXT, () => fn.apply(thisArg, args));
  }
  bind(ctx, target) {
    if (typeof target !== "function") return target;
    const boundCtx = ctx || this.active();
    const als = this._als;
    return function boundFn(...args) {
      return als.run(boundCtx || ROOT_CONTEXT, () => target.apply(this, args));
    };
  }
  enable() {
    return this;
  }
  disable() {
    return this;
  }
}

class W3CTraceParentPropagator {
  fields() {
    return ["traceparent", "tracestate"];
  }
  inject(ctx, carrier, setter = defaultTextMapSetter) {
    const span = trace.getSpan(ctx);
    const sc = span?.spanContext();
    if (!sc || !isSpanContextValid(sc)) return;
    const flags = ((sc.traceFlags ?? TraceFlags.SAMPLED) & 0xff).toString(16).padStart(2, "0");
    setter.set(carrier, "traceparent", `00-${sc.traceId}-${sc.spanId}-${flags}`);
  }
  extract(ctx, carrier, getter = defaultTextMapGetter) {
    if (!carrier) return ctx;
    const raw = getter.get(carrier, "traceparent");
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== "string") return ctx;
    const match = TRACEPARENT_REGEX.exec(value.trim());
    if (!match) return ctx;
    const traceId = match[1].toLowerCase();
    const spanId = match[2].toLowerCase();
    const traceFlags = Number.parseInt(match[3], 16) || TraceFlags.SAMPLED;
    if (/^0+$/.test(traceId) || /^0+$/.test(spanId)) return ctx;
    return trace.setSpanContext(ctx, {
      traceId,
      spanId,
      traceFlags,
      isRemote: true,
    });
  }
}

function scheduleOtlpExportFlush() {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  if (!endpoint) return;
  const state = getState();
  if (state.exportTimer || state.exportQueue.length === 0) return;
  state.exportTimer = setTimeout(async () => {
    state.exportTimer = null;
    const batch = state.exportQueue.splice(0, 64);
    if (batch.length === 0) return;
    const targetUrl = endpoint.endsWith("/v1/traces")
      ? endpoint
      : `${endpoint.replace(/\/+$/, "")}/v1/traces`;
    try {
      await fetch(targetUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(process.env.OTEL_EXPORTER_OTLP_HEADERS
            ? Object.fromEntries(
                process.env.OTEL_EXPORTER_OTLP_HEADERS.split(",")
                  .map((p) => p.split("="))
                  .filter(([k, v]) => k && v)
                  .map(([k, v]) => [k.trim(), v.trim()]),
              )
            : {}),
        },
        body: JSON.stringify({
          resourceSpans: [
            {
              resource: {
                attributes: [
                  { key: "service.name", value: { stringValue: state.serviceName } },
                ],
              },
              scopeSpans: [
                {
                  scope: { name: "leadglut-otel", version: "1.0.0" },
                  spans: batch.map((s) => ({
                    traceId: s.traceId,
                    spanId: s.spanId,
                    parentSpanId: s.parentSpanId || undefined,
                    name: s.name,
                    kind: s.kind + 1,
                    startTimeUnixNano: String(BigInt(Math.round(s.startEpochMs)) * 1_000_000n),
                    endTimeUnixNano: String(BigInt(Math.round(s.endEpochMs)) * 1_000_000n),
                    attributes: Object.entries(s.attributes || {}).map(([key, val]) => ({
                      key,
                      value: typeof val === "number"
                        ? { doubleValue: val }
                        : typeof val === "boolean"
                          ? { boolValue: val }
                          : { stringValue: String(val) },
                    })),
                    status: {
                      code: s.statusCode,
                      ...(s.statusMessage ? { message: s.statusMessage } : {}),
                    },
                  })),
                },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(3000),
      });
    } catch {
      // Telemetry export failures must never disrupt application traffic.
    }
  }, 1500);
  state.exportTimer.unref?.();
}

function recordCompletedSpan(spanRecord) {
  const state = getState();
  state.totalSpans += 1;
  state.spans.push(spanRecord);
  if (state.spans.length > MAX_RECORDED_SPANS) {
    state.spans.splice(0, state.spans.length - MAX_RECORDED_SPANS);
  }
  if (spanRecord.durationMs >= SLOW_SPAN_THRESHOLD_MS) {
    state.slowSpans.push(spanRecord);
    if (state.slowSpans.length > 60) {
      state.slowSpans.splice(0, state.slowSpans.length - 60);
    }
    if (spanRecord.durationMs >= 1000) {
      logger.warn("trace.slow_span", {
        traceId: spanRecord.traceId,
        spanId: spanRecord.spanId,
        spanName: spanRecord.name,
        durationMs: spanRecord.durationMs,
        attributes: spanRecord.attributes,
      });
    }
  }
  if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim()) {
    if (state.exportQueue.length < 256) {
      state.exportQueue.push(spanRecord);
    }
    scheduleOtlpExportFlush();
  }
}

class LeadGlutSpan {
  constructor(name, spanContext, parentSpanId, kind, attributes) {
    this._name = String(name || "unnamed");
    this._spanContext = spanContext;
    this._parentSpanId = parentSpanId || null;
    this._kind = kind ?? SpanKind.INTERNAL;
    this._attributes = scrubLogData(attributes || {}) || {};
    this._events = [];
    this._links = [];
    this._status = { code: SpanStatusCode.UNSET };
    this._ended = false;
    this._startEpochMs = Date.now();
    this._startHr = performance.now();
  }
  spanContext() {
    return this._spanContext;
  }
  setAttribute(key, value) {
    if (!this._ended && value !== undefined && value !== null) {
      this._attributes[String(key)] = scrubLogData(value);
    }
    return this;
  }
  setAttributes(attributes) {
    if (!this._ended && attributes && typeof attributes === "object") {
      for (const [k, v] of Object.entries(attributes)) {
        this.setAttribute(k, v);
      }
    }
    return this;
  }
  addEvent(name, attributesOrStartTime) {
    if (!this._ended && this._events.length < 20) {
      const attrs =
        attributesOrStartTime && typeof attributesOrStartTime === "object" && !Array.isArray(attributesOrStartTime)
          ? scrubLogData(attributesOrStartTime)
          : undefined;
      this._events.push({ name: String(name), atMs: Date.now(), ...(attrs ? { attributes: attrs } : {}) });
    }
    return this;
  }
  addLink(link) {
    if (!this._ended && link) this._links.push(link);
    return this;
  }
  addLinks(links) {
    if (!this._ended && Array.isArray(links)) {
      for (const link of links) this.addLink(link);
    }
    return this;
  }
  setStatus(status) {
    if (this._ended || !status) return this;
    // OpenTelemetry total order: OK > ERROR > UNSET
    if (this._status.code === SpanStatusCode.OK) return this;
    if (status.code === SpanStatusCode.UNSET) return this;
    this._status = {
      code: status.code,
      ...(status.code === SpanStatusCode.ERROR && status.message ? { message: String(status.message).slice(0, 300) } : {}),
    };
    return this;
  }
  updateName(name) {
    if (!this._ended && name) this._name = String(name);
    return this;
  }
  recordException(exception) {
    if (this._ended || !exception) return;
    const message = exception instanceof Error ? exception.message : String(exception);
    const name = exception instanceof Error ? exception.name : "Exception";
    this.addEvent("exception", { "exception.type": name, "exception.message": message });
  }
  isRecording() {
    return !this._ended;
  }
  end() {
    if (this._ended) return;
    this._ended = true;
    const durationMs = Number((performance.now() - this._startHr).toFixed(2));
    const endEpochMs = Date.now();
    recordCompletedSpan({
      traceId: this._spanContext.traceId,
      spanId: this._spanContext.spanId,
      parentSpanId: this._parentSpanId,
      name: this._name,
      kind: this._kind,
      startEpochMs: this._startEpochMs,
      endEpochMs,
      durationMs,
      attributes: this._attributes,
      statusCode: this._status.code,
      statusMessage: this._status.message || null,
      events: this._events,
      requestId: getRequestContext()?.requestId || null,
    });
  }
}

class LeadGlutTracer {
  startSpan(name, options = {}, ctx = otelContext.active()) {
    const parentSpan = trace.getSpan(ctx);
    const parentContext = parentSpan?.spanContext();
    const hasValidParent = Boolean(parentContext && isSpanContextValid(parentContext));
    const traceId = hasValidParent ? parentContext.traceId : crypto.randomBytes(16).toString("hex");
    const spanId = crypto.randomBytes(8).toString("hex");
    return new LeadGlutSpan(
      name,
      {
        traceId,
        spanId,
        traceFlags: TraceFlags.SAMPLED,
        isRemote: false,
      },
      hasValidParent ? parentContext.spanId : null,
      options.kind ?? SpanKind.INTERNAL,
      options.attributes,
    );
  }
  startActiveSpan(name, arg2, arg3, arg4) {
    let options = {};
    let parentCtx = otelContext.active();
    let fn;
    if (typeof arg2 === "function") {
      fn = arg2;
    } else if (typeof arg3 === "function") {
      options = arg2 || {};
      fn = arg3;
    } else {
      options = arg2 || {};
      parentCtx = arg3 || parentCtx;
      fn = arg4;
    }
    const span = this.startSpan(name, options, parentCtx);
    const activeCtx = trace.setSpan(parentCtx, span);
    return otelContext.with(activeCtx, () => fn(span));
  }
}

class LeadGlutTracerProvider {
  constructor() {
    this._tracer = new LeadGlutTracer();
  }
  getTracer() {
    return this._tracer;
  }
}

function initOpenTelemetry(serviceName) {
  const state = getState();
  if (serviceName) {
    state.serviceName = serviceName;
  }
  if (!state.initialized) {
    otelContext.setGlobalContextManager(new AsyncHooksContextManager(state.als));
    propagation.setGlobalPropagator(new W3CTraceParentPropagator());
    trace.setGlobalTracerProvider(new LeadGlutTracerProvider());
    state.initialized = true;
  }
  return trace.getTracer(state.serviceName);
}

function ensureOtelReady() {
  if (!getState().initialized) {
    initOpenTelemetry();
  }
  return trace.getTracer(getState().serviceName);
}

function normalizeHeaderLookup(headersOrRequest) {
  const headers = headersOrRequest?.headers || headersOrRequest;
  if (!headers) return {};
  if (typeof headers.get === "function") {
    return {
      traceparent: headers.get("traceparent") || "",
      tracestate: headers.get("tracestate") || "",
    };
  }
  if (typeof headers === "object") {
    return {
      traceparent: headers.traceparent || headers.Traceparent || "",
      tracestate: headers.tracestate || headers.Tracestate || "",
    };
  }
  return {};
}

function extractParentContext(headersOrRequest) {
  ensureOtelReady();
  const carrier = normalizeHeaderLookup(headersOrRequest);
  return propagation.extract(otelContext.active(), carrier);
}

function injectTraceHeaders(headers = {}) {
  ensureOtelReady();
  const merged = { ...headers };
  const reqCtx = getRequestContext();
  if (reqCtx?.requestId && !merged["x-request-id"]) {
    merged["x-request-id"] = reqCtx.requestId;
  }
  const carrier = {};
  propagation.inject(otelContext.active(), carrier);
  if (carrier.traceparent && !merged.traceparent) {
    merged.traceparent = carrier.traceparent;
  } else if (reqCtx?.traceparent && !merged.traceparent) {
    merged.traceparent = reqCtx.traceparent;
  }
  return merged;
}

async function withSpan(name, optionsOrFn, maybeFn) {
  const tracer = ensureOtelReady();
  const hasOptions = typeof optionsOrFn !== "function";
  const opts = hasOptions ? (optionsOrFn || {}) : {};
  const fn = hasOptions ? maybeFn : optionsOrFn;
  const parentCtx = opts.parentContext || otelContext.active();

  const spanKind =
    opts.kind === "SERVER"
      ? SpanKind.SERVER
      : opts.kind === "CLIENT"
        ? SpanKind.CLIENT
        : typeof opts.kind === "number"
          ? opts.kind
          : SpanKind.INTERNAL;

  return tracer.startActiveSpan(name, { kind: spanKind, attributes: opts.attributes }, parentCtx, async (span) => {
    const sc = span.spanContext();
    const flags = ((sc.traceFlags ?? TraceFlags.SAMPLED) & 0xff).toString(16).padStart(2, "0");
    const traceparent = `00-${sc.traceId}-${sc.spanId}-${flags}`;
    const execute = async () => {
      try {
        const result = await fn(span);
        span.setStatus({ code: SpanStatusCode.OK });
        return result;
      } catch (error) {
        span.recordException(error);
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: error instanceof Error ? error.message : String(error),
        });
        throw error;
      } finally {
        span.end();
      }
    };

    const existingReqCtx = getRequestContext();
    if (existingReqCtx) {
      return runWithRequestContext(
        { traceId: sc.traceId, spanId: sc.spanId, traceparent },
        execute,
      );
    }
    return execute();
  });
}

function safeTargetFromUrl(input) {
  try {
    const raw = typeof input === "string" ? input : input?.url || String(input);
    const parsed = new URL(raw, "http://localhost");
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return "unknown";
  }
}

async function traceFetch(input, init = {}, spanName = null) {
  const target = safeTargetFromUrl(input);
  const method = String(init?.method || "GET").toUpperCase();
  const effectiveName = spanName || `http.client.${method} ${target}`;
  return withSpan(
    effectiveName,
    {
      kind: SpanKind.CLIENT,
      attributes: {
        "http.method": method,
        "http.target": target,
      },
    },
    async (span) => {
      const headers = injectTraceHeaders(
        init?.headers && typeof init.headers.entries === "function"
          ? Object.fromEntries(init.headers.entries())
          : (init?.headers || {}),
      );
      const reqSignal = getRequestContext()?.abortSignal || null;
      let effectiveSignal = init?.signal;
      if (reqSignal && !effectiveSignal) {
        effectiveSignal = reqSignal;
      } else if (
        reqSignal &&
        effectiveSignal &&
        typeof AbortSignal !== "undefined" &&
        typeof AbortSignal.any === "function"
      ) {
        effectiveSignal = AbortSignal.any([effectiveSignal, reqSignal]);
      }
      const response = await fetch(input, {
        ...init,
        headers,
        ...(effectiveSignal ? { signal: effectiveSignal } : {}),
      });
      span.setAttribute("http.status_code", response.status);
      if (response.status >= 500) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: `HTTP ${response.status}` });
      }
      return response;
    },
  );
}

function getTelemetrySnapshot(limit = 30) {
  const state = getState();
  const byTrace = new Map();
  for (const span of state.spans) {
    let bucket = byTrace.get(span.traceId);
    if (!bucket) {
      bucket = { traceId: span.traceId, rootName: span.name, requestId: span.requestId, startedAt: span.startEpochMs, spans: [] };
      byTrace.set(span.traceId, bucket);
    }
    if (!span.parentSpanId) {
      bucket.rootName = span.name;
      bucket.startedAt = span.startEpochMs;
    }
    bucket.spans.push({
      spanId: span.spanId,
      parentSpanId: span.parentSpanId,
      name: span.name,
      durationMs: span.durationMs,
      statusCode: span.statusCode,
      attributes: span.attributes,
    });
  }
  const recentTraces = [...byTrace.values()]
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, Math.max(1, limit))
    .map((traceItem) => ({
      ...traceItem,
      totalMs: traceItem.spans.reduce((max, s) => Math.max(max, s.durationMs), 0),
    }));

  return {
    serviceName: state.serviceName,
    initialized: state.initialized,
    totalSpans: state.totalSpans,
    slowThresholdMs: SLOW_SPAN_THRESHOLD_MS,
    recentSlowSpans: state.slowSpans.slice(-20).reverse(),
    recentTraces,
  };
}

function resetTelemetryForTest() {
  const state = getState();
  state.spans = [];
  state.slowSpans = [];
  state.totalSpans = 0;
  state.exportQueue = [];
  if (state.exportTimer) {
    clearTimeout(state.exportTimer);
    state.exportTimer = null;
  }
}

module.exports = {
  SpanKind,
  SpanStatusCode,
  extractParentContext,
  getTelemetrySnapshot,
  initOpenTelemetry,
  injectTraceHeaders,
  resetTelemetryForTest,
  traceFetch,
  withSpan,
};
