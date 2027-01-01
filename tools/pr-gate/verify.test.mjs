import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Exercise the real step loop and redaction boundary without running a candidate.
function failedFrontend(lines) {
  const root = mkdtempSync(join(tmpdir(), "gate candidate "));
  try {
    const result = spawnSync(
      "pwsh",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `
        function npm.cmd {
          $global:LASTEXITCODE = 0
          if ($args[0] -eq 'test') {
            Write-Output $env:TEST_REPORT
            $global:LASTEXITCODE = 1
          }
        }
        try {
          & ./verify.ps1 -Candidate $env:TEST_ROOT -Evidence (Join-Path $env:TEST_ROOT 'logs')
        } catch {
          if ($_.Exception.Message -ceq 'frontend-tests failed; raw output remains on the executor') { exit 17 }
          exit 18
        }
        `,
      ],
      {
        cwd: import.meta.dirname,
        encoding: "utf8",
        // A Windows runner can pass a short TEMP alias while PowerShell expands it.
        env: {
          ...process.env,
          TEST_ROOT: root,
          TEST_REPORT: lines(root, realpathSync.native(root)).join("\n"),
        },
      },
    );
    assert.equal(result.status, 17);
    assert.equal(result.stderr, "");
    const output = result.stdout.trim().split(/\r?\n/);
    assert.deepEqual(output.slice(0, 4), [
      "install: PASS",
      "build: PASS",
      "types: PASS",
      "frontend-tests: FAIL",
    ]);
    return output.slice(4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("frontend failure reports only known spec and TAP locations from the control checkout", () => {
  const output = failedFrontend((root, resolved) => [
    "\uFFFD failing tests: PRIVATE_TITLE",
    "test at scripts\\test-isolated-launcher.mjs:13:1",
    "\x1b[31mtest at scripts/test-isolated-launcher.mjs:13:1\x1b[0m",
    "    location: '" +
      join(root, "packages/fleet/test/fleet.test.ts").replaceAll("\\", "\\\\") +
      ":47:3'",
    "    location: 'scripts\\\\test-work-inspection.mjs:1:1'",
    '  location: "test/bridge.test.ts:52:7"',
    "test at apps/gui/scripts/test-continuity.mjs:101:2",
    "test at " + join(resolved, "apps/gui/scripts/test-handoff.mjs") + ":22:1",
    "✖ PRIVATE_TITLE (1ms)",
    "error: PRIVATE_ASSERTION",
    "npm error code 1",
  ]);
  assert.deepEqual(output, [
    "failed test: apps/gui/scripts/test-isolated-launcher.mjs:13:1",
    "failed test: packages/fleet/test/fleet.test.ts:47:3",
    "failed test: apps/gui/scripts/test-work-inspection.mjs:1:1",
    "failed test: apps/tauri/bridge/test/bridge.test.ts:52:7",
    "failed test: apps/gui/scripts/test-continuity.mjs:101:2",
    "failed test: apps/gui/scripts/test-handoff.mjs:22:1",
  ]);
});

test("frontend output cannot use other stages' diagnostics or arbitrary paths", () => {
  const output = failedFrontend((root, resolved) => [
    "test at " + root + "-other/apps/gui/scripts/test-handoff.mjs:1:1",
    "test at " + resolved + "-other/apps/gui/scripts/test-handoff.mjs:1:1",
    "test at " + root + "/../apps/gui/scripts/test-handoff.mjs:1:1",
    "test at " + root + "/scripts/test-handoff.mjs:1:1",
    "test at scripts/test-never-existed.mjs:2:2",
    "test at ../scripts/test-handoff.mjs:1:1",
    "test at C:\\private\\apps\\gui\\scripts\\test-handoff.mjs:2:1",
    "test at scripts/test-handoff.mjs:0:1",
    "test at scripts/test-handoff.mjs:1:9999999999",
    "    location: 'test/local.test.ts:1:5' PRIVATE_CONTEXT",
    "test at scripts/test-handoff.mjs:2:1 PRIVATE_ASSERTION",
    "test at tools/pr-gate/controller.test.mjs:1:2",
    "error: PRIVATE_COMPILER",
    "test PRIVATE_NAME ... FAILED",
    "npm error code PRIVATE_CODE",
    "thread 'private' panicked at PRIVATE_SOURCE:",
  ]);
  assert.deepEqual(output, []);
});

test("frontend location summary is capped at eight distinct entries", () => {
  const output = failedFrontend(() =>
    Array.from({ length: 12 }, (_, i) => "test at scripts/test-handoff.mjs:" + (i + 1) + ":1"),
  );
  assert.equal(output.length, 8);
  assert.equal(output.at(-1), "failed test: apps/gui/scripts/test-handoff.mjs:8:1");
});
