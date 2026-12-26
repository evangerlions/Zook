import { Flex, Tag, Typography } from "antd";
import { ExportOutlined } from "@ant-design/icons";
import type { Account } from "../lib/billing-accounts";
export function BillingQueryStatus({ account: a }: { account: Account }) {
  if (a.mode === "manual" && !a.sample) return <>需登录查询</>;
  if (!a.sample) return <>{a.credentialConfigured ? "等待查询" : "缺少凭证"}</>;
  if (!a.sample.stale && a.sample.status === "ok" && a.sample.metrics.some(m => m.allowed === false)) {
    return <Tag color="warning">当前不可调用</Tag>;
  }
  const labels: Record<string, string> = { ok: "正常", error: "查询失败", unauthorized: "权限不足", unconfigured: "缺少凭证", pending: "等待查询", unsupported: "暂不支持" };
  return <>{a.sample.stale && a.sample.status === "ok" ? "待刷新" : labels[a.sample.status] ?? a.sample.status}{a.sample.stale && <Tag color="warning">已过期</Tag>}</>;
}

export function OpenDesignQuotaLink() {
  return <Flex align="center" gap="small" wrap>
    <Typography.Text strong>OpenDesign</Typography.Text>
    <Typography.Text type="secondary">暂不支持自动查询额度和预警。</Typography.Text>
    <Typography.Link href="https://open-design.ai/cloud/dashboard" target="_blank" rel="noopener noreferrer">
      打开官方控制台 <ExportOutlined />
    </Typography.Link>
  </Flex>;
}
