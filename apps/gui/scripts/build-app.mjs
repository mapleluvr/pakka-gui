import { build } from "esbuild";
import { mathFonts } from "./math-fonts.mjs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));

/** Build the application over the independently built shared runtime. */
export async function buildApplication() {
  const outdir = join(root, "dist");
  const assets = join(outdir, "assets/app");
  const manifest = JSON.parse(
    await readFile(join(outdir, "assets/runtime/asset-manifest.json"), "utf8"),
  );
  await rm(assets, { recursive: true, force: true });
  const result = await build({
    absWorkingDir: root,
    entryPoints: ["src/app/main.tsx"],
    outdir: assets,
    entryNames: "[name]-[hash]",
    chunkNames: "chunks/[name]-[hash]",
    assetNames: "assets/[name]-[hash]",
    loader: { ".svg": "file", ".woff2": "file" },
    bundle: true,
    plugins: [mathFonts],
    splitting: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    jsxDev: false,
    minify: true,
    metafile: true,
    legalComments: "eof",
    define: { "process.env.NODE_ENV": '"production"' },
    // Bundle optional SDK helpers; a package external also matches all subpaths.
    alias: {
      "@pakka/gui-sdk/receiver": fileURLToPath(import.meta.resolve("@pakka/gui-sdk/receiver")),
    },
    external: Object.keys(manifest.imports),
  });
  const worker = await build({
    absWorkingDir: root,
    entryPoints: ["src/integrations/pakka/notification-worker.ts"],
    outfile: join(outdir, "notification-worker.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    metafile: true,
    legalComments: "eof",
  });
  const inputs = { ...result.metafile.inputs, ...worker.metafile.inputs };
  const unexpected = Object.keys(inputs).filter((path) =>
    /node_modules\/(?:react(?:-dom)?|@astryxdesign|@stylexjs)\//.test(path.replaceAll("\\", "/")),
  );
  if (unexpected.length) throw new Error("Application bundled a second shared UI runtime");
  const outputs = Object.entries(result.metafile.outputs);
  const url = (path) => `./${relative(outdir, resolve(root, path)).replaceAll("\\", "/")}`;
  const main = outputs.find(
    ([path, meta]) => meta.entryPoint === "src/app/main.tsx" && path.endsWith(".js"),
  );
  if (!main || !main[1].cssBundle) throw new Error("Application entry or stylesheet missing");
  // Ship notices for the actual bundled dependency closure, including Markdown's transitive packages.
  const dependencies = [
    ...new Set(
      Object.keys(inputs).flatMap((path) => {
        const packagePath = path
          .replaceAll("\\", "/")
          .match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
        return packagePath ? [packagePath] : [];
      }),
    ),
  ].sort();
  for (const directory of dependencies) {
    const absolute = resolve(root, directory);
    let metadata;
    try {
      metadata = JSON.parse(await readFile(join(absolute, "package.json"), "utf8"));
      if (typeof metadata?.name !== "string" || typeof metadata?.version !== "string")
        throw new Error("Package name/version missing");
    } catch (cause) {
      throw new Error(`Cannot read bundled dependency metadata: ${directory}`, {
        cause,
      });
    }
    if (metadata.name.startsWith("@pakka/")) continue;
    const names = (await readdir(absolute))
      .filter((name) => /^licen[sc]e(?:[._-].*)?$/i.test(name))
      .sort();
    if (!names.length) throw Error(`Missing bundled dependency license: ${metadata.name}`);
    for (const name of names) {
      const bytes = await readFile(join(absolute, name));
      const filename =
        metadata.name.replaceAll("@", "").replaceAll("/", "-") +
        "-" +
        metadata.version +
        "-" +
        name +
        ".txt";
      await mkdir(join(assets, "licenses"), { recursive: true });
      await writeFile(join(assets, "licenses", filename), bytes);
    }
  }
  await mkdir(join(assets, "licenses"), { recursive: true });
  await writeFile(
    join(assets, "licenses/MapleMono-CN-OFL.txt"),
    await readFile(join(root, "src/assets/maple-mono/LICENSE.txt")),
  );
  const styles = [...manifest.styles, url(main[1].cssBundle)];
  const imports = JSON.stringify({ imports: manifest.imports }).replaceAll("<", "\\u003c");
  // Preload only the exact transitive static graph of runtime-boot (never unused runtime-extras chunks).
  const bootRuntimeUrls = [];
  const bootEntry = (manifest.files ?? []).find(
    (file) => typeof file?.path === "string" && file.path.startsWith("modules/runtime-boot-"),
  );
  if (bootEntry?.path) {
    const runtimeModulesDir = join(outdir, "assets/runtime/modules");
    const visitedRuntime = new Set();
    const queue = [bootEntry.path.slice("modules/".length)];
    while (queue.length) {
      const name = queue.shift();
      if (!name || visitedRuntime.has(name)) continue;
      visitedRuntime.add(name);
      bootRuntimeUrls.push(`./assets/runtime/modules/${name}`);
      const code = await readFile(join(runtimeModulesDir, name), "utf8");
      for (const match of code.matchAll(/from\s*["']\.\/([^"']+)["']/g)) {
        queue.push(match[1]);
      }
    }
  }
  const visitedAppOutputs = new Set();
  const staticAppChunks = [];
  const staticBareImports = new Set();
  const collectStaticImports = (outputKey) => {
    if (visitedAppOutputs.has(outputKey)) return;
    visitedAppOutputs.add(outputKey);
    const meta = result.metafile.outputs[outputKey];
    if (!meta) return;
    for (const imp of meta.imports) {
      if (imp.kind !== "import-statement") continue;
      if (imp.external) {
        const mapped = manifest.imports[imp.path];
        if (typeof mapped === "string") staticBareImports.add(mapped);
      } else if (imp.path.endsWith(".js")) {
        staticAppChunks.push(url(imp.path));
        collectStaticImports(imp.path);
      }
    }
  };
  collectStaticImports(main[0]);
  const preloads = [...new Set([...bootRuntimeUrls, ...staticAppChunks, ...staticBareImports])];
  const icons = ["pakka-logo.svg", "pakka-logo-dark.svg"]
    .map((name, index) => {
      const file = outputs.find(
        ([path, meta]) => path.endsWith(".svg") && Object.hasOwn(meta.inputs, `src/assets/${name}`),
      );
      if (!file) throw new Error(`Missing brand asset: ${name}`);
      const mode = index === 0 ? "light" : "dark";
      return `<link rel="icon" type="image/svg+xml" data-brand-icon="${mode}" media="(prefers-color-scheme: ${mode})" href="${url(file[0])}">`;
    })
    .join("\n");
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#f8f9fb"><title>Pakka</title>${icons}
${styles.map((url) => `<link rel="stylesheet" href="${url}">`).join("\n")}
<script type="importmap">${imports}</script>
${preloads.map((href) => `<link rel="modulepreload" href="${href}">`).join("\n")}
<script type="module" src="${url(main[0])}"></script></head>
<body><div id="app"></div><noscript>Pakka 需要启用 JavaScript 才能使用。</noscript></body></html>\n`;
  await writeFile(join(outdir, "index.html"), html);
  console.log(`Application built: ${outdir}`);
  return outdir;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await buildApplication();
