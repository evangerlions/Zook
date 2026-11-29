import { Client } from "pg";
import { KVManager } from "../src/infrastructure/kv/kv-manager.ts";
import { PasswordManager } from "../src/services/password-manager.ts";
import { randomId } from "../src/shared/utils.ts";

/**
 * 本地联调种子：把「AI 找文章」的搜索上游指向本机 mock，并保证密钥引用可解析。
 *
 * 只写两处既有存储，不新增配置通道：
 *   1. zook_app_configs 的 lighttick.reading_discovery（运营配置的当前值缓存；
 *      该 key 没有修订历史时 VersionedAppConfigService 直接读这里）；
 *   2. common-passwords 的 deepseek.web_search_api_key（已有值则不覆盖）。
 *
 * 运行：node --experimental-transform-types --env-file-if-exists=.env.local \
 *        scripts/lighttick-reading-discovery-local-config.ts
 * 环境变量：LIGHTTICK_DISCOVERY_MOCK_URL（默认 http://127.0.0.1:8091）
 */

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required.");
const config = {
  enabled: true,
  baseUrl: process.env.LIGHTTICK_DISCOVERY_MOCK_URL ?? "http://127.0.0.1:8091",
  secretRef: "{{zook.ps.deepseek.web_search_api_key}}",
  maxResults: 8,
  upstreamTimeoutMs: 10_000,
};

const client = new Client({ connectionString: databaseUrl });
await client.connect();
await client.query(
  `INSERT INTO zook_app_configs (id, app_id, config_key, config_value, updated_at)
   VALUES ($1, $2, $3, $4, $5::timestamptz)
   ON CONFLICT (app_id, config_key)
   DO UPDATE SET config_value = EXCLUDED.config_value, updated_at = EXCLUDED.updated_at`,
  [randomId("app_config"), "lighttick", "lighttick.reading_discovery", JSON.stringify(config), new Date().toISOString()],
);
await client.end();
console.log(`[discovery-config] lighttick.reading_discovery -> ${config.baseUrl}`);

const kv = await KVManager.create(process.env.REDIS_URL ? { redisUrl: process.env.REDIS_URL } : {});
const passwords = new PasswordManager(kv);
const existing = await passwords.get("common-passwords", "deepseek.web_search_api_key");
if (existing?.value) {
  console.log("[discovery-config] password key already present; left untouched");
} else {
  await passwords.set("common-passwords", "deepseek.web_search_api_key", "本地 mock 搜索上游密钥（仅本机联调）", "mock-key");
  console.log("[discovery-config] password key seeded with local mock value");
}
process.exit(0);