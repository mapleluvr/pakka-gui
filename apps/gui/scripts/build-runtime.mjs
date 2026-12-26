import { build } from "esbuild";
import { decodeWebUiInlineStyleHashes } from "@pakka/protocol/webui-assets";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const modules = join(root, "../../node_modules");
const outdir = join(root, "dist/assets/runtime");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const readJson = async (path) => {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new Error(`Cannot read build metadata: ${relative(root, path)}`);
  }
};
const packages = [
  "react",
  "react-dom",
  "@astryxdesign/core",
  "@astryxdesign/theme-neutral",
  "@stylexjs/stylex",
  "lucide-react",
];
const metadata = new Map(
  await Promise.all(
    packages.map(async (name) => [name, await readJson(join(modules, name, "package.json"))]),
  ),
);
const sdk = join(root, "../../packages/sdk");
const own = await readJson(join(sdk, "package.json"));
// The allowlist is captured from the pinned public runtime, not generated from
// arbitrary styles observed at application startup. An upstream upgrade needs review.
const stylePolicy = await readJson(join(root, "scripts/runtime-style-hashes.json"));
if (
  !Array.isArray(stylePolicy) ||
  stylePolicy.some((rule) => metadata.get(rule.package)?.version !== rule.version)
)
  throw new Error("Runtime style policy requires review for this package version");
const inlineStyleHashes = decodeWebUiInlineStyleHashes(stylePolicy.map((rule) => rule.sha256));
const entries = new Map();
const bridges = new Map();

// React's CJS entry cannot become a default-only browser module: expose its actual
// named namespace while keeping every consumer on the same bundled module object.
for (const specifier of [
  "react",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "react-dom",
  "react-dom/client",
]) {
  const namespace = await import(specifier);
  const values = namespace.default ?? namespace;
  const names = Object.keys(values).filter(
    (name) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && !["default", "__esModule"].includes(name),
  );
  bridges.set(
    specifier,
    `import value from ${JSON.stringify(specifier)};\nexport default value;\nexport const { ${names.join(", ")} } = value;\n`,
  );
  entries.set(specifier, `shared:${specifier}`);
}
for (const [key, target] of Object.entries(metadata.get("@stylexjs/stylex").exports)) {
  // This public entry contains declarations only in the installed package; it cannot be a browser runtime alias.
  if (key === "./lib/types/StyleXTypes") continue;
  if (typeof target !== "object" || !target.import?.endsWith(".mjs")) continue;
  const specifier = key === "." ? "@stylexjs/stylex" : "@stylexjs/stylex/" + key.slice(2);
  entries.set(specifier, fileURLToPath(import.meta.resolve(specifier)));
}
for (const [suffix, entry] of [
  ["", "index"],
  ["/react", "react"],
  ["/icons", "icons"],
]) {
  entries.set("@pakka/gui-sdk" + suffix, join(sdk, "dist", entry + ".js"));
}

const astryx = metadata.get("@astryxdesign/core");
const astryxRoot = join(modules, "@astryxdesign/core");
const styles = [];
const excluded = [
  {
    specifier: "@stylexjs/stylex/lib/types/StyleXTypes",
    reason: "Type-only declarations; the published import target has no runtime file.",
  },
];
for (const [key, target] of Object.entries(astryx.exports)) {
  const file = typeof target === "string" ? target : target.default;
  const specifier = key === "." ? "@astryxdesign/core" : "@astryxdesign/core/" + key.slice(2);
  if (typeof file !== "string") throw new Error(`No published default for ${specifier}`);
  if (file.endsWith(".css")) {
    styles.push({ specifier, file: join(astryxRoot, file) });
    continue;
  }
  if (!file.endsWith(".js")) {
    excluded.push({
      specifier,
      reason:
        "Not a compiled JavaScript runtime entry; bundle data locally or consume the appropriate asset.",
    });
    continue;
  }
  if (!key.includes("*")) {
    entries.set(specifier, fileURLToPath(import.meta.resolve(specifier)));
    continue;
  }
  // Enumerate the upstream public locale wildcard, not private package modules.
  if ((file.match(/\*/g) ?? []).length !== 1) throw new Error("Unsupported public export pattern");
  const [before, after] = file.split("*");
  const directory = join(astryxRoot, before.slice(0, before.lastIndexOf("/")));
  const prefix = before.slice(before.lastIndexOf("/") + 1);
  for (const name of (await readdir(directory)).sort()) {
    if (!name.startsWith(prefix) || !name.endsWith(after)) continue;
    const match = name.slice(prefix.length, name.length - after.length);
    const expanded = specifier.replace("*", match);
    entries.set(expanded, fileURLToPath(import.meta.resolve(expanded)));
  }
}

// Use the upstream prebuilt theme in production: its static CSS needs no inline
// style exception. Runtime defineTheme() remains an upstream API, not a CSP bypass.
const themeName = "@astryxdesign/theme-neutral";
const themeRoot = join(modules, themeName);
for (const [key, target] of Object.entries(metadata.get(themeName).exports)) {
  const specifier = key === "." ? themeName : themeName + "/" + key.slice(2);
  const file = target.default ?? target.import?.default ?? target.import;
  if (key === "./fonts.css") {
    excluded.push({
      specifier,
      reason:
        "Optional remote-font stylesheet. Default assets use the upstream-supported system-font fallback; fonts must be delivered as approved same-origin assets.",
    });
  } else if (typeof file === "string" && file.endsWith(".css")) {
    styles.push({ specifier, file: join(themeRoot, file) });
  } else if (typeof file === "string" && /\.(?:js|mjs)$/.test(file)) {
    entries.set(specifier, fileURLToPath(import.meta.resolve(specifier)));
  } else {
    throw new Error(`No browser theme entry: ${specifier}`);
  }
}

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
const keys = [...entries.keys()].sort();
const localeKeys = keys.filter((key) => key.startsWith("@astryxdesign/core/locales/"));
const coreKeys = keys.filter((key) => !key.startsWith("@astryxdesign/core/locales/"));
const cjsBridgePlugin = {
  name: "shared-public-cjs-exports",
  setup(builder) {
    builder.onResolve({ filter: /^shared:/ }, ({ path }) => ({
      path: path.slice(7),
      namespace: "shared",
    }));
    builder.onLoad({ filter: /.*/, namespace: "shared" }, ({ path }) => ({
      contents: bridges.get(path),
      loader: "js",
      resolveDir: root,
    }));
  },
};

// 1) Discover exact ESM export lists for every non-locale runtime specifier without writing micro-chunks.
const corePoints = Object.fromEntries(
  coreKeys.map((key, index) => [`core-${String(index).padStart(3, "0")}`, entries.get(key)]),
);
const probe = await build({
  absWorkingDir: root,
  entryPoints: corePoints,
  outdir,
  entryNames: "probe/[name]",
  bundle: true,
  splitting: true,
  write: false,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: false,
  metafile: true,
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [cjsBridgePlugin],
});
const coreExports = new Map();
for (const [index, key] of coreKeys.entries()) {
  const stem = `probe/core-${String(index).padStart(3, "0")}.js`;
  const output = Object.entries(probe.metafile.outputs).find(([path]) =>
    path.replaceAll("\\", "/").endsWith(stem),
  );
  if (!output) throw new Error(`Missing export analysis for ${key}`);
  coreExports.set(key, output[1].exports);
}

// 2) Partition non-locale runtime specifiers into two tiers built in ONE shared esbuild graph:
//    - runtime-boot: React, ReactDOM, StyleX, SDK, neutral theme, and the few Astryx components used
//      by initial shell/home mount (~400 KB instead of ~2.5 MB).
//    - runtime-extras: all remaining Astryx components, loaded lazily only when a view or plugin imports them.
//    Building both in one `splitting: true` graph yields at most 3 chunks (boot, shared, extras) while
//    preserving 100% singleton React/StyleX/Astryx instances and the exact importmap ABI.
const bootSpecifiers = new Set([
  "react",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "react-dom",
  "react-dom/client",
  "@stylexjs/stylex",
  "@pakka/gui-sdk",
  "@pakka/gui-sdk/react",
  "@pakka/gui-sdk/icons",
  "@astryxdesign/theme-neutral/built",
  "@astryxdesign/core/theme",
  "@astryxdesign/core/Button",
  "@astryxdesign/core/Dialog",
  "@astryxdesign/core/IconButton",
  "@astryxdesign/core/Layout",
  "@astryxdesign/core/Selector",
  "@astryxdesign/core/TextInput",
]);
const bootKeys = coreKeys.filter((key) => bootSpecifiers.has(key));
const extraKeys = coreKeys.filter((key) => !bootSpecifiers.has(key));

const makeVirtualBarrel = (list) =>
  list
    .map((key, index) => `import * as _m${index} from ${JSON.stringify(entries.get(key))};`)
    .join("\n") + `\nexport { ${list.map((_, index) => `_m${index}`).join(", ")} };\n`;

const virtualTiers = new Map([
  ["runtime-boot", makeVirtualBarrel(bootKeys)],
  ...(extraKeys.length ? [["runtime-extras", makeVirtualBarrel(extraKeys)]] : []),
]);

const builtTiers = await build({
  absWorkingDir: root,
  entryPoints: Object.fromEntries([...virtualTiers.keys()].map((name) => [name, `tier:${name}`])),
  outdir,
  entryNames: "modules/[name]-[hash]",
  chunkNames: "modules/runtime-shared-[hash]",
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  sourcemap: false,
  metafile: true,
  legalComments: "eof",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    cjsBridgePlugin,
    {
      name: "runtime-tier-barrels",
      setup(builder) {
        builder.onResolve({ filter: /^tier:/ }, ({ path }) => ({
          path: path.slice(5),
          namespace: "tier",
        }));
        builder.onLoad({ filter: /.*/, namespace: "tier" }, ({ path }) => ({
          contents: virtualTiers.get(path),
          loader: "js",
          resolveDir: root,
        }));
      },
    },
  ],
});

const tierOutputName = (prefix) => {
  const found = Object.keys(builtTiers.metafile.outputs).find((path) =>
    path.replaceAll("\\", "/").includes(`modules/${prefix}-`),
  );
  if (!found) throw new Error(`Missing ${prefix} bundle output`);
  return relative(join(outdir, "modules"), join(root, found)).replaceAll("\\", "/");
};
const bootFileName = tierOutputName("runtime-boot");
const extrasFileName = extraKeys.length ? tierOutputName("runtime-extras") : null;

const reservedWords = new Set([
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "let",
  "new",
  "null",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);
const files = [];
for (const path of Object.keys(builtTiers.metafile.outputs).sort()) {
  const local = join(root, path);
  const bytes = await readFile(local);
  files.push({
    path: relative(outdir, local).replaceAll("\\", "/"),
    sha256: sha256(bytes),
    type: "text/javascript; charset=utf-8",
  });
}

// 3) Emit lightweight 1-line ESM entry shims preserving the exact public importmap ABI.
await mkdir(join(outdir, "modules"), { recursive: true });
async function emitShims(list, targetFileName) {
  for (const [tierIndex, specifier] of list.entries()) {
    const keyIndex = keys.indexOf(specifier);
    const names = coreExports.get(specifier) ?? [];
    const hasDefault = names.includes("default");
    const simple = [];
    const aliased = [];
    for (const name of names) {
      if (name === "default") continue;
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && !reservedWords.has(name)) simple.push(name);
      else aliased.push(name);
    }
    const lines = [`import { _m${tierIndex} as m } from "./${targetFileName}";`];
    if (hasDefault) lines.push("export default m.default;");
    if (simple.length) lines.push(`export const { ${simple.join(", ")} } = m;`);
    for (const [aliasIdx, name] of aliased.entries()) {
      lines.push(
        `const _a${aliasIdx} = m[${JSON.stringify(name)}]; export { _a${aliasIdx} as ${JSON.stringify(name)} };`,
      );
    }
    const code = lines.join("\n") + "\n";
    const digest = sha256(code);
    const relPath = `modules/entry-${String(keyIndex).padStart(3, "0")}-${digest.slice(0, 8).toUpperCase()}.js`;
    await writeFile(join(outdir, relPath), code, "utf8");
    files.push({
      path: relPath,
      sha256: digest,
      type: "text/javascript; charset=utf-8",
    });
  }
}
await emitShims(bootKeys, bootFileName);
if (extrasFileName) await emitShims(extraKeys, extrasFileName);

// 4) Build optional Astryx locale modules separately without splitting so they never bloat initial load.
if (localeKeys.length) {
  const localePoints = Object.fromEntries(
    localeKeys.map((specifier) => [
      `entry-${String(keys.indexOf(specifier)).padStart(3, "0")}`,
      entries.get(specifier),
    ]),
  );
  const builtLocales = await build({
    absWorkingDir: root,
    entryPoints: localePoints,
    outdir,
    entryNames: "modules/[name]-[hash]",
    bundle: true,
    splitting: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    sourcemap: false,
    metafile: true,
    legalComments: "eof",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  for (const path of Object.keys(builtLocales.metafile.outputs).sort()) {
    const local = join(root, path);
    const bytes = await readFile(local);
    const relPath = relative(outdir, local).replaceAll("\\", "/");
    files.push({
      path: relPath,
      sha256: sha256(bytes),
      type: "text/javascript; charset=utf-8",
    });
  }
}
const styleFiles = new Map();
for (const style of styles) {
  const bytes = await readFile(style.file);
  const path = "styles/" + style.specifier.split("/").at(-1);
  await mkdir(dirname(join(outdir, path)), { recursive: true });
  await writeFile(join(outdir, path), bytes);
  files.push({ path, sha256: sha256(bytes), type: "text/css; charset=utf-8" });
  styleFiles.set(style.specifier, path);
}
const upstreamLicenses = await readJson(join(root, "licenses/upstream.json"));
for (const name of packages) {
  const directory = join(modules, name);
  const license = (await readdir(directory)).find((file) =>
    /^licen[sc]e(?:\.txt|\.md)?$/i.test(file),
  );
  const pinned = upstreamLicenses.find(
    (item) => item.package === name && item.version === metadata.get(name).version,
  );
  if (!license && !pinned) throw new Error(`Missing upstream license: ${name}`);
  const bytes = await readFile(
    license ? join(directory, license) : join(root, "licenses", pinned.path),
  );
  if (!license && sha256(bytes) !== pinned.sha256)
    throw new Error(`License identity mismatch: ${name}`);
  const path = "licenses/" + name.replaceAll("/", "-").replaceAll("@", "") + ".txt";
  await mkdir(dirname(join(outdir, path)), { recursive: true });
  await writeFile(join(outdir, path), bytes);
  files.push({
    path,
    sha256: sha256(bytes),
    type: "text/plain; charset=utf-8",
  });
}
files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
const prefix = "./assets/runtime/";
const imports = {};
for (const [index, specifier] of keys.entries()) {
  const stem = `modules/entry-${String(index).padStart(3, "0")}-`;
  const file = files.find((file) => file.path.startsWith(stem));
  if (!file) throw new Error(`Missing browser entry: ${specifier}`);
  imports[specifier] = prefix + file.path;
}
for (const suffix of ["", "/react", "/icons"]) {
  imports["@pakka/webui-sdk" + suffix] = imports["@pakka/gui-sdk" + suffix];
}
const manifest = {
  inlineStyleHashes,
  runtime: {
    id: "react19-astryx0.7.15",
    sdk: own.version,
    packages: Object.fromEntries(packages.map((name) => [name, metadata.get(name).version])),
  },
  imports,
  styles: [
    "@astryxdesign/core/reset.css",
    "@astryxdesign/core/astryx.css",
    "@astryxdesign/theme-neutral/theme.css",
  ].map((specifier) => prefix + styleFiles.get(specifier)),
  files: files.map((file) => ({ ...file, url: prefix + file.path })),
};
const manifestBytes = JSON.stringify(manifest, null, 2) + "\n";
await writeFile(join(outdir, "asset-manifest.json"), manifestBytes);
await writeFile(
  join(outdir, "BUILD.json"),
  JSON.stringify(
    {
      manifestSha256: sha256(manifestBytes),
      sharedExports: Object.keys(imports).length,
      excluded,
      source: "Published package exports; one browser module graph.",
    },
    null,
    2,
  ) + "\n",
);
console.log(
  JSON.stringify({
    directory: outdir,
    manifestSha256: sha256(manifestBytes),
    sharedExports: Object.keys(imports).length,
    files: files.length,
  }),
);
