import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const guiRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = mkdtempSync(join(guiRoot, ".tmp-a11y-test-"));

async function bundleEntry(relPath, outName) {
  const outFile = join(outDir, outName);
  await build({
    entryPoints: [join(guiRoot, relPath)],
    outfile: outFile,
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "automatic",
    loader: { ".css": "empty" },
    alias: {
      "@pakka/webui-sdk": join(guiRoot, "src/sdk/index.ts"),
      "@pakka/webui-sdk/icons": join(guiRoot, "src/sdk/icons.tsx"),
      "@pakka/webui-sdk/react": join(guiRoot, "src/sdk/react.tsx"),
    },
    external: [
      "react",
      "react-dom",
      "react/jsx-runtime",
      "@astryxdesign/*",
      "@pakka/protocol",
      "@pakka/protocol/*",
      "@pakka/client",
      "@pakka/client/*",
      "react-markdown",
      "remark-gfm",
    ],
  });
  return import(pathToFileURL(outFile).href);
}

test.after(() => {
  rmSync(outDir, { recursive: true, force: true });
});

test("FormField binds stable label htmlFor, hint/error aria-describedby, and aria-invalid", async () => {
  const { FormField, FormErrorSummary } = await bundleEntry(
    "src/ui/FormField.tsx",
    "form-field.mjs",
  );

  const validHtml = renderToStaticMarkup(
    React.createElement(
      FormField,
      { label: "名称", hint: "必填，最多 120 个字符。", required: true },
      (control) => React.createElement("input", { ...control, defaultValue: "Demo" }),
    ),
  );
  const forMatch = validHtml.match(/<label[^>]*for="([^"]+)"/);
  const idMatch = validHtml.match(/<input[^>]*id="([^"]+)"/);
  assert.ok(forMatch && idMatch, "Expected label[for] and input[id]");
  assert.equal(forMatch[1], idMatch[1]);
  assert.match(validHtml, /aria-required="true"/);
  assert.doesNotMatch(validHtml, /aria-invalid=/);
  const hintId = `${idMatch[1]}-hint`;
  assert.ok(validHtml.includes(`id="${hintId}"`));
  assert.ok(validHtml.includes(`aria-describedby="${hintId}"`));

  const invalidHtml = renderToStaticMarkup(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(FormErrorSummary, {
        message: "无法提交，请修正以下字段：名称。",
      }),
      React.createElement(
        FormField,
        {
          label: "名称",
          hint: "必填，最多 120 个字符。",
          error: "请填写名称。",
          required: true,
        },
        (control) => React.createElement("input", { ...control, defaultValue: "" }),
      ),
    ),
  );
  const errFor = invalidHtml.match(/<label[^>]*for="([^"]+)"/)[1];
  assert.match(invalidHtml, /aria-invalid="true"/);
  assert.ok(invalidHtml.includes(`aria-describedby="${errFor}-hint ${errFor}-error"`));
  assert.ok(invalidHtml.includes(`id="${errFor}-error"`));
  // Submit summary has role="alert", while field error itself avoids keystroke chatter
  assert.match(invalidHtml, /role="alert"[^>]*class="form-error-summary/);
  assert.doesNotMatch(invalidHtml, /class="error-text field-error" role="alert"/);
});

test("ModelParameters TextField sets aria-invalid and aria-describedby on error", async () => {
  const { TextField } = await bundleEntry(
    "src/features/settings/ModelParameters.tsx",
    "model-params.mjs",
  );
  const form = {
    regular: () => true,
    value: () => undefined,
    change: () => ({ path: ["contextWindow"], text: "-5", error: "请输入非负有限数值。" }),
    set: () => {},
    protected: () => false,
  };
  const html = renderToStaticMarkup(
    React.createElement(TextField, {
      form,
      path: ["contextWindow"],
      label: "上下文窗口",
      numeric: true,
    }),
  );
  const inputId = html.match(/<input[^>]*\bid="([^"]+)"/)?.[1];
  assert.ok(inputId);
  assert.ok(html.includes(`for="${inputId}"`));
  assert.match(html, /aria-invalid="true"/);
  assert.ok(html.includes(`aria-describedby="${inputId}-error"`));
  assert.ok(html.includes(`id="${inputId}-error"`));
});

test("NativeValueEditor links textarea/input to error message via aria-describedby", async () => {
  const { NativeValueEditor } = await bundleEntry(
    "src/features/settings/NativeValueEditor.tsx",
    "native-value.mjs",
  );
  const html = renderToStaticMarkup(
    React.createElement(NativeValueEditor, {
      row: {
        path: ["customLimit"],
        value: 10,
        original: 10,
        change: {
          path: ["customLimit"],
          nativeType: "number",
          text: "abc",
          error: "请输入有限数值。",
        },
      },
      input: () => {},
      undo: () => {},
      remove: () => {},
    }),
  );
  const inputId = html.match(/<input[^>]*\bid="([^"]+)"/)?.[1];
  assert.ok(inputId);
  assert.ok(html.includes(`for="${inputId}"`));
  assert.match(html, /aria-invalid="true"/);
  assert.ok(html.includes(`aria-describedby="${inputId}-error"`));
  assert.ok(html.includes(`id="${inputId}-error"`));
});

test("validateBudgetLimits identifies each failing budget input by name", async () => {
  const { validateBudgetLimits } = await bundleEntry(
    "src/features/settings/SessionBudgetPolicy.tsx",
    "session-budget.mjs",
  );
  const invalid = validateBudgetLimits({
    maxConversations: "-1",
    maxPrimaryAttempts: "10",
    maxAuxiliaryAttempts: "abc",
  });
  assert.equal(invalid.parsed, undefined);
  assert.match(invalid.errors.maxConversations ?? "", /Conversation 数量上限/);
  assert.equal(invalid.errors.maxPrimaryAttempts, undefined);
  assert.match(invalid.errors.maxAuxiliaryAttempts ?? "", /辅助推理尝试上限/);
  assert.match(invalid.summary ?? "", /Conversation 数量上限/);
  assert.match(invalid.summary ?? "", /辅助推理尝试上限/);

  const valid = validateBudgetLimits({
    maxConversations: "0",
    maxPrimaryAttempts: "10",
    maxAuxiliaryAttempts: "25",
  });
  assert.deepEqual(valid.parsed, {
    maxConversations: 0,
    maxPrimaryAttempts: 10,
    maxAuxiliaryAttempts: 25,
  });
});

test("validateWorkspaceEditor and validateNoteDraft validate required and max-length constraints", async () => {
  const { validateWorkspaceEditor } = await bundleEntry(
    "src/features/conversations/WorkspaceEditor.tsx",
    "workspace-editor.mjs",
  );
  const emptySession = validateWorkspaceEditor({ kind: "session", name: "   ", cwd: "" }, null);
  assert.ok(emptySession.errors.name);
  assert.ok(emptySession.errors.cwd);
  assert.match(emptySession.summary ?? "", /名称/);
  assert.match(emptySession.summary ?? "", /工作目录/);

  const longFolder = validateWorkspaceEditor({ kind: "folder", name: "a".repeat(65) }, null);
  assert.match(longFolder.errors.name ?? "", /64/);

  const { validateNoteDraft } = await bundleEntry(
    "src/features/conversations/notebook/NoteEditor.tsx",
    "note-editor.mjs",
  );
  const emptyNote = validateNoteDraft({ title: "t".repeat(241), body: "  " });
  assert.match(emptyNote.errors.title ?? "", /240/);
  assert.ok(emptyNote.errors.body);
  assert.match(emptyNote.summary ?? "", /笔记标题/);
  assert.match(emptyNote.summary ?? "", /笔记正文/);
});
