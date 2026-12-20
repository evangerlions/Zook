// Synthetic account and isolated PostgreSQL schema only. Never expose this test adapter on the LAN.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { syncCommand } from "../../src/modules/ai-novel/sync/store.ts";
const pool = new Pool({ host: "/tmp", database: "postgres" });
const schema = "sync_qa_" + randomUUID().replaceAll("-", "");
await pool.query("create schema " + schema);
await pool.query(
  "set search_path to " +
    schema +
    ";" +
    (await readFile("src/infrastructure/database/postgres/migrations/180_ainovel_cloud_sync.sql", "utf8")),
);
import { createApplication } from "./create-test-application.ts";
const { app, services, database } = await createApplication();
await services.appRegistryService.ensureMembership("ai_novel", "user_alice");
const find = database.findAppConfig.bind(database);
database.findAppConfig = (appId, key) =>
  key === "ai_novel.cloud_sync" ? { configValue: '{"enabled":true}' } : find(appId, key);
database.cloudSync = async (owner, limits, action, body) => {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local search_path to " + schema);
    const result = await syncCommand(c, owner, limits, action, body);
    await c.query("commit");
    return result;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
};
// Synthetic membership switches exercise the real HTTP handler and tier policy.
let tier = "free";
services.aiNovelBillingService.getMembership = async () => ({ active: tier !== "free", tier });
console.log('QA schema',schema);
const server = createServer(async (req, res) => {
  if (
    req.method !== "POST" ||
    !/^\/(status|mode|consent|list|changes|operations|test-tier)$/.test(req.url) ||
    (req.headers.origin && req.headers.origin !== "http://localhost:38186")
  ) {
    res.writeHead(403);
    res.end();
    return;
  }
  res.setHeader("Access-Control-Allow-Origin", "http://localhost:38186");
  try {
    let text = "";
    for await (const part of req) text += part;
    if (req.url === "/test-tier") {
      const next = JSON.parse(text).tier;
      if (!["free", "plus", "pro", "max"].includes(next)) throw Error("Unknown tier");
      tier = next;
      console.log("Synthetic tier", next);
      res.end(JSON.stringify({status:"ok"}));
      return;
    }
    const device=req.headers.origin?'web':'android';
    const control=JSON.parse(await readFile(process.env.ZOOK_LOG_DIR+'-controls.json','utf8'));
    const mode=control[device]||{};
    console.log(new Date().toISOString(), device, req.url, text, mode);
    if (mode.delay) await new Promise(r=>setTimeout(r,mode.delay));
    if (mode.offline) {res.writeHead(503);res.end();return;}
    const response = await app.handle({
      method: "POST",
      path: "/api/v1/ai_novel/sync" + req.url,
      body: JSON.parse(text),
      headers: {
        Authorization: "Bearer " + services.tokenService.issueAccessToken("user_alice", "ai_novel"),
        "X-App-Id": "ai_novel",
        "X-App-Region": "CN",
        "X-Did": 'qa-'+device,
      },
    });
    const result = response.body.data;
    console.log(new Date().toISOString(),device,req.url,response.statusCode,JSON.stringify(result));
    res.writeHead(response.statusCode);
    res.end(JSON.stringify(result));
  } catch (e) {
    console.log(e.name);
    res.writeHead(400);
    res.end();
  }
});
server.listen(38165, "127.0.0.1");
async function stop() {
  server.close();
  await pool.query("drop schema " + schema + " cascade");
  await pool.end();
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
server.on("error", async (e) => {
  await stop();
  throw e;
});
