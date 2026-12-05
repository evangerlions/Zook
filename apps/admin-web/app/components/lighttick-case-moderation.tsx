import { Alert, Button, Card, Input, Segmented, Space, Tag } from "antd";
import { useState } from "react";
import { SensitiveOperationModal } from "./sensitive-operation-modal";
import { adminPath, requestJson } from "../lib/admin-api";
import { formatApiError } from "../lib/format";

const operation = "lighttick.cases.moderate";
const path = "/apps/lighttick/cases";
type State = "pending" | "published";
type Action = "approve" | "reject" | "withdraw";
type Snapshot = {
  id: string; title: string; version: number; description: string; level: string; method?: string; attribution: string; visibility: string;
  content: { kind: "plan" | "course" };
};
type Page = { items: Snapshot[]; next_cursor: string | null };

export function LightTickCaseModeration() {
  const [state, setState] = useState<State>("pending");
  const [page, setPage] = useState<Page>();
  const [failure, setFailure] = useState("");
  const [reason, setReason] = useState("");
  const [grant, setGrant] = useState(false);
  const [busy, setBusy] = useState(false);
  const [decision, setDecision] = useState<{ row: Snapshot; action: Action }>();
  async function load(after = "") {
    setBusy(true);
    setFailure("");
    try {
      const next = await requestJson<Page>(adminPath(path + "?" + new URLSearchParams({ state, ...(after ? { after } : {}) })));
      setPage(current => after ? { ...next, items: [...(current?.items ?? []), ...next.items] } : next);
    } catch (error) {
      setPage(undefined);
      setFailure(formatApiError(error));
    } finally {
      setBusy(false);
    }
  }
  async function resolve() {
    if (!decision) return;
    setBusy(true);
    setFailure("");
    try {
      await requestJson(adminPath(path + "/" + decision.row.id), {
        method: "POST", body: { action: decision.action, version: decision.row.version, reason: reason.trim() },
      });
      setDecision(undefined);
      setReason("");
      await load();
    } catch (error) {
      setFailure(formatApiError(error));
    } finally {
      setBusy(false);
    }
  }
  return <Card title="共享案例审核">
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Space wrap>
        <Segmented disabled={busy} value={state} options={[{ label: "待审核", value: "pending" }, { label: "已发布", value: "published" }]}
          onChange={value => { setState(value as State); setPage(undefined); setDecision(undefined); setFailure(""); }} />
        <Button loading={busy} onClick={() => void load()}>读取审核内容</Button>
        <Button disabled={busy} onClick={() => setGrant(true)}>获取审核授权</Button>
      </Space>
      {failure && <Alert type="error" showIcon message={failure} />}
      {page && !page.items.length && <p>当前队列为空。</p>}
      {page?.items.map(row => <Card key={row.id + ":" + row.version} type="inner" size="small" title={row.title}
        extra={<Tag>{row.content.kind === "plan" ? "规划" : "课程"} · 版本 {row.version}</Tag>}>
        {row.description && <p>{row.description}</p>}
        <p>{row.attribution} · {row.visibility === "discoverable" ? "在案例库可见" : "通过链接访问"}</p>
        <details><summary>核对完整发布快照</summary>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(row, null, 2)}</pre>
        </details>
        <Space wrap>
          {state === "pending" ? <>
            <Button disabled={busy} onClick={() => { setReason(""); setDecision({ row, action: "approve" }); }}>批准</Button>
            <Button disabled={busy} onClick={() => { setReason(""); setDecision({ row, action: "reject" }); }}>退回</Button>
          </> : <Button danger disabled={busy} onClick={() => { setReason(""); setDecision({ row, action: "withdraw" }); }}>下架</Button>}
        </Space>
        {decision?.row.id === row.id && <Space direction="vertical" style={{ width: "100%", marginTop: 12 }}>
          <Input.TextArea aria-label="审核意见" maxLength={500} value={reason} onChange={event => setReason(event.target.value)} />
          <Button type="primary" loading={busy} disabled={decision.action !== "approve" && !reason.trim()} onClick={() => void resolve()}>
            {decision.action === "approve" ? "确认批准" : decision.action === "reject" ? "确认退回" : "确认下架"}
          </Button>
        </Space>}
      </Card>)}
      {page?.next_cursor && <Button loading={busy} onClick={() => void load(page.next_cursor!)}>加载更多</Button>}
    </Space>
    <SensitiveOperationModal open={grant} operation={operation} title="授权审核共享案例" description="请输入二次授权验证码。"
      onClose={() => setGrant(false)} onAuthorized={async () => { await load(); }} />
  </Card>;
}
