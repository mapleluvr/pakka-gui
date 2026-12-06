import test from "node:test";
import assert from "node:assert/strict";
import * as f from "@pakka/gui-fleet";
import { asset, entry } from "./fixtures.ts";

const main = `/* url(missing) */ @import "./base.css" layer(theme); b:before{content:"url(fake)"} b{mask:url(#local)}`;
const base = `@import url('nested/colors.css') screen; .icon{mask:url(../icon.svg#shape)}`;
function graph(corrupt?: string, css = main) {
  const files = new Map([
    ["entry.js", "export default 1"],
    ["style/main.css", css],
    ["style/base.css", base],
    ["style/nested/colors.css", "b{color:teal}"],
    ["icon.svg", "<svg/>"],
  ]);
  const blobs = new Map<string, string>();
  const assets = [...files].map(([path, value]) => ({
    ...asset(path, value),
    contentType: path.endsWith(".css")
      ? "text/css"
      : path.endsWith(".svg")
        ? "image/svg+xml"
        : "text/javascript",
  }));
  const facet = {
    ...entry().facets.webui,
    entryAsset: "entry.js",
    styleAssets: ["style/main.css"],
    assets,
  };
  const mounted = new f.ContentAddressedBundleStore(new f.MemoryBundleStorage()).materialize(
    facet,
    async (path) =>
      new Response(path === corrupt ? "x".repeat(files.get(path)!.length) : files.get(path)),
    {
      create(bytes) {
        const url = `blob:test/${blobs.size}`;
        blobs.set(url, new TextDecoder().decode(bytes));
        return url;
      },
      revoke(url) {
        blobs.delete(url);
      },
    },
  );
  return { blobs, mounted };
}

test("CSS import and url tokens resolve recursively under their own manifest directory", async () => {
  const { blobs, mounted } = graph(),
    sheet = await mounted;
  const outer = blobs.get(sheet.styleUrls[0]!)!;
  function referenced(source: string) {
    return [...source.matchAll(/blob:test\/\d+/g)].map(([url]) => blobs.get(url));
  }
  const [inner] = referenced(outer);
  assert.ok(inner);
  assert.deepEqual(referenced(inner), ["b{color:teal}", "<svg/>"]);
  assert.match(outer, /layer\(theme\)/);
  assert.match(outer, /\/\* url\(missing\) \*\//);
  assert.match(outer, /content:"url\(fake\)"/);
  assert.ok(outer.includes("url(#local)"));
  assert.match(inner, /blob:test\/\d+#shape/);
  sheet.dispose();
  assert.equal(blobs.size, 0);
});
for (const ref of [
  "http://host/x",
  "https://host/x",
  "//host/x",
  "data:text/css,test",
  "blob:test/1",
  "/root.css",
]) {
  test(`CSS rejects unpinned reference ${ref}`, async () => {
    for (const css of [`@import "${ref}";`, `b{mask:url(${ref})}`, `b{mask:url("${ref}")}`]) {
      const { blobs, mounted } = graph(undefined, css);
      await assert.rejects(mounted, { code: "external-asset-reference" });
      assert.equal(blobs.size, 0);
    }
  });
}
for (const path of ["style/nested/colors.css", "icon.svg"])
  test(`digest mismatch in nested CSS dependency ${path} aborts materialization`, async () => {
    const { blobs, mounted } = graph(path);
    await assert.rejects(mounted, { code: "hash-mismatch" });
    assert.equal(blobs.size, 0);
  });

function customGraph(
  files: Record<string, string>,
  styleAssets: string[],
  options?: {
    delaysMs?: Record<string, number>;
    failPaths?: Set<string>;
    failCreateAt?: number;
  },
) {
  const blobs = new Map<string, string>();
  let createdCount = 0;
  const assets = Object.entries(files).map(([path, value]) => ({
    ...asset(path, value),
    contentType: path.endsWith(".css")
      ? "text/css"
      : path.endsWith(".svg")
        ? "image/svg+xml"
        : "text/javascript",
  }));
  const facet = {
    ...entry().facets.webui,
    entryAsset: "entry.js",
    styleAssets,
    assets,
  };
  const store = new f.ContentAddressedBundleStore(new f.MemoryBundleStorage());
  const mounted = store.materialize(
    facet,
    async (path) => {
      const delay = options?.delaysMs?.[path] ?? 0;
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      if (options?.failPaths?.has(path)) {
        return new Response("x".repeat(files[path]!.length));
      }
      return new Response(files[path]);
    },
    {
      create(bytes) {
        createdCount++;
        if (options?.failCreateAt === createdCount) throw new Error("blob-create-failed");
        const url = `blob:test/${createdCount}`;
        blobs.set(url, new TextDecoder().decode(bytes));
        return url;
      },
      revoke(url) {
        blobs.delete(url);
      },
    },
  );
  return { blobs, mounted, getCreatedCount: () => createdCount };
}

test("parallel roots sharing diamond CSS and asset dependencies succeed and deduplicate Blob URLs", async () => {
  const { blobs, mounted, getCreatedCount } = customGraph(
    {
      "entry.js": "export default 1;",
      "a.css": `@import "./shared.css"; .a{color:red}`,
      "b.css": `@import "./shared.css"; .b{mask:url(./icon.svg)}`,
      "shared.css": `.s{mask:url(./icon.svg)}`,
      "icon.svg": "<svg/>",
    },
    ["a.css", "b.css"],
    { delaysMs: { "entry.js": 5, "a.css": 5, "b.css": 5, "shared.css": 15, "icon.svg": 10 } },
  );
  const sheet = await mounted;
  assert.equal(getCreatedCount(), 5);
  assert.equal(blobs.size, 5);
  const aCss = blobs.get(sheet.styleUrls[0]!)!;
  const bCss = blobs.get(sheet.styleUrls[1]!)!;
  const aShared = aCss.match(/blob:test\/\d+/)?.[0];
  const bShared = bCss.match(/blob:test\/\d+/)?.[0];
  assert.ok(aShared);
  assert.equal(
    aShared,
    bShared,
    "both stylesheets should reference the exact same shared.css Blob URL",
  );
  sheet.dispose();
  assert.equal(blobs.size, 0);
});

test("single-root CSS cycle rejects with cyclic-import and leaves zero Blob URLs", async () => {
  const { blobs, mounted, getCreatedCount } = customGraph(
    {
      "entry.js": "export default 1;",
      "a.css": `@import "./b.css";`,
      "b.css": `@import "./a.css";`,
    },
    ["a.css"],
    { delaysMs: { "entry.js": 5, "a.css": 5, "b.css": 5 } },
  );
  await assert.rejects(mounted, { code: "cyclic-import" });
  assert.equal(getCreatedCount(), 0);
  assert.equal(blobs.size, 0);
});

test("two concurrent roots mutually depending reject with cyclic-import without deadlocking", async () => {
  const { blobs, mounted, getCreatedCount } = customGraph(
    {
      "entry.js": "export default 1;",
      "a.css": `@import "./b.css";`,
      "b.css": `@import "./a.css";`,
    },
    ["a.css", "b.css"],
    { delaysMs: { "entry.js": 5, "a.css": 10, "b.css": 10 } },
  );
  await assert.rejects(mounted, { code: "cyclic-import" });
  assert.equal(getCreatedCount(), 0);
  assert.equal(blobs.size, 0);
});

test("early branch failure waits for late sibling to settle and leaks zero Blob URLs", async () => {
  const { blobs, mounted, getCreatedCount } = customGraph(
    {
      "entry.js": "export default 1;",
      "fast-fail.css": `.x{color:red}`,
      "slow-ok.css": `@import "./leaf.css";`,
      "leaf.css": `.leaf{color:blue}`,
    },
    ["fast-fail.css", "slow-ok.css"],
    {
      delaysMs: { "entry.js": 60, "fast-fail.css": 5, "slow-ok.css": 25, "leaf.css": 25 },
      failPaths: new Set(["fast-fail.css"]),
    },
  );
  await assert.rejects(mounted, { code: "hash-mismatch" });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(getCreatedCount(), 0);
  assert.equal(blobs.size, 0);
});

test("blob creation error mid-publication revokes all previously created Blob URLs", async () => {
  const { blobs, mounted } = customGraph(
    {
      "entry.js": "export default 1;",
      "a.css": `@import "./shared.css";`,
      "shared.css": `.s{color:teal}`,
    },
    ["a.css"],
    { failCreateAt: 3 },
  );
  await assert.rejects(mounted, /blob-create-failed/);
  assert.equal(blobs.size, 0);
});
