export type SseParsedMessage = {
  event: string;
  data: unknown;
  id?: string;
};

export function formatSseFrame(event: string, data: unknown, id?: string): string {
  const safeEvent = String(event || "message").replace(/[\r\n]+/g, " ").trim();
  const payload = typeof data === "string" ? data : JSON.stringify(data ?? {});
  const prefix = id ? `id: ${String(id).replace(/[\r\n]+/g, "")}\n` : "";
  return `${prefix}event: ${safeEvent}\ndata: ${payload}\n\n`;
}

/**
 * Parse complete SSE blocks from an accumulating buffer and return remaining partial text.
 */
export function parseSseChunks(buffer: string): {
  messages: SseParsedMessage[];
  remainder: string;
} {
  const normalized = String(buffer || "").replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n");
  const remainder = blocks.pop() ?? "";
  const messages: SseParsedMessage[] = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    let eventName = "message";
    let id: string | undefined;
    const dataLines: string[] = [];

    for (const line of block.split("\n")) {
      if (line.startsWith(":")) continue; // SSE comment / keep-alive heartbeat
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim() || "message";
      } else if (line.startsWith("id:")) {
        id = line.slice(3).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) continue;
    const rawData = dataLines.join("\n");
    let parsed: unknown = rawData;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      // Keep plain text payloads intact
    }
    messages.push({ event: eventName, data: parsed, ...(id ? { id } : {}) });
  }

  return { messages, remainder };
}

/**
 * Subscribe to LeadGlut's Server-Sent Events stream using `fetch` + `ReadableStream`
 * so the Bearer token stays in request headers rather than query strings or URL logs.
 */
export function connectWorkspaceSse(options: {
  url: string;
  getToken: () => Promise<string | null>;
  onEvent: (msg: SseParsedMessage) => void;
  onError?: (error: Error) => void;
}): () => void {
  let closed = false;
  let activeController: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let failureCount = 0;

  const scheduleReconnect = () => {
    if (closed) return;
    const backoffMs = Math.min(15_000, 1500 * Math.max(1, failureCount));
    reconnectTimer = setTimeout(() => {
      void startLoop();
    }, backoffMs);
  };

  const startLoop = async () => {
    if (closed) return;
    activeController = new AbortController();
    try {
      const token = await options.getToken();
      if (!token || closed) {
        scheduleReconnect();
        return;
      }

      const response = await fetch(options.url, {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        cache: "no-store",
        signal: activeController.signal,
      });

      if (!response.ok || !response.body) {
        throw new Error(`Event stream closed with HTTP ${response.status}`);
      }

      failureCount = 0;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (!closed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const { messages, remainder } = parseSseChunks(buffer);
        buffer = remainder;
        for (const msg of messages) {
          if (!closed) options.onEvent(msg);
        }
      }

      if (!closed) {
        scheduleReconnect();
      }
    } catch (error) {
      if (closed || (error instanceof Error && error.name === "AbortError")) {
        return;
      }
      failureCount += 1;
      options.onError?.(error instanceof Error ? error : new Error("Event stream disconnected."));
      scheduleReconnect();
    }
  };

  void startLoop();

  return () => {
    closed = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    activeController?.abort();
  };
}
