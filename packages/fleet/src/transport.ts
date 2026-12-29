export interface DigestProvider {
  digest(algorithm: "SHA-256", data: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer>;
}
/** Browser and Node implement these operations with different full algorithm catalogs. */
export interface FleetSubtleCrypto extends DigestProvider {
  importKey(
    format: "spki",
    data: Uint8Array<ArrayBuffer>,
    algorithm: "Ed25519",
    extractable: false,
    usages: ["verify"],
  ): Promise<{ readonly type: string }>;
  verify(
    algorithm: "Ed25519",
    key: { readonly type: string },
    signature: Uint8Array<ArrayBuffer>,
    data: Uint8Array<ArrayBuffer>,
  ): Promise<boolean>;
}
export class FleetError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "FleetError";
    this.code = code;
  }
}
export async function readBytes(
  response: Response,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.ok) {
    void response.body?.cancel();
    throw new FleetError(`http-${response.status}`);
  }
  const chunks: Uint8Array[] = [];
  const length = await consumeBody(response, limit, (chunk) => chunks.push(chunk));
  const bytes = new Uint8Array(length);
  let pos = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, pos);
    pos += chunk.length;
  }
  return bytes;
}
export async function completeResponse(response: Response, limit: number) {
  if (!response.body) return response;
  // Drain one branch under the limit. The original retains its URL, headers and readable body.
  const copy = response.clone();
  try {
    await consumeBody(copy, limit);
    return response;
  } catch (error) {
    void response.body.cancel().catch(() => {});
    throw error;
  }
}
async function consumeBody(
  response: Response,
  limit: number,
  onChunk?: (chunk: Uint8Array) => void,
) {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new FleetError("invalid-body-limit");
  if (Number(response.headers.get("content-length")) > limit) {
    void response.body?.cancel();
    throw new FleetError("body-too-large");
  }
  if (!response.body) return 0;
  const reader = response.body.getReader();
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        void reader.cancel();
        throw new FleetError("body-too-large");
      }
      onChunk?.(value);
    }
  } finally {
    reader.releaseLock();
  }
  return length;
}
export async function readJson(response: Response, limit: number): Promise<unknown> {
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(await readBytes(response, limit)),
  );
}
export const safeRequest = {
  credentials: "omit",
  redirect: "error",
  cache: "no-store",
  referrerPolicy: "no-referrer",
} as const;
export async function sha256Hex(
  bytes: Uint8Array<ArrayBuffer>,
  subtle: DigestProvider = globalThis.crypto.subtle,
): Promise<string> {
  const hash = new Uint8Array(await subtle.digest("SHA-256", bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}
