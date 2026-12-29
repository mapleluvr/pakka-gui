import { TokenType, tokenizer } from "@csstools/css-tokenizer";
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
/**
 * Persistent content-addressed cache backed by IndexedDB with an in-memory L1 map.
 * Every cached entry is still SHA-256 and exact-length verified by ContentAddressedBundleStore.
 * Gracefully degrades to memory-only when IndexedDB is unavailable (e.g., Node tests or private mode).
 */
export class IndexedDBBundleStorage implements BundleStorage {
  readonly #memory = new MemoryBundleStorage();
  readonly #dbName: string;
  readonly #storeName = "assets";
  #dbPromise: Promise<IDBDatabase | null> | undefined;
  constructor(dbName = "pakka-gui-bundles-v1") {
    this.#dbName = dbName;
  }
  #open(): Promise<IDBDatabase | null> {
    if (this.#dbPromise) return this.#dbPromise;
    const factory = typeof globalThis !== "undefined" ? globalThis.indexedDB : undefined;
    if (!factory) {
      this.#dbPromise = Promise.resolve(null);
      return this.#dbPromise;
    }
    this.#dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = factory.open(this.#dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(this.#storeName)) {
            db.createObjectStore(this.#storeName);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.#dbPromise;
  }
  async get(hash: string): Promise<Uint8Array<ArrayBuffer> | undefined> {
    const hit = await this.#memory.get(hash);
    if (hit) return hit;
    const db = await this.#open();
    if (!db) return undefined;
    return new Promise<Uint8Array<ArrayBuffer> | undefined>((resolve) => {
      try {
        const tx = db.transaction(this.#storeName, "readonly");
        const req = tx.objectStore(this.#storeName).get(hash);
        req.onsuccess = () => {
          const val = req.result;
          if (val instanceof Uint8Array) {
            const copy = new Uint8Array(val.byteLength);
            copy.set(val);
            void this.#memory.put(hash, copy);
            resolve(copy);
            return;
          }
          if (val instanceof ArrayBuffer) {
            const copy = new Uint8Array(val.byteLength);
            copy.set(new Uint8Array(val));
            void this.#memory.put(hash, copy);
            resolve(copy);
            return;
          }
          resolve(undefined);
        };
        req.onerror = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
  }
  async put(hash: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    await this.#memory.put(hash, bytes);
    const db = await this.#open();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(this.#storeName, "readwrite");
        tx.objectStore(this.#storeName).put(bytes.slice(), hash);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}
export type AssetSource = (publicPath: string, byteLimit?: number) => Promise<Response>;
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
interface ModulePatch {
  start: number;
  end: number;
  dynamic: boolean;
  dep: string;
}
interface StylePatch {
  start: number;
  end: number;
  isUrlToken: boolean;
  dep: string;
  fragment: string | undefined;
}
type ParsedAsset =
  | {
      kind: "module";
      asset: GuiModpackAsset;
      source: string;
      deps: string[];
      patches: ModulePatch[];
    }
  | {
      kind: "style";
      asset: GuiModpackAsset;
      source: string;
      deps: string[];
      patches: StylePatch[];
    }
  | {
      kind: "raw";
      asset: GuiModpackAsset;
      bytes: Uint8Array<ArrayBuffer>;
      deps: readonly string[];
    };

function parseModule(source: string, path: string): { deps: string[]; patches: ModulePatch[] } {
  const [imports] = parse(source, path);
  const deps: string[] = [];
  const patches: ModulePatch[] = [];
  for (const token of imports) {
    if (token.d === -2) continue;
    const spec = token.n;
    if (spec === undefined) throw new FleetError("computed-import");
    if (bareImport.test(spec)) continue;
    const dep = resolveImport(path, spec);
    deps.push(dep);
    patches.push({ start: token.s, end: token.e, dynamic: token.d >= 0, dep });
  }
  return { deps, patches };
}
function applyModulePatches(
  source: string,
  patches: readonly ModulePatch[],
  urlOf: (dep: string) => string,
) {
  let result = "",
    pos = 0;
  for (const patch of patches) {
    const url = checkedBlobUrl(urlOf(patch.dep));
    result += source.slice(pos, patch.start) + (patch.dynamic ? JSON.stringify(url) : url);
    pos = patch.end;
  }
  return result + source.slice(pos);
}
function checkedBlobUrl(url: string) {
  if (!/^blob:[^\s'"\\]+$/u.test(url)) throw new FleetError("invalid-blob-import-url");
  return url;
}

function parseStyleReference(
  spec: string,
  path: string,
): { dep: string; fragment: string | undefined } | undefined {
  if (!spec || spec.startsWith("#")) return;
  if (/^(?:[a-z][a-z\d+.-]*:|\/)/iu.test(spec)) throw new FleetError("external-asset-reference");
  const [file] = spec.split(/[?#]/u, 1);
  if (!file) throw new FleetError("invalid-import");
  const dep = resolveImport(path, `./${file}`);
  const hash = spec.indexOf("#");
  return { dep, fragment: hash >= 0 ? spec.slice(hash) : undefined };
}
function parseStyle(source: string, path: string): { deps: string[]; patches: StylePatch[] } {
  const stream = tokenizer({ css: source });
  let expectsString = false;
  const deps: string[] = [];
  const patches: StylePatch[] = [];
  while (!stream.endOfFile()) {
    const token = stream.nextToken();
    const type = token[0];
    if (type === TokenType.Whitespace || type === TokenType.Comment) continue;
    if (type === TokenType.URL || (expectsString && type === TokenType.String)) {
      const ref = parseStyleReference(token[4].value, path);
      if (ref !== undefined) {
        deps.push(ref.dep);
        patches.push({
          start: token[2],
          end: token[3] + 1,
          isUrlToken: type === TokenType.URL,
          dep: ref.dep,
          fragment: ref.fragment,
        });
      }
    }
    expectsString =
      (type === TokenType.AtKeyword && token[4].value.toLowerCase() === "import") ||
      (type === TokenType.Function && token[4].value.toLowerCase() === "url");
  }
  return { deps, patches };
}
function applyStylePatches(
  source: string,
  patches: readonly StylePatch[],
  urlOf: (dep: string) => string,
) {
  let result = "",
    pos = 0;
  for (const patch of patches) {
    const blob = checkedBlobUrl(urlOf(patch.dep));
    // The manifest fixes the representation by hash; preserve any intra-asset fragment.
    const url = new URL(blob);
    if (patch.fragment !== undefined) url.hash = patch.fragment;
    const quoted = JSON.stringify(url.href);
    result += source.slice(pos, patch.start) + (patch.isUrlToken ? `url(${quoted})` : quoted);
    pos = patch.end;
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
    const bytes =
      cached?.slice() ?? (await readBytes(await source(asset.path, asset.bytes), asset.bytes));
    if ((await sha256Hex(bytes, this.#subtle)) !== asset.sha256)
      throw new FleetError("hash-mismatch");
    if (bytes.byteLength !== asset.bytes) throw new FleetError("size-mismatch");
    if (!cached) await this.#storage.put(asset.sha256, bytes.slice());
    return bytes;
  }
  async materialize(facet: GuiModpackWebUiFacet, source: AssetSource, host: BlobMaterializer) {
    const assets = new Map(facet.assets.map((a) => [a.path, a]));
    const roots = [facet.entryAsset, ...facet.styleAssets];
    const parsed = new Map<string, ParsedAsset>();
    const discovered = new Set<string>();
    const tasks: Promise<void>[] = [];
    let hasError = false;
    let firstError: unknown;

    // Phase 1: Parallel load + parse of reachable assets only.
    // Tasks enqueue child discoveries without awaiting them, so cross-root cycles
    // cannot deadlock and zero Blob URLs are created before the full graph is verified.
    const discover = (path: string) => {
      if (discovered.has(path)) return;
      discovered.add(path);
      tasks.push(
        (async () => {
          try {
            const asset = assets.get(path);
            if (!asset) throw new FleetError("missing-import");
            const bytes = await this.load(asset, source);
            let node: ParsedAsset;
            if (/\.(?:m?js)$/iu.test(path) || /javascript|ecmascript/iu.test(asset.contentType)) {
              const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
              const { deps, patches } = parseModule(text, path);
              node = { kind: "module", asset, source: text, deps, patches };
            } else if (/\.css$/iu.test(path) || /^text\/css\s*(?:;|$)/iu.test(asset.contentType)) {
              const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
              const { deps, patches } = parseStyle(text, path);
              node = { kind: "style", asset, source: text, deps, patches };
            } else {
              node = { kind: "raw", asset, bytes, deps: [] };
            }
            parsed.set(path, node);
            if (hasError) return;
            for (const dep of node.deps) discover(dep);
          } catch (error) {
            if (!hasError) {
              hasError = true;
              firstError = error;
            }
          }
        })(),
      );
    };

    for (const root of roots) discover(root);
    let drained = 0;
    while (drained < tasks.length) {
      const batch = tasks.slice(drained);
      drained = tasks.length;
      await Promise.all(batch);
    }
    if (hasError) throw firstError;

    // Phase 2: Deterministic 3-color DFS cycle detection + topological post-order.
    const state = new Map<string, 1 | 2>();
    const order: string[] = [];
    const visit = (path: string) => {
      const mark = state.get(path);
      if (mark === 1) throw new FleetError("cyclic-import");
      if (mark === 2) return;
      state.set(path, 1);
      const node = parsed.get(path);
      if (!node) throw new FleetError("missing-import");
      for (const dep of node.deps) visit(dep);
      state.set(path, 2);
      order.push(path);
    };
    for (const root of roots) visit(root);

    // Phase 3: Bottom-up Blob URL publication with atomic rollback on any host error.
    const urls = new Map<string, string>();
    const dispose = () => {
      for (const url of urls.values()) host.revoke(url);
      urls.clear();
    };
    const urlOf = (dep: string) => {
      const url = urls.get(dep);
      if (!url) throw new FleetError("missing-import");
      return url;
    };
    try {
      const encoder = new TextEncoder();
      for (const path of order) {
        const node = parsed.get(path)!;
        let bytes: Uint8Array<ArrayBuffer>;
        if (node.kind === "module") {
          bytes = encoder.encode(applyModulePatches(node.source, node.patches, urlOf));
        } else if (node.kind === "style") {
          bytes = encoder.encode(applyStylePatches(node.source, node.patches, urlOf));
        } else {
          bytes = node.bytes;
        }
        urls.set(path, host.create(bytes, node.asset.contentType));
      }
      return {
        entryUrl: urlOf(facet.entryAsset),
        styleUrls: facet.styleAssets.map((path) => urlOf(path)),
        dispose,
      };
    } catch (error) {
      dispose();
      throw error;
    }
  }
}
