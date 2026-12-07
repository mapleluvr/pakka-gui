import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prioritizeWindowIcon } from "./windows-icon.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../../..");
const tauriDir = path.join(repoRoot, "apps/tauri");
const srcTauriDir = path.join(tauriDir, "src-tauri");
const iconsDir = path.join(srcTauriDir, "icons");
const logoPath = path.join(repoRoot, "apps/gui/src/assets/pakka-logo.svg");

function syncAndroidIcons() {
  const genResDir = path.join(srcTauriDir, "gen/android/app/src/main/res");
  const generatedAndroidDir = path.join(iconsDir, "android");
  if (!fs.existsSync(genResDir) || !fs.existsSync(generatedAndroidDir)) return;
  fs.cpSync(generatedAndroidDir, genResDir, { recursive: true, force: true });
  const bgXmlPath = path.join(genResDir, "values/ic_launcher_background.xml");
  if (fs.existsSync(bgXmlPath)) {
    fs.writeFileSync(
      bgXmlPath,
      `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#FAFAFA</color>\n</resources>\n`,
    );
  }
  console.log("Synced Android launcher icons into gen/android/app/src/main/res");
}

if (process.argv.includes("--sync-android")) {
  syncAndroidIcons();
  process.exit(0);
}

const logoSvg = fs.readFileSync(logoPath, "utf8");
const innerLogo = logoSvg.replace(/^<svg[^>]*>/s, "").replace(/<\/svg>\s*$/s, "");

// Desktop / Windows / macOS: crisp light Astryx rounded-square tile so the black crystal reads cleanly on both light & dark taskbars
const desktopTileSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <rect x="24" y="24" width="976" height="976" rx="216" ry="216" fill="#FAFAFA" stroke="#D9D9D9" stroke-width="14"/>
  <g transform="translate(112, 112) scale(4.0)">
    ${innerLogo}
  </g>
</svg>`;

// iOS & full-bleed square surfaces: solid #FAFAFA without an inner border (OS applies its own squircle mask)
const fullBleedSquareSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <rect x="0" y="0" width="1024" height="1024" fill="#FAFAFA"/>
  <g transform="translate(112, 112) scale(4.0)">
    ${innerLogo}
  </g>
</svg>`;

// Android legacy round icon: 70% centered inside circle so crystal tips & sparkles stay well inside circular mask
const androidRoundSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <rect x="0" y="0" width="1024" height="1024" fill="#FAFAFA"/>
  <g transform="translate(152, 152) scale(3.6)">
    ${innerLogo}
  </g>
</svg>`;

// Android Adaptive Icon foreground: 61% centered inside 1024x1024 (strictly inside Android's 66% safe zone so zero sparkles clip)
const androidFgSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <g transform="translate(200, 200) scale(3.12)">
    ${innerLogo}
  </g>
</svg>`;

// Android Adaptive Icon solid neutral background
const androidBgSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <rect x="0" y="0" width="1024" height="1024" fill="#FAFAFA"/>
</svg>`;

// Android 13+ Monochrome themed icon: white alpha silhouette inside 66% safe zone
const monoInner = innerLogo
  .replaceAll('fill="#000000"', 'fill="#ffffff"')
  .replaceAll("rgb(217,217,217)", "rgba(255,255,255,0.45)")
  .replaceAll("rgb(204,204,204)", "rgba(255,255,255,0.58)");

const androidMonoSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <g transform="translate(200, 200) scale(3.12)">
    ${monoInner}
  </g>
</svg>`;

function findBrowser() {
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        ]
      : [
          "/usr/bin/google-chrome",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error("Chrome/Edge browser executable required to rasterize SVG brand icons");
  }
  return found;
}

async function renderSvgsToRgbaPngs(entries) {
  const browser = findBrowser();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pakka-icon-chrome-"));
  const port = 19222 + Math.floor(Math.random() * 1000);
  const proc = spawn(
    browser,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  try {
    let target = null;
    for (let i = 0; i < 60; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json`);
        const list = await res.json();
        target = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (target) break;
      } catch {
        /* waiting */
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!target) throw new Error("Failed to connect to headless browser CDP");

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
    });
    let seq = 0;
    const send = (method, params = {}) =>
      new Promise((res, rej) => {
        const id = ++seq;
        const onMsg = (ev) => {
          const msg = JSON.parse(ev.data);
          if (msg.id === id) {
            ws.removeEventListener("message", onMsg);
            if (msg.error) {
              rej(new Error(JSON.stringify(msg.error)));
            } else {
              res(msg.result);
            }
          }
        };
        ws.addEventListener("message", onMsg);
        ws.send(JSON.stringify({ id, method, params }));
      });

    await send("Emulation.setDeviceMetricsOverride", {
      width: 1024,
      height: 1024,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await send("Emulation.setDefaultBackgroundColorOverride", {
      color: { r: 0, g: 0, b: 0, a: 0 },
    });

    for (const { svg, outPath } of entries) {
      const html = `<!doctype html><html><head><style>html,body{margin:0;padding:0;width:1024px;height:1024px;overflow:hidden;background:transparent;}svg{display:block;width:1024px;height:1024px;}</style></head><body>${svg}</body></html>`;
      await send("Page.navigate", {
        url: "data:text/html;charset=utf-8," + encodeURIComponent(html),
      });
      await new Promise((r) => setTimeout(r, 180));
      const { data } = await send("Page.captureScreenshot", {
        format: "png",
        clip: { x: 0, y: 0, width: 1024, height: 1024, scale: 1 },
      });
      fs.writeFileSync(outPath, Buffer.from(data, "base64"));
    }
    ws.close();
  } finally {
    try {
      proc.kill();
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }
}

function runTauriIcon(inputPath, outDir) {
  if (process.platform === "win32") {
    execFileSync("cmd.exe", ["/d", "/s", "/c", "npx", "tauri", "icon", inputPath, "-o", outDir], {
      cwd: tauriDir,
      stdio: "inherit",
    });
  } else {
    execFileSync("npx", ["tauri", "icon", inputPath, "-o", outDir], {
      cwd: tauriDir,
      stdio: "inherit",
    });
  }
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "pakka-icon-src-"));
try {
  const desktopPng = path.join(workDir, "desktop-tile.png");
  const fullBleedPng = path.join(workDir, "full-bleed.png");
  const androidRoundPng = path.join(workDir, "android-round.png");
  const androidFgPng = path.join(workDir, "android-fg.png");
  const androidBgPng = path.join(workDir, "android-bg.png");
  const androidMonoPng = path.join(workDir, "android-mono.png");

  await renderSvgsToRgbaPngs([
    { svg: desktopTileSvg, outPath: desktopPng },
    { svg: fullBleedSquareSvg, outPath: fullBleedPng },
    { svg: androidRoundSvg, outPath: androidRoundPng },
    { svg: androidFgSvg, outPath: androidFgPng },
    { svg: androidBgSvg, outPath: androidBgPng },
    { svg: androidMonoSvg, outPath: androidMonoPng },
  ]);

  // Pass 1: Generate Desktop (Windows/macOS/Linux) + Android Adaptive icons
  const manifestPath = path.join(workDir, "icon-manifest.json");
  fs.writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        default: "desktop-tile.png",
        bg_color: "#FAFAFA",
        android_bg: "android-bg.png",
        android_fg: "android-fg.png",
        android_fg_scale: 100,
        android_monochrome: "android-mono.png",
      },
      null,
      2,
    ),
  );
  runTauriIcon(manifestPath, iconsDir);
  prioritizeWindowIcon(path.join(iconsDir, "icon.ico"));

  // Pass 2: Generate full-bleed iOS AppIcons & Android legacy square icon
  const iosWorkOut = path.join(workDir, "ios-out");
  fs.mkdirSync(iosWorkOut, { recursive: true });
  runTauriIcon(fullBleedPng, iosWorkOut);
  fs.cpSync(path.join(iosWorkOut, "ios"), path.join(iconsDir, "ios"), {
    recursive: true,
    force: true,
  });
  for (const density of ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"]) {
    const srcLegacy = path.join(iosWorkOut, "android", `mipmap-${density}`, "ic_launcher.png");
    const dstLegacy = path.join(iconsDir, "android", `mipmap-${density}`, "ic_launcher.png");
    if (fs.existsSync(srcLegacy)) fs.copyFileSync(srcLegacy, dstLegacy);
  }

  // Pass 3: Generate circle-safe Android legacy round icon
  const roundWorkOut = path.join(workDir, "round-out");
  fs.mkdirSync(roundWorkOut, { recursive: true });
  runTauriIcon(androidRoundPng, roundWorkOut);
  for (const density of ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"]) {
    const srcRound = path.join(
      roundWorkOut,
      "android",
      `mipmap-${density}`,
      "ic_launcher_round.png",
    );
    const dstRound = path.join(iconsDir, "android", `mipmap-${density}`, "ic_launcher_round.png");
    if (fs.existsSync(srcRound)) fs.copyFileSync(srcRound, dstRound);
  }

  syncAndroidIcons();
  console.log("Generated Pakka brand icons from apps/gui/src/assets/pakka-logo.svg");
} finally {
  fs.rmSync(workDir, { recursive: true, force: true });
}
