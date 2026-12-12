import { Alert, Button, Card, Form, Input, Select, Space } from "antd";
import { useEffect, useRef, useState } from "react";
import { adminPath, ApiError, requestJson } from "../lib/admin-api-client";
import { SensitiveOperationModal } from "./sensitive-operation-modal";

type Provider = "gitee" | "github";

interface Summary {
  provider: Provider;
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
    provider: Provider;
    repository: string | null;
    branch: string | null;
    token: string | null;
  };
}

const path = adminPath("/apps/lighttick/managed-repository");
const operation = "lighttick.managed_repository.write";

const providers = {
  gitee: { name: "Gitee", tokenUrl: "https://gitee.com/profile/personal_access_tokens",
    permissions: "勾选仓库（projects）权限，并确认令牌所属账号能向目标分支提交文件。" },
  github: { name: "GitHub", tokenUrl: "https://github.com/settings/personal-access-tokens/new",
    permissions: "创建细粒度访问令牌，仅授权选中的私有仓库，并设置 Contents 为 Read and write。" },
};

export function ManagedRepositoryCard({ lighttickEnabled }: { lighttickEnabled: boolean }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [provider, setProvider] = useState<Provider>("gitee");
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
    setProvider(value.provider ?? "gitee");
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
        provider: remove ? summary.provider ?? "gitee" : provider,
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
        text: current.configured ? "已保存默认仓库。已确认仓库为私有且目标分支可读。后续发布的新版本会进入存档队列。" : "已停用默认仓库。课程继续保存在 LightTick。",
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

  const selected = providers[provider];
  const targetUnchanged = summary?.configured && (summary.provider ?? "gitee") === provider &&
    repository.trim() === summary.repository && branch.trim() === summary.branch;
  return (
    <Card title="LightTick 默认内容仓库">
      <Space orientation="vertical" style={{ width: "100%" }}>
        <p>为使用默认存储的用户集中配置仓库。课程大纲和课节正文发布后，LightTick 自动存入加密副本。用户只需登录 LightTick，无需设置个人令牌。</p>
        <p>先在所选平台创建私有仓库，初始化一个允许提交文件的分支。更换仓库后，新发布的内容存入新仓库，历史内容留在原仓库。</p>
        {!lighttickEnabled && <Alert showIcon type="info" message="可以先保存仓库配置。LightTick 和课程功能启用后，才会开始处理课程存档。" />}
        <p>{selected.permissions}</p>
        <a href={selected.tokenUrl} target="_blank" rel="noreferrer">去 {selected.name} 创建访问令牌（新标签页）</a>
        <p>{summary?.configured ? "已配置" : summary ? "尚未配置" : "正在核对配置"}{summary && ` · 版本 ${summary.revision}`}</p>
        {message && <Alert showIcon type={message.type} message={message.text} />}
        <Form layout="vertical" onFinish={() => prepare()} disabled={!!pending || !summary}>
          <Form.Item label="仓库平台" htmlFor="managed-repository-provider">
            <Select id="managed-repository-provider" value={provider} onChange={value => {
              setProvider(value);
              setToken("");
            }} options={[{ label: "Gitee", value: "gitee" }, { label: "GitHub", value: "github" }]} />
          </Form.Item>
          <Form.Item label={selected.name + " 私有仓库"} htmlFor="managed-repository-repository">
            <Input id="managed-repository-repository" value={repository} maxLength={160} placeholder="owner/repository"
              onChange={event => setRepository(event.target.value)} />
          </Form.Item>
          <Form.Item label="存档分支" htmlFor="managed-repository-branch">
            <Input id="managed-repository-branch" value={branch} maxLength={160} placeholder="例如 master"
              onChange={event => setBranch(event.target.value)} />
          </Form.Item>
          <Form.Item label={selected.name + " 访问令牌"} htmlFor="managed-repository-token"
            extra={targetUnchanged ? "留空沿用当前令牌。令牌加密保存在 Zook。" : "首次配置或更换平台、仓库、分支时填写。令牌加密保存在 Zook。"}>
            <Input.Password id="managed-repository-token" autoComplete="new-password" maxLength={1000}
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
        title={pending?.body.repository === null ? "确认停用平台默认仓库" : "确认保存平台默认仓库"}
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
