export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { initOpenTelemetry } = await import("./lib/telemetry");
    initOpenTelemetry(process.env.OTEL_SERVICE_NAME || "leadglut-web");

    const g = globalThis as Record<string, unknown>;
    if (!g.__leadglutShutdownHooksRegistered) {
      g.__leadglutShutdownHooksRegistered = true;
      const { performGracefulShutdown } = await import("./lib/graceful-shutdown");
      const { closeMongoClient } = await import("./lib/mongo-client");

      for (const signal of ["SIGTERM", "SIGINT"] as const) {
        process.on(signal, () => {
          void performGracefulShutdown({
            signal,
            closeConnections: closeMongoClient,
            maxWaitMs: 8000,
          });
        });
      }
    }
  }
}
