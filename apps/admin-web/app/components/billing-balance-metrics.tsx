import type { BillingBalanceMetric } from "../lib/billing-accounts";
import { formatTimestamp } from "../lib/format";

const labels: Record<string, string> = {
  geyan_app_remaining: "APP 一键认证",
  geyan_h5_remaining: "H5 一键认证",
  token_plan_monthly_remaining: "本月套餐剩余",
  opencode_go_5h_remaining: "5 小时剩余",
  opencode_go_weekly_remaining: "本周剩余",
  opencode_go_monthly_remaining: "月度剩余",
  agent_plan_5h_remaining: "5 小时剩余",
  agent_plan_weekly_remaining: "一周剩余",
  agent_plan_monthly_remaining: "一月剩余",
};

function formatRemaining(remaining: number | null, unit: string): string {
  if (remaining === null) return "未知";
  if (unit === "USD" || unit === "CNY") return remaining.toFixed(2);
  if (unit === "%") {
    if (remaining > 99.99 && remaining < 100) return ">99.99";
    if (remaining > 0 && remaining < 0.01) return "<0.01";
    return Number(remaining.toFixed(2)).toString();
  }
  return String(remaining);
}

function StepPlanMetric({ metric }: { metric: BillingBalanceMetric }) {
  return <div style={{ lineHeight: 1.6, fontVariantNumeric: "tabular-nums" }}>
    <strong>套餐剩余：{formatRemaining(metric.remaining, "%")}%</strong>
    {metric.creditRemaining != null && metric.creditTotal != null && <div>
      {metric.creditRemaining.toLocaleString("en-US")} / {metric.creditTotal.toLocaleString("en-US")} Credits
    </div>}
    {metric.expiresAt && <div>到期时间 {formatTimestamp(metric.expiresAt)}</div>}
    {metric.resetAt && <div>重置时间 {formatTimestamp(metric.resetAt)}</div>}
  </div>;
}

export function BillingBalanceMetrics({ metrics }: { metrics?: BillingBalanceMetric[] }) {
  if (!metrics?.length) return <>—</>;
  return <>{metrics.map((metric, index) => metric.kind === "step_plan_remaining"
    ? <StepPlanMetric key={index} metric={metric} />
    : <div key={index}>
    {metric.kind && labels[metric.kind] ? `${labels[metric.kind]}：` : ""}
    {formatRemaining(metric.remaining, metric.unit)}{metric.unit === "%" ? "%" : ` ${metric.unit}`}
    {metric.resetAt && <div>重置时间 {formatTimestamp(metric.resetAt)}</div>}
  </div>)}</>;
}
