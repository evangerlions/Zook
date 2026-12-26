export interface LlmUpstreamHeaderConfig {
  enabled: boolean;
  providerBlacklist: string[];
}

export function defaultLlmUpstreamHeaderConfig(): LlmUpstreamHeaderConfig {
  return { enabled: true, providerBlacklist: [] };
}

/** Used by both the versioned Admin API and the Admin raw/form editor. */
export function normalizeLlmUpstreamHeaderConfig(
  value: unknown,
  providerKeys: readonly string[],
  fallback = defaultLlmUpstreamHeaderConfig(),
): LlmUpstreamHeaderConfig {
  if (value === undefined) value = fallback;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("upstreamHeaders 必须是 JSON object。");
  }
  const source = value as Record<string, unknown>;
  const enabled = source.enabled === undefined ? fallback.enabled : source.enabled;
  const blacklist = source.providerBlacklist === undefined ? fallback.providerBlacklist : source.providerBlacklist;
  if (typeof enabled !== "boolean" || !Array.isArray(blacklist)) {
    throw new Error("upstreamHeaders.enabled 必须是布尔值，providerBlacklist 必须是数组。");
  }
  const known = new Set(providerKeys);
  const keys = new Set<string>();
  for (const item of blacklist) {
    if (typeof item !== "string" || !item.trim() || !known.has(item.trim())) {
      throw new Error("上游请求头黑名单只能选择已配置的供应商 Key。");
    }
    keys.add(item.trim());
  }
  return { enabled, providerBlacklist: [...keys] };
}

export function shouldSendLlmUpstreamHeaders(
  config: LlmUpstreamHeaderConfig | undefined,
  provider: string,
): boolean {
  return config?.enabled !== false && !config?.providerBlacklist.includes(provider);
}
