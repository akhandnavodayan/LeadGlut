export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const g = globalThis as Record<string, unknown>;
  if (g.__leadglutShutdownHooksRegistered) return;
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
