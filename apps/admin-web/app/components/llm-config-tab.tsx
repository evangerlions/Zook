import { CopyOutlined } from "@ant-design/icons";
import { Button, Collapse, Input, Select, Segmented } from "antd";

import { Field, ToggleField } from "./field";
import { JsonEditor } from "./json-editor";
import { JsonPreview } from "./json-preview";
import { LlmModelsEditor, LlmProvidersEditor } from "./llm-config-list-editors";
import { LlmConfigSaveDock } from "./llm-config-save-dock";
import { RevisionHistoryDock } from "./revision-history-dock";
import { RevisionList } from "./revision-list";
import { toModelKindLabel } from "../lib/llm-config";
import type {
  AdminLlmServiceDocument,
  LlmConfigDraft,
  LlmModelDraft,
} from "../lib/types";

const LLM_CONFIG_MODE_OPTIONS: Array<{ label: string; value: "form" | "raw" }> = [
  { label: "表单", value: "form" },
  { label: "RAW JSON", value: "raw" },
];

const CONFIG_SUB_TABS: Array<{ label: string; value: "providers" | "models" }> = [
  { label: "供应商", value: "providers" },
  { label: "模型与路由", value: "models" },
];

interface LlmConfigTabProps {
  activeConfigError: string;
  allCollapsed: boolean;
  collapsedModels: Set<string>;
  configMode: "form" | "raw";
  configSubTab: "providers" | "models";
  document: AdminLlmServiceDocument | null;
  draft: LlmConfigDraft;
  draftValidationError: string;
  historyExpanded: boolean;
  loadingConfig: boolean;
  onBackToLatest: () => void;
  onConfigModeChange: (value: "form" | "raw") => void;
  onConfigSubTabChange: (value: "providers" | "models") => void;
  onCopyPreview: () => void;
  onDraftChange: (updater: (current: LlmConfigDraft) => LlmConfigDraft) => void;
  onRawValueChange: (value: string) => void;
  onRefresh: () => void;
  onRequestSave: () => void;
  onRestoreRevision: (revision: number) => void;
  onSelectRevision: (revision: number) => void;
  onToggleAllModels: () => void;
  onToggleHistory: () => void;
  onToggleModel: (modelKey: string) => void;
  previewValue: unknown;
  rawValidationError: string;
  rawValue: string;
  restoringRevision: number | null;
  saving: boolean;
}

export function LlmConfigTab({
  activeConfigError,
  allCollapsed,
  collapsedModels,
  configMode,
  configSubTab,
  document,
  draft,
  draftValidationError,
  historyExpanded,
  loadingConfig,
  onBackToLatest,
  onConfigModeChange,
  onConfigSubTabChange,
  onCopyPreview,
  onDraftChange,
  onRawValueChange,
  onRefresh,
  onRequestSave,
  onRestoreRevision,
  onSelectRevision,
  onToggleAllModels,
  onToggleHistory,
  onToggleModel,
  previewValue,
  rawValidationError,
  rawValue,
  restoringRevision,
  saving,
}: LlmConfigTabProps) {
  const chatModelOptions = draft.models.filter((item) => item.key && item.kind === "chat");

  return (
    <div className="stack llm-config-page">
      <section className="surface-card collapse-card">
        <Collapse
          className="config-collapse"
          defaultActiveKey={[]}
          items={[
            {
              key: "structure-preview",
              label: (
                <span>
                  结构预览
                  {activeConfigError ? null : (
                    <Button
                      icon={<CopyOutlined />}
                      onClick={(event) => {
                        event.stopPropagation();
                        onCopyPreview();
                      }}
                      size="small"
                      style={{ marginLeft: 8 }}
                      type="text"
                    />
                  )}
                </span>
              ),
              children: activeConfigError ? (
                <div className="empty-state">当前配置还没有通过校验，暂时无法生成结构预览。</div>
              ) : (
                <JsonPreview value={previewValue} />
              ),
            },
          ]}
        />
      </section>

      <div className={`page-grid page-grid--config${historyExpanded ? "" : " is-history-collapsed"}`}>
        <section className="surface-card">
          <div className="card-header">
            <div>
              <h2>路由配置</h2>
              <p>维护供应商、模型和 route 三层结构。启用中的 route 权重和必须等于 100。</p>
            </div>
            <div className="button-row">
              {!document?.isLatest ? (
                <Button onClick={onBackToLatest}>
                  回到最新
                </Button>
              ) : null}
              <Button onClick={onRefresh}>
                刷新
              </Button>
            </div>
          </div>

          {loadingConfig ? <p className="meta-text">正在加载 LLM 配置...</p> : null}

          <div className="stack">
            <div className="config-mode-toolbar">
              <Segmented
                className="range-segmented"
                onChange={(value) => onConfigModeChange(value as "form" | "raw")}
                options={LLM_CONFIG_MODE_OPTIONS}
                value={configMode}
              />
              <span className="meta-chip">{activeConfigError ? "校验待修正" : "校验通过"}</span>
            </div>

            {configMode === "form" ? (
              <LlmFormConfigEditor
                allCollapsed={allCollapsed}
                chatModelOptions={chatModelOptions}
                collapsedModels={collapsedModels}
                configSubTab={configSubTab}
                document={document}
                draft={draft}
                draftValidationError={draftValidationError}
                onConfigSubTabChange={onConfigSubTabChange}
                onDraftChange={onDraftChange}
                onToggleAllModels={onToggleAllModels}
                onToggleModel={onToggleModel}
              />
            ) : (
              <label className="field">
                <span className="field-label">RAW JSON</span>
                <JsonEditor
                  onChange={onRawValueChange}
                  readOnly={loadingConfig || saving}
                  value={rawValue}
                />
                <small className="field-hint">
                  直接编辑标准 JSON。旧 JSON 缺少上游请求头设置时，保留页面所加载版本的对应设置。`timeoutMs`、`weight` 等数值字段请保持为 number，不要写成字符串。
                </small>
                {rawValidationError ? (
                  <small className="form-error">{rawValidationError}</small>
                ) : (
                  <small className="field-hint">保存前会按当前规则重新标准化，避免把结构写乱。</small>
                )}
              </label>
            )}

          </div>
        </section>

        <RevisionHistoryDock
          expanded={historyExpanded}
          onToggle={onToggleHistory}
        >
          <RevisionList
            activeRevision={document?.revision}
            compact
            latestRevision={document?.revisions?.[0]?.revision}
            loadingRevision={restoringRevision}
            onRestore={onRestoreRevision}
            onSelect={onSelectRevision}
            revisions={document?.revisions ?? []}
          />
        </RevisionHistoryDock>
      </div>

      <LlmConfigSaveDock
        disabled={!document || saving || loadingConfig || Boolean(activeConfigError)}
        loading={saving}
        onSave={onRequestSave}
        revision={document?.revision}
        validationError={activeConfigError}
      />
    </div>
  );
}

function LlmFormConfigEditor({
  allCollapsed,
  chatModelOptions,
  collapsedModels,
  configSubTab,
  document,
  draft,
  draftValidationError,
  onConfigSubTabChange,
  onDraftChange,
  onToggleAllModels,
  onToggleModel,
}: Pick<LlmConfigTabProps, "allCollapsed" | "collapsedModels" | "configSubTab" | "document" | "draft" | "draftValidationError" | "onConfigSubTabChange" | "onDraftChange" | "onToggleAllModels" | "onToggleModel"> & {
  chatModelOptions: LlmModelDraft[];
}) {
  return (
    <>
      <div className="llm-global-grid">
        <ToggleField
          checked={draft.enabled}
          hint="关闭后不会参与默认路由。"
          label="启用 LLM 服务"
          onChange={(value) => onDraftChange((current) => ({ ...current, enabled: value }))}
        />

        <ToggleField
          checked={draft.routeCircuitBreaker.enabled}
          hint="明确余额不足时立即熔断当前聊天路由。后台会探测同一供应商实例的其他已启用聊天路由，仅熔断探测失败的路由。BAI、OpenRouter、百炼 Token Plan 和方舟 Agent Plan 支持识别余额或额度不足。其他流式故障在首个有效 chunk 前累计 4 次（24 小时内）会触发后台确认。关闭开关会解除熔断。"
          label="启用上游路由熔断"
          onChange={(value) => onDraftChange((current) => ({
            ...current,
            routeCircuitBreaker: { ...current.routeCircuitBreaker, enabled: value },
          }))}
        />

        <ToggleField
          checked={draft.emailAlerts.llmEnabled}
          hint="控制 LLM 小时成功率与正式熔断告警邮件；不影响指标或熔断本身。"
          label="发送 LLM 告警邮件"
          onChange={(value) => onDraftChange((current) => ({
            ...current,
            emailAlerts: { ...current.emailAlerts, llmEnabled: value },
          }))}
        />

        <ToggleField
          checked={draft.emailAlerts.aiNovelFeedbackEnabled}
          hint="控制 AINovel 新反馈邮件；不影响反馈保存和后台列表。"
          label="发送 AINovel 反馈邮件"
          onChange={(value) => onDraftChange((current) => ({
            ...current,
            emailAlerts: { ...current.emailAlerts, aiNovelFeedbackEnabled: value },
          }))}
        />

        <Field hint="启用状态下必须选择一个存在的模型。" label="默认模型">
          <Select
            onChange={(value) => onDraftChange((current) => ({ ...current, defaultModelKey: value }))}
            options={[
              { label: "请选择", value: "" },
              ...chatModelOptions.map((item) => ({
                label: `${item.label || item.key} (${toModelKindLabel(item.kind)})`,
                value: item.key,
              })),
            ]}
            value={draft.defaultModelKey}
          />
        </Field>
      </div>

      <section className="config-item llm-proxy-config">
        <div className="config-item-header">
          <div className="config-item-title">
            <h3>上游请求头</h3>
          </div>
        </div>
        <ToggleField
          checked={draft.upstreamHeaders.enabled}
          hint="默认开启。关闭后停止附加 Codex 上游请求头及匿名请求追踪信息；不影响认证、路由或既有诊断头。"
          label="发送 Codex 上游请求头"
          onChange={(enabled) => onDraftChange((current) => ({
            ...current,
            upstreamHeaders: { ...current.upstreamHeaders, enabled },
          }))}
        />
        <Field hint="总开关开启时，仅这些实例不附加新请求头。按供应商 Key 匹配，不影响同类型的其他实例。" label="供应商黑名单">
          <Select
            allowClear
            mode="multiple"
            onChange={(providerBlacklist) => onDraftChange((current) => ({
              ...current,
              upstreamHeaders: { ...current.upstreamHeaders, providerBlacklist },
            }))}
            options={draft.providers.filter(({ key }) => key.trim()).map(({ key, label }) => ({
              label: label.trim() ? `${label} (${key.trim()})` : key.trim(),
              value: key.trim(),
            }))}
            placeholder="选择不发送新请求头的供应商"
            value={draft.upstreamHeaders.providerBlacklist}
          />
        </Field>
      </section>

      <section className="config-item llm-proxy-config">
        <div className="config-item-header">
          <div className="config-item-title">
            <h3>OpenRouter 透明代理</h3>
          </div>
        </div>
        <ToggleField
          checked={draft.openRouter.useTransparentProxy}
          hint="仅拦截发往 openrouter.ai 的请求；Secret 缺失时继续直连。"
          label="默认走透明代理"
          onChange={(value) => onDraftChange((current) => ({
            ...current,
            openRouter: { ...current.openRouter, useTransparentProxy: value },
          }))}
        />
        <div className="config-form-grid">
          <Field className="field--full" hint="默认 https://oa.zimozone.com" label="代理 Base URL">
            <Input
              onChange={(event) => onDraftChange((current) => ({
                ...current,
                openRouter: {
                  ...current.openRouter,
                  transparentProxyBaseUrl: event.target.value,
                },
              }))}
              value={draft.openRouter.transparentProxyBaseUrl}
            />
          </Field>
          <Field hint="对应代理服务端 PROXY_HMAC_KEY_ID" label="HMAC Key ID">
            <Input
              onChange={(event) => onDraftChange((current) => ({
                ...current,
                openRouter: {
                  ...current.openRouter,
                  transparentProxyKeyId: event.target.value,
                },
              }))}
              placeholder="server-a"
              value={draft.openRouter.transparentProxyKeyId}
            />
          </Field>
          <Field hint="PASSWORDS 中保存 32-byte Base64URL HMAC secret 的 key" label="HMAC Secret key">
            <Input
              onChange={(event) => onDraftChange((current) => ({
                ...current,
                openRouter: {
                  ...current.openRouter,
                  transparentProxyHmacSecretKey: event.target.value,
                },
              }))}
              placeholder="openrouter.proxy.hmac_secret"
              value={draft.openRouter.transparentProxyHmacSecretKey}
            />
          </Field>
        </div>
      </section>

      <div className="config-sub-tabs">
        {CONFIG_SUB_TABS.map((item) => (
          <button
            className={`config-sub-tab ${configSubTab === item.value ? "is-active" : ""}`}
            key={item.value}
            onClick={() => onConfigSubTabChange(item.value)}
            type="button"
          >
            {item.label}
            <span className="config-sub-tab-count">
              {item.value === "providers" ? draft.providers.length : draft.models.length}
            </span>
          </button>
        ))}
      </div>

      {configSubTab === "providers" ? (
        <LlmProvidersEditor draft={draft} onDraftChange={onDraftChange} />
      ) : (
        <LlmModelsEditor
          allCollapsed={allCollapsed}
          collapsedModels={collapsedModels}
          document={document}
          draft={draft}
          onDraftChange={onDraftChange}
          onToggleAllModels={onToggleAllModels}
          onToggleModel={onToggleModel}
        />
      )}

      {draftValidationError ? <p className="form-error">{draftValidationError}</p> : null}
    </>
  );
}
