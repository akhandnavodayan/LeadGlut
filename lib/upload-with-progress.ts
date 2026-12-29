export type UploadProgressSnapshot = {
  loaded: number;
  total: number;
  percent: number;
};

export type UploadWithProgressHandle = {
  promise: Promise<{ status: number; data: Record<string, unknown> }>;
  abort: () => void;
};

/**
 * Send JSON or FormData over XMLHttpRequest so callers receive real `xhr.upload` byte progress,
 * deterministic cancellation (`abort()`), and retry-safe error reporting.
 */
export function startUploadWithProgress(options: {
  url: string;
  method?: "POST" | "PUT" | "PATCH";
  headers?: Record<string, string>;
  body: string | FormData;
  timeoutMs?: number;
  onProgress?: (snapshot: UploadProgressSnapshot) => void;
}): UploadWithProgressHandle {
  const timeoutMs = options.timeoutMs ?? 20_000;

  if (typeof XMLHttpRequest === "undefined") {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const promise = (async () => {
      options.onProgress?.({ loaded: 0, total: 100, percent: 10 });
      const res = await fetch(options.url, {
        method: options.method || "POST",
        headers: options.headers,
        body: options.body,
        signal: controller?.signal,
      });
      options.onProgress?.({ loaded: 100, total: 100, percent: 100 });
      const text = await res.text();
      let data: Record<string, unknown> = {};
      try {
        data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        data = {};
      }
      return { status: res.status, data };
    })();
    return {
      promise,
      abort: () => controller?.abort(),
    };
  }

  const xhr = new XMLHttpRequest();
  let settled = false;

  const promise = new Promise<{ status: number; data: Record<string, unknown> }>((resolve, reject) => {
    xhr.open(options.method || "POST", options.url, true);
    xhr.timeout = timeoutMs;
    if (options.headers) {
      for (const [key, value] of Object.entries(options.headers)) {
        if (value !== undefined && value !== null) {
          xhr.setRequestHeader(key, value);
        }
      }
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const percent = Math.min(99, Math.max(1, Math.round((event.loaded / event.total) * 100)));
        options.onProgress?.({
          loaded: event.loaded,
          total: event.total,
          percent,
        });
      }
    };

    xhr.onload = () => {
      if (settled) return;
      settled = true;
      options.onProgress?.({ loaded: 100, total: 100, percent: 100 });
      let data: Record<string, unknown> = {};
      try {
        data = xhr.responseText
          ? (JSON.parse(xhr.responseText) as Record<string, unknown>)
          : {};
      } catch {
        data = {};
      }
      resolve({ status: xhr.status, data });
    };

    xhr.onerror = () => {
      if (settled) return;
      settled = true;
      reject(new Error("Connection lost while uploading. Click Retry to try again."));
    };

    xhr.ontimeout = () => {
      if (settled) return;
      settled = true;
      reject(new Error("Upload timed out. Click Retry to try again."));
    };

    xhr.onabort = () => {
      if (settled) return;
      settled = true;
      const cancelError = new Error("Upload cancelled.");
      cancelError.name = "UploadCancelledError";
      reject(cancelError);
    };

    options.onProgress?.({ loaded: 0, total: 100, percent: 2 });
    xhr.send(options.body);
  });

  return {
    promise,
    abort: () => {
      if (!settled) {
        xhr.abort();
      }
    },
  };
}
