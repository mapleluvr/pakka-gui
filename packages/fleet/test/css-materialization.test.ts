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
