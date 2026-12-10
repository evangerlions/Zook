import { Alert, Button, Card, Form, Input, Space } from "antd";
import { useEffect, useRef, useState } from "react";
import { adminPath, ApiError, requestJson } from "../lib/admin-api-client";
import { SensitiveOperationModal } from "./sensitive-operation-modal";

interface Summary {
  revision: number;
  repository: string | null;
  branch: string | null;
  configured: boolean;
  updated_at: string | null;
}

interface Request {
  key: string;
  body: {
    base_revision: number;
    repository: string | null;
    branch: string | null;
    token: string | null;
  };
}

const path = adminPath("/apps/lighttick/managed-repository");
const operation = "lighttick.managed_repository.write";

export function ManagedRepositoryCard() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [repository, setRepository] = useState("");
  const [branch, setBranch] = useState("");
  const [token, setToken] = useState("");
  const [pending, setPending] = useState<Request | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const recoverable = useRef(false);

  function adopt(value: Summary) {
    setSummary(value);
    setRepository(value.repository ?? "");
    setBranch(value.branch ?? "");
    setToken("");
  }

  useEffect(() => {
    let current = true;
    void requestJson<Summary>(path).then(value => {
      if (current) adopt(value);
    }, () => {
      if (current) setMessage({ type: "error", text: "无法读取默认仓库配置，请刷新页面重试。" });
    });
    return () => { current = false; };
  }, []);

  function prepare(remove = false) {
    if (!summary || pending) return;
    recoverable.current = false;
    setPending({
      key: crypto.randomUUID(),
      body: {
        base_revision: summary.revision,
        repository: remove ? null : repository.trim(),
        branch: remove ? null : branch.trim(),
        token: remove ? null : token.trim() || null,
      },
    });
    setAuthOpen(true);
  }

  async function save() {
    if (!pending) return;
    setBusy(true);
    try {
      await requestJson<Summary>(path, {
        method: "PUT", headers: { "Idempotency-Key": pending.key }, body: pending.body,
      });
      const current = await requestJson<Summary>(path);
      adopt(current);
      setPending(null);
      setMessage({
        type: "success",
        text: current.configured ? "已保存当前默认仓库。保存时校验了仓库可见性和分支读取权限。" : "已停用默认仓库。课程继续保存在 LightTick。",
      });
    } catch (error) {
      if (error instanceof ApiError && [400, 409, 422].includes(error.statusCode)) {
        recoverable.current = false;
        setPending(null);
        setMessage({ type: "error", text: error.statusCode === 409 ? "配置已变化，请刷新页面后重试。" : error.message });
      } else {
        recoverable.current = true;
        setMessage({ type: "error", text: "提交结果尚未确认。请在此页重试同一请求。" });
      }
    } finally {
      setBusy(false);
    }
  }

  const targetUnchanged = summary?.configured &&
    repository.trim() === summary.repository && branch.trim() === summary.branch;
  return (
    <Card title="LightTick 默认内容仓库（Gitee）">
      <Space direction="vertical" style={{ width: "100%" }}>
        <p>在此配置平台托管的 Gitee 私有仓库。用户可以把已发布的课程存档到这里，无需申请令牌。请限制 Gitee 仓库成员，仅授权负责存档运维的人员。</p>
        <p>先在 Gitee 初始化目标分支，并生成具有仓库（projects）权限的私人令牌。令牌持有者需要能向该分支提交文件。</p>
        <a href="https://gitee.com/profile/personal_access_tokens" target="_blank" rel="noreferrer">去 Gitee 创建私人令牌（新标签页）</a>
        <p>{summary?.configured ? "已配置" : summary ? "尚未配置" : "正在核对配置"}{summary && ` · 版本 ${summary.revision}`}</p>
        {message && <Alert showIcon type={message.type} message={message.text} />}
        <Form layout="vertical" onFinish={() => prepare()} disabled={!!pending || !summary}>
          <Form.Item label="Gitee 私有仓库" htmlFor="managed-gitee-repository">
            <Input id="managed-gitee-repository" value={repository} maxLength={160} placeholder="owner/repository"
              onChange={event => setRepository(event.target.value)} />
          </Form.Item>
          <Form.Item label="存档分支" htmlFor="managed-gitee-branch">
            <Input id="managed-gitee-branch" value={branch} maxLength={160} placeholder="例如 master"
              onChange={event => setBranch(event.target.value)} />
          </Form.Item>
          <Form.Item label="Gitee 私人令牌" htmlFor="managed-gitee-token"
            extra={targetUnchanged ? "留空沿用当前令牌。令牌加密保存在 Zook。" : "首次配置或更换仓库与分支时填写。令牌加密保存在 Zook。"}>
            <Input.Password id="managed-gitee-token" autoComplete="new-password" maxLength={1000}
              value={token} onChange={event => setToken(event.target.value)} />
          </Form.Item>
          <Space wrap>
            <Button type="primary" htmlType="submit" disabled={!repository.trim() || !branch.trim() || (!targetUnchanged && !token.trim())}>
              校验并保存
            </Button>
            <Button danger disabled={!summary?.configured} onClick={() => prepare(true)}>停用默认仓库</Button>
          </Space>
        </Form>
        {pending && !authOpen && <Button loading={busy} onClick={() => setAuthOpen(true)}>重试原请求</Button>}
      </Space>
      <SensitiveOperationModal open={authOpen} operation={operation}
        title={pending?.body.repository === null ? "确认停用平台 Gitee 仓库" : "确认保存平台 Gitee 仓库"}
        description="请验证管理员身份。"
        onAuthorized={save}
        onClose={() => {
          setAuthOpen(false);
          if (!recoverable.current) setPending(null);
        }}
      />
    </Card>
  );
}
