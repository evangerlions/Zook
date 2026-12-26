import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const admin = path.join(repo, "apps/admin-web");
const { build } = createRequire(path.join(admin, "package.json"))("esbuild");

test("Admin transfers Auto traffic twice, previews, then saves one revision with catalog and free settings", async t => {
  const artifacts = path.join(repo, ".artifacts/auto-traffic");
  await mkdir(artifacts, { recursive: true });
  const bundle = await build({
    stdin: { resolveDir: admin, loader: "tsx", contents: `
      import {createRoot} from "react-dom/client";
      import {AiNovelModelSelectionPanel} from "./app/components/ai-novel-model-selection-panel";
      import "./app/app.css";
      createRoot(document.querySelector("#root")).render(<AiNovelModelSelectionPanel />);
    ` },
    plugins: [{ name: "test-session", setup(builder) {
      builder.onResolve({ filter: /\/admin-session$/ }, () => ({ path: "session", namespace: "session" }));
      builder.onLoad({ filter: /.*/, namespace: "session" }, () => ({
        contents: "export const useAdminSession = () => ({clearNotice(){},setNotice(){}})"
      }));
    } }],
    jsx: "automatic", bundle: true, write: false, outdir: "out", define: { "process.env.NODE_ENV": '"production"' },
  });
  const browser = await chromium.launch({ headless: true, channel: "chromium" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 950 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const flash = "deepseek-v4-flash", step = "step-5", mini = "minimax-m3.1-flash";
  const config = {
    schemaVersion: 1, chat: { default: [{ modelKey: flash, weight: 100 }] },
    autoFree: { enabled: true }, catalog: [step, mini].map(modelKey => ({ modelKey, enabled: false })),
  };
  const doc = { config, revision: 7, isLatest: true, revisions: [], modelHealth: [],
    availableChatModels: [[flash, "DeepSeek V4 Flash"], [step, "Step 5"], [mini, "MiniMax M3.1 Flash"], ["off", "Unavailable"]]
      .map(([key, label]) => ({ key, label, configuredAvailable: key !== "off" })),
  };
  const saves = [];
  await page.route("http://localhost/**", async route => {
    const request = route.request();
    if (request.url() === "http://localhost/") return route.fulfill({ contentType: "text/html",
      body: '<meta charset="utf-8"><div style="padding:24px" id="root"></div>' });
    assert.ok(request.url().endsWith("/apps/ai_novel/model-selection"));
    if (request.method() === "PUT") {
      saves.push(request.postDataJSON().config);
      doc.config = saves.at(-1);
      doc.revision++;
    }
    await route.fulfill({ json: { code: "OK", data: doc } });
  });
  await page.goto("http://localhost/");
  for (const file of bundle.outputFiles) {
    if (file.path.endsWith(".css")) await page.addStyleTag({ content: file.text });
    else await page.addScriptTag({ content: file.text });
  }
  const button = name => page.getByRole("button", { name, exact: true });
  for (const key of [step, mini]) {
    await button("转移流量").click();
    await page.locator(".ant-modal .ant-select").last().click();
    assert.equal(await page.getByText(/Unavailable/).count(), 0);
    await page.locator(".ant-select-item-option-content").filter({ hasText: key }).click();
    const input = page.getByLabel("转移百分点");
    await input.fill("101");
    assert.ok(await button("应用到表单").isDisabled());
    await input.fill("15");
    if (key === mini) {
      await page.getByText("85% → 70%").waitFor();
      await page.screenshot({ path: path.join(artifacts, "preview.png"), animations: "disabled" });
    }
    await button("应用到表单").click();
    await page.locator(".ant-modal:visible").waitFor({ state: "hidden" });
  }
  assert.equal(saves.length, 0);
  await page.getByText("总权重：100%").waitFor();
  await button("保存模型选择").click();
  await button("确认保存").click();
  await page.getByText("R8", { exact: true }).waitFor();
  assert.deepEqual(saves, [{ ...config, chat: { default: [
    { modelKey: flash, weight: 70 }, { modelKey: step, weight: 15 }, { modelKey: mini, weight: 15 },
  ] } }]);
  await page.locator(".ant-modal:visible").waitFor({ state: "hidden" });
  await page.screenshot({ path: path.join(artifacts, "saved.png"), animations: "disabled" });
  assert.deepEqual(errors, []);
});
