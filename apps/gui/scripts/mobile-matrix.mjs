import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { withShellModelBrowser } from "./shell-model-browser.mjs";

// Height : width. The same CSS layout is rendered at both device resolutions.
export const mobilePortraits = [
  { ratio: "20x9", height: 800 },
  { ratio: "8x5", height: 576 },
  { ratio: "2x1", height: 720 },
].flatMap(({ ratio, height }) => [2, 4].map((dpr) => ({ ratio, width: 360, height, dpr })));

/** An isolated Chromium profile per scene. No connections to a live node. */
export async function measurePortraits(directory, scenes, portraits = mobilePortraits) {
  await mkdir(directory, { recursive: true });
  assert.ok(scenes.length, "at least one scene is required");
  const results = [];
  for (const { ratio, width, height, dpr } of portraits) {
    for (const { name, options, run } of scenes) {
      const id = `${ratio}-${width * dpr}x${height * dpr}-${name}`;
      await withShellModelBrowser(async ({ cdp, evaluate, wait }) => {
        const version = await cdp("Browser.getVersion");
        await cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await cdp("Emulation.setDeviceMetricsOverride", {
          width,
          height,
          screenWidth: width,
          screenHeight: height,
          deviceScaleFactor: dpr,
          mobile: true,
          screenOrientation: { type: "portraitPrimary", angle: 0 },
        });
        const stable = async () => {
          await evaluate(`(async () => {
            await document.fonts.ready;
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const transitions = document.getAnimations().filter(a => a.effect.getComputedTiming().endTime < 1200);
            await Promise.allSettled(transitions.map(a => a.finished)); return true;
          })()`);
        };
        const viewport = async () => {
          const v = await evaluate(`({
            width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
            coarse: matchMedia('(pointer:coarse)').matches,
            touch: navigator.maxTouchPoints, scale: visualViewport.scale,
            overflow: document.documentElement.scrollWidth - innerWidth
          })`);
          assert.deepEqual(
            [v.width, v.height, v.dpr, v.coarse, v.scale],
            [width, height, dpr, true, 1],
            id,
          );
          assert.ok(v.touch > 0 && v.overflow <= 1, JSON.stringify(v));
          return v;
        };
        const capture = async (state, details) => {
          await stable();
          const screen = await viewport();
          const { data } = await cdp("Page.captureScreenshot", {
            format: "png",
            fromSurface: true,
            captureBeyondViewport: false,
          });
          const png = Buffer.from(data, "base64");
          const dimensions = [png.readUInt32BE(16), png.readUInt32BE(20)];
          assert.deepEqual(dimensions, [width * dpr, height * dpr], id);
          const file = id + "-" + state + ".png";
          await writeFile(join(directory, file), png, { flag: "wx" });
          results.push({ file, browser: version.product, screen, dimensions, details });
        };
        const touch = (type, point) =>
          cdp("Input.dispatchTouchEvent", {
            type,
            touchPoints: point ? [point] : [],
          });
        const tap = async (selector, { scroll = true } = {}) => {
          const query = "document.querySelector(" + JSON.stringify(selector) + ")";
          await wait("!!(" + query + ")?.getClientRects().length");
          if (scroll) await evaluate(query + ".scrollIntoView({block:'nearest',inline:'nearest'})");
          await stable();
          const hit = await evaluate(`(()=>{
            const b=${query},r=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
            return b.contains(document.elementFromPoint(x,y))&&!b.disabled ? {x,y} : null;
          })()`);
          assert.ok(hit, id + " not reachable: " + selector);
          await touch("touchStart", hit);
          await touch("touchEnd");
          await stable();
        };
        const swipeUp = async (selector) => {
          const query = "document.querySelector(" + JSON.stringify(selector) + ")";
          const { x, y, dy, top } = await evaluate(`(()=>{
            const el=${query},r=el.getBoundingClientRect();
            return {x:r.left+r.width/2,y:r.top+r.height*.75,dy:r.height/22,top:el.scrollTop};
          })()`);
          await touch("touchStart", { x, y });
          for (let i = 1; i <= 10; i++) {
            await touch("touchMove", { x, y: y - i * dy });
            await delay(18);
          }
          await touch("touchEnd");
          await wait(query + ".scrollTop>" + top);
          // Kinetic scrolling can consume the next touch as a stop gesture.
          await wait(`(async () => {
            const e=${query}, before=e.scrollTop;
            await new Promise(r=>setTimeout(r,120));
            return before===e.scrollTop;
          })()`);
        };
        await stable();
        await run({ cdp, evaluate, wait, tap, capture, swipeUp, stable });
        console.log(id, "ok");
      }, options);
    }
  }
  await writeFile(join(directory, "matrix.json"), JSON.stringify(results, null, 2), { flag: "wx" });
  return results;
}
