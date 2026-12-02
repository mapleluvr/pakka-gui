import { parse } from "es-module-lexer/js";
import { publicPath } from "@pakka/protocol/extensions";
import {
  decodeGuiModpackAsset,
  type GuiModpackAsset,
  type GuiModpackWebUiFacet,
} from "./protocol.js";
import { FleetError, readBytes, sha256Hex, type DigestProvider } from "./transport.js";

export interface BundleStorage {
  get(hash: string): Promise<Uint8Array<ArrayBuffer> | undefined>;
  put(hash: string, bytes: Uint8Array<ArrayBuffer>): Promise<void>;
}
export class MemoryBundleStorage implements BundleStorage {
  readonly #data = new Map<string, Uint8Array<ArrayBuffer>>();
  async get(hash: string) {
    return this.#data.get(hash)?.slice();
  }
  async put(hash: string, bytes: Uint8Array<ArrayBuffer>) {
    this.#data.set(hash, bytes.slice());
  }
}
export type AssetSource = (publicPath: string) => Promise<Response>;
export interface BlobMaterializer {
  create(bytes: Uint8Array<ArrayBuffer>, contentType: string): string;
  revoke(url: string): void;
}

// Bare package names and subpaths are resolved by the host's import map.
const bareImport = /^(?:@[\w-]+\/)?[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/u;
function resolveImport(from: string, spec: string) {
  if (!spec.startsWith("./") && !spec.startsWith("../")) throw new FleetError("unsupported-import");
  const segments = from.split("/").slice(0, -1);
  for (const part of spec.split("/")) {
    if (part === ".") continue;
    if (part === "..") {
      if (!segments.pop()) throw new FleetError("import-outside-bundle");
    } else segments.push(part);
  }
  const path = segments.join("/");
  if (!publicPath(path)) throw new FleetError("invalid-import");
  return path;
}
async function rewriteModule(
  source: string,
  path: string,
  moduleUrl: (p: string) => Promise<string>,
) {
  const [imports] = parse(source, path);
  let result = "",
    pos = 0;
  for (const token of imports) {
    if (token.d === -2) continue;
    const spec = token.n;
    if (spec === undefined) throw new FleetError("computed-import");
    if (bareImport.test(spec)) continue;
    const url = await moduleUrl(resolveImport(path, spec));
    if (!/^blob:[^\s'"\\]+$/u.test(url)) throw new FleetError("invalid-blob-import-url");
    result += source.slice(pos, token.s) + (token.d >= 0 ? JSON.stringify(url) : url);
    pos = token.e;
  }
  return result + source.slice(pos);
}
export class ContentAddressedBundleStore {
  readonly #storage: BundleStorage;
  readonly #subtle: DigestProvider;
  readonly #jobs = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
  constructor(storage: BundleStorage, subtle: DigestProvider = globalThis.crypto.subtle) {
    this.#storage = storage;
    this.#subtle = subtle;
  }
  async load(input: GuiModpackAsset, source: AssetSource) {
    const asset = decodeGuiModpackAsset(input);
    if (asset.bytes > 32 * 1024 * 1024) throw new FleetError("body-too-large");
    let job = this.#jobs.get(asset.sha256);
    if (!job) {
      job = this.#verified(asset, source).finally(() => this.#jobs.delete(asset.sha256));
      this.#jobs.set(asset.sha256, job);
    }
    const bytes = await job;
    if (bytes.byteLength !== asset.bytes) throw new FleetError("size-mismatch");
    return bytes.slice();
  }
  async #verified(asset: GuiModpackAsset, source: AssetSource) {
    const cached = await this.#storage.get(asset.sha256);
    const bytes = cached?.slice() ?? (await readBytes(await source(asset.path), asset.bytes));
    if ((await sha256Hex(bytes, this.#subtle)) !== asset.sha256)
      throw new FleetError("hash-mismatch");
    if (bytes.byteLength !== asset.bytes) throw new FleetError("size-mismatch");
    if (!cached) await this.#storage.put(asset.sha256, bytes.slice());
    return bytes;
  }
  async materialize(facet: GuiModpackWebUiFacet, source: AssetSource, host: BlobMaterializer) {
    const assets = new Map(facet.assets.map((a) => [a.path, a]));
    const urls = new Map<string, string>(),
      visiting = new Set<string>();
    const resolve = async (path: string): Promise<string> => {
      const existing = urls.get(path);
      if (existing) return existing;
      const asset = assets.get(path);
      if (!asset) throw new FleetError("missing-import");
      if (visiting.has(path)) throw new FleetError("cyclic-import");
      visiting.add(path);
      let bytes = await this.load(asset, source);
      if (/\.(?:m?js)$/iu.test(path) || /javascript|ecmascript/iu.test(asset.contentType)) {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        bytes = new TextEncoder().encode(await rewriteModule(text, path, resolve));
      }
      visiting.delete(path);
      const url = host.create(bytes, asset.contentType);
      urls.set(path, url);
      return url;
    };
    const dispose = () => {
      for (const url of urls.values()) host.revoke(url);
      urls.clear();
    };
    try {
      const entryUrl = await resolve(facet.entryAsset);
      const styleUrls: string[] = [];
      for (const path of facet.styleAssets) styleUrls.push(await resolve(path));
      return { entryUrl, styleUrls, dispose };
    } catch (error) {
      dispose();
      throw error;
    }
  }
}
