import type { AccountType } from "./account-store.ts";
export interface BillingProviderOption { key: string; label: string; accountType: AccountType; }
const accountTypes: Readonly<Record<string, AccountType>> = {
  minimax_coding_plan: "minimax-plan",
  step_coding_plan: "step-plan", opencode_go: "opencode-go", openrouter: "openrouter", bai: "bai", bailian: "aliyun", bailian_token_plan: "token-plan",
  bailian_coding: "token-plan", volcengine: "volcengine", volcengine_agent_plan: "agent-plan",
};
export function billingAccountType(provider: { key: string; type?: string }): AccountType | undefined {
  const type = provider.type ?? provider.key;
  return Object.hasOwn(accountTypes, type) ? accountTypes[type] : undefined;
}
/** Shared by validation and safe dropdown metadata. Never return provider credentials. */
export function billingProviderOptions(providers: readonly { key: string; type?: string; label?: string }[]): BillingProviderOption[] {
  return providers.flatMap(provider => {
    const accountType = billingAccountType(provider);
    return accountType ? [{ key: provider.key, label: provider.label || provider.key, accountType }] : [];
  });
}
