import test from "node:test";
import assert from "node:assert/strict";
import * as f from "@pakka/gui-fleet";
import { asset, entry, manifest, server, secret, identity } from "./fixtures.ts";

test("negotiates each facet independently, reports core version mismatch separately", () => {
  const e = entry(),
    m = f.decodeGuiModpackManifest(
      manifest([
        e,
        { ...entry(99), id: "future" },
        { ...e, id: "headless", facets: { ...e.facets, webui: null } },
        { ...e, id: "off", enabled: false },
        {
          ...e,
          id: "runtime",
          facets: { ...e.facets, webui: { ...e.facets.webui, runtime: "other" } },
        },
      ]),
    );
  const n = new f.ModpackNegotiator();
  const result = n.negotiate(m, identity().ping().protocol);
  assert.equal(result.core.version, 3);
  assert.deepEqual(
    result.extensions.map((x) => x.verdict),
    ["compatible", "degraded-ui-unsupported", "server-only", "disabled", "degraded-ui-unsupported"],
  );
  assert.deepEqual(result.extensions[1]?.reason, { code: "unsupported-ui-api", required: 99 });
  assert.equal(
    n.negotiate(m, { ...identity().ping().protocol, pocketVersion: 5, pocketMin: 5, pocketMax: 5 })
      .core.reason,
    "unsupported-pocket-range",
  );
});
test("only a ready enabled UI requires pinned entry and style assets", () => {
  const e = entry(),
    facets = { ...e.facets, webui: { ...e.facets.webui, styleAssets: ["style.css"], assets: [] } };
  const doc = f.decodeGuiModpackManifest(
    manifest([
      e,
      { ...e, id: "off", enabled: false, state: "disabled", facets },
      { ...e, id: "starting", state: "loading", facets },
      { ...e, id: "unknown", state: "unknown", facets },
    ]),
  );
  assert.deepEqual(
    new f.ModpackNegotiator()
      .negotiate(doc, identity().ping().protocol)
      .extensions.map((e) => e.verdict),
    ["compatible", "disabled", "not-ready", "not-ready"],
  );
  assert.throws(() => f.decodeGuiModpackManifest(manifest([{ ...e, facets }])), /asset references/);
});
test("two authenticated nodes share one concurrent download, bad digest never cached or returned", async (t) => {
  const data = "export default 123",
    item = asset("entry.js", data),
    store = new f.ContentAddressedBundleStore(new f.MemoryBundleStorage());
  let downloads = 0;
  const source = async () => {
    const token = secret(),
      id = identity();
    const endpoint = await server(t, (req, res) => {
      if (req.url === "/pakka-webui/ping") {
        res.end(JSON.stringify(id.ping()));
        return;
      }
      assert.equal(req.url, "/pakka-webui/extensions/assets/example/webui/g1/app/entry.js");
      assert.equal(req.headers.authorization, `Bearer ${token}`);
      downloads++;
      setTimeout(() => res.end(data), 15);
    });
    const r = new f.EndpointRegistry();
    r.register({ ...id, alias: "node", endpoints: [endpoint] });
    const vault = new f.MemoryTokenVault();
    await vault.storeToken(id.nodeId, token, Date.now() + 60000, id.fingerprint, "owner");
    const manager = new f.FleetConnectionManager(r, vault);
    await manager.connect(id.nodeId);
    return manager.assetSource(id.nodeId, "example", "g1");
  };
  const a = await source(),
    b = await source();
  const [first, second] = await Promise.all([store.load(item, a), store.load(item, b)]);
  assert.equal(downloads, 1);
  first.fill(0);
  assert.equal(new TextDecoder().decode(second), data);
  await store.load(item, b);
  assert.equal(downloads, 1);
  const other = { ...item, sha256: "0".repeat(64) };
  for (let i = 0; i < 2; i++) await assert.rejects(store.load(other, b), { code: "hash-mismatch" });
  assert.equal(downloads, 3);
});
test("materializes verified module graph in dependency order, preserves bare imports/comments and owns URL lifetime", async () => {
  const files = new Map([
    [
      "dist/main.js",
      `/* import './fake.js' */ import React from 'react';import '@pakka/webui-sdk/react';export {x} from '../lib/dep.js';export const later=()=>import('../lib/dep.js');`,
    ],
    ["lib/dep.js", "export const x=5"],
  ]);
  const assets = [...files].map(([path, s]) => asset(path, s));
  const facet = { ...entry().facets.webui, entryAsset: "dist/main.js", assets };
  const created: string[] = [],
    revoked: string[] = [];
  const store = new f.ContentAddressedBundleStore(new f.MemoryBundleStorage());
  const module = await store.materialize(
    facet,
    (path) => Promise.resolve(new Response(files.get(path))),
    {
      create(bytes) {
        created.push(new TextDecoder().decode(bytes));
        return `blob:test/${created.length}`;
      },
      revoke(url) {
        revoked.push(url);
      },
    },
  );
  assert.equal(module.entryUrl, "blob:test/2");
  assert.match(created[1]!, /from 'react'/);
  assert.match(created[1]!, /import '\.\/fake\.js'/);
  assert.equal(created[1]!.match(/blob:test\/1/g)?.length, 2);
  module.dispose();
  module.dispose();
  assert.deepEqual(revoked.sort(), ["blob:test/1", "blob:test/2"]);
  for (const s of [
    "import '../../escape.js'",
    "import './missing.js'",
    "import 'https://untrusted/module.js'",
    "import './main.js'",
    "import(globalThis.path)",
  ]) {
    files.set("dist/main.js", s);
    const fail = { ...facet, assets: [asset("dist/main.js", s)] };
    await assert.rejects(
      store.materialize(fail, (path) => Promise.resolve(new Response(files.get(path))), {
        create() {
          throw Error("unexpected create");
        },
        revoke() {},
      }),
      /import|cycle/i,
    );
  }
});
