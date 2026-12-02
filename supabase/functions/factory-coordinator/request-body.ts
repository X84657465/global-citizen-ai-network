type BodyResult = { ok: true; body: Record<string, unknown> } |
  { ok: false; status: 400 | 413; error: "invalid_json_body" | "request_too_large" };

export async function readFactoryRequestBody(request: Request, maxBytes = 1_048_576, timeoutMs = 10_000): Promise<BodyResult> {
  const tooLarge = { ok: false, status: 413, error: "request_too_large" } as const;
  const invalid = { ok: false, status: 400, error: "invalid_json_body" } as const;
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    if (!/^\d+$/.test(declared)) return invalid;
    if (Number(declared) > maxBytes) return tooLarge;
  }
  if (!request.body) return invalid;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let raw = "";
  let timedOut = false;
  const deadline = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => {});
  }, timeoutMs);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (timedOut) return invalid;
      if (done) break;
      if (value.byteLength > maxBytes - bytes) {
        void reader.cancel().catch(() => {});
        return tooLarge;
      }
      bytes += value.byteLength;
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
    const body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) return invalid;
    return { ok: true, body };
  } catch {
    void reader.cancel().catch(() => {});
    return invalid;
  } finally {
    clearTimeout(deadline);
    reader.releaseLock();
  }
}
