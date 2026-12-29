import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import test from "node:test";

const dist = new URL("../dist/", import.meta.url);
test("standalone page and both SDK names resolve to shipped assets", async () => {
  const html = await readFile(new URL("index.html", dist), "utf8");
  const { imports } = JSON.parse(html.match(/<script type="importmap">([^<]*)<\/script>/)[1]);
  for (const suffix of ["", "/react", "/icons"]) {
    assert.ok(imports["@pakka/gui-sdk" + suffix]);
    assert.equal(imports["@pakka/webui-sdk" + suffix], imports["@pakka/gui-sdk" + suffix]);
  }
  for (const name of ["react", "react-dom/client", "@astryxdesign/core", "@stylexjs/stylex"]) {
    assert.ok(imports[name], name);
  }
  const urls = [
    ...Object.values(imports),
    ...Array.from(html.matchAll(/(?:src|href)="([^"]+)"/g), (m) => m[1]),
  ];
  for (const path of new Set(urls)) {
    assert.match(path, /^\.\/assets\//);
    assert.ok((await stat(new URL(path, dist))).isFile(), path);
  }
  assert.ok((await stat(new URL("notification-worker.js", dist))).isFile());
});

test("model settings ship the local technical font with its license", async () => {
  const dir = new URL("assets/app/", dist);
  const style = (await readdir(dir)).find((name) => name.endsWith(".css"));
  const css = await readFile(new URL(style, dir), "utf8");
  const font = css.match(/url\(["']?([^"')]*MapleMono-CN-Regular-[\w-]+\.woff2)/)?.[1];
  assert.ok(font?.startsWith("./assets/"));
  for (const [url, source] of [
    [font, "MapleMono-CN-Regular.woff2"],
    ["licenses/MapleMono-CN-OFL.txt", "LICENSE.txt"],
  ]) {
    assert.ok(
      (await readFile(new URL(url, dir))).equals(
        await readFile(new URL("../src/assets/maple-mono/" + source, dist)),
      ),
      source,
    );
  }
});

test("math layout ships its fonts locally and loads the renderer separately", async () => {
  const dir = new URL("assets/app/", dist);
  const main = (await readdir(dir)).find((name) => /^main-.*\.css$/.test(name));
  const css = await readFile(new URL(main, dir), "utf8");
  const fonts = [...css.matchAll(/url\(["']?([^"')]*KaTeX_[^"')]+)/g)].map((m) => m[1]);
  assert.ok(fonts.some((font) => font.includes("KaTeX_Main-Regular")));
  for (const font of fonts) {
    assert.match(font, /^\.\/assets\/KaTeX_[\w-]+\.woff2$/);
    assert.ok((await stat(new URL(font, dir))).isFile());
  }
  assert.ok((await readdir(new URL("chunks/", dir))).some((name) => /^katex-.*\.js$/.test(name)));
  assert.ok((await readdir(new URL("licenses/", dir))).some((name) => name.startsWith("katex-")));
});

test("Tauri permits shared styles, blob modules and IPC within the restricted policy", async () => {
  const config = JSON.parse(
    await readFile(new URL("../../tauri/src-tauri/tauri.conf.json", import.meta.url)),
  );
  const hashes = JSON.parse(await readFile(new URL("runtime-style-hashes.json", import.meta.url)));
  assert.equal(config.build.frontendDist, "../../gui/dist");
  const csp = Object.fromEntries(
    config.app.security.csp.split(";").map((s) => {
      const [name, ...sources] = s.trim().split(/\s+/);
      return [name, sources];
    }),
  );
  for (const name of ["script-src", "style-src"]) {
    for (const source of ["'self'", "blob:"]) assert.ok(csp[name].includes(source));
  }
  for (const { sha256 } of hashes) {
    assert.ok(
      csp["style-src"].includes("'sha256-" + Buffer.from(sha256, "hex").toString("base64") + "'"),
    );
  }
  for (const source of ["'self'", "ipc:", "http://ipc.localhost"])
    assert.ok(csp["connect-src"].includes(source));
  for (const name of ["object-src", "frame-src", "base-uri"])
    assert.deepEqual(csp[name], ["'none'"]);
});

test("the native acceptance driver is opt-in and absent from shipping inputs", async () => {
  const root = new URL("../../../", import.meta.url);
  const read = (file) => readFile(new URL(file, root), "utf8");
  const manifest = await read("apps/tauri/src-tauri/Cargo.toml");
  const lib = await read("apps/tauri/src-tauri/src/lib.rs");
  assert.match(manifest, /^dev-driver\s*=/m);
  assert.doesNotMatch(manifest, /^default\s*=\s*\[[^\]]*dev-driver/m);
  assert.match(
    lib,
    /#\[cfg\(all\(not\(debug_assertions\), feature = "dev-driver"\)\)\]\s*compile_error!/,
  );
  const config = JSON.parse(await read("apps/tauri/src-tauri/tauri.conf.json"));
  assert.equal(config.build.frontendDist, "../../gui/dist");
  const scripts = JSON.parse(await read("package.json")).scripts;
  for (const [name, script] of Object.entries(scripts)) {
    if (name.startsWith("tauri:")) assert.doesNotMatch(script, /dev-driver|pakka-gui-ctl/);
  }
  for (const name of ["tauri.conf.json", "permissions/host.toml", "capabilities/main.json"]) {
    assert.doesNotMatch(await read("apps/tauri/src-tauri/" + name), /dev[_-]driver|pakka-gui-ctl/);
  }
  for (const path of await readdir(dist, { recursive: true })) {
    assert.doesNotMatch(path, /dev-driver|pakka-gui-ctl/);
    if (/\.(?:html|js|mjs)$/.test(path)) {
      assert.doesNotMatch(
        await readFile(new URL(path.replaceAll("\\", "/"), dist), "utf8"),
        /__PAKKA_TEST__|PAKKA_GUI_DEV_DRIVER/,
      );
    }
  }
});
