import { storyIdeasError } from "../../../../src/shared/story-ideas.ts";
import { StoryIdeasEditor } from "../components/story-ideas-editor";
import { CloudSyncSettings } from "../components/cloud-sync-settings";
import { Button, Collapse, Input } from "antd";
import { useEffect, useMemo, useState } from "react";

import { JsonEditor } from "../components/json-editor";
import { JsonPreview } from "../components/json-preview";
import { RevisionHistoryDock } from "../components/revision-history-dock";
import { RevisionList } from "../components/revision-list";
import { SaveConfirmModal } from "../components/save-confirm-modal";
import { adminApi } from "../lib/admin-api";
import { useAdminSession } from "../lib/admin-session";
import { formatApiError, formatTimestamp, makeNotice } from "../lib/format";
import { parseConfigText, safeParseJson } from "../lib/json";
import type { AdminConfigDocument } from "../lib/types";

export default function ConfigRoute() {
  const {
    apps,
    selectedAppId,
    reloadBootstrap,
    setNotice,
    clearNotice,
    completeWorkspaceTransition,
  } = useAdminSession();

  const selectedApp = apps.find((item) => item.appId === selectedAppId) ?? null;
  const [document, setDocument] = useState<AdminConfigDocument | null>(null);
  const [value, setValue] = useState("");
  const [originalValue, setOriginalValue] = useState("");
  const [desc, setDesc] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [restoringRevision, setRestoringRevision] = useState<number | null>(null);
  const [editorError, setEditorError] = useState("");
  const [historyExpanded, setHistoryExpanded] = useState(true);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [restoreRevision, setRestoreRevision] = useState<number | null>(null);
  const [restoreDesc, setRestoreDesc] = useState("");
  const [restoreOldValue, setRestoreOldValue] = useState("");
  const [restoreNewValue, setRestoreNewValue] = useState("");
  const previewValue = useMemo(() => safeParseJson(value), [value]);

  async function loadLatest() {
    if (!selectedAppId) {
      setDocument(null);
      setValue("");
      setOriginalValue("");
      setDesc("");
      setEditorError("");
      completeWorkspaceTransition();
      return;
    }

    setLoading(true);
    try {
      const payload = await adminApi.getConfig(selectedAppId);
      setDocument(payload);
      setValue(payload.rawJson);
      setOriginalValue(payload.rawJson);
      setDesc("");
      setEditorError("");
    } finally {
      setLoading(false);
      completeWorkspaceTransition();
    }
  }

  useEffect(() => {
    void loadLatest();
  }, [selectedAppId]);

  async function handleViewRevision(revision: number) {
    if (!selectedAppId) {
      return;
    }

    setLoading(true);
    try {
      const payload = await adminApi.getConfigRevision(selectedAppId, revision);
      setDocument(payload);
      setValue(payload.rawJson);
      setEditorError("");
    } catch (error) {
      setNotice(makeNotice("error", formatApiError(error)));
    } finally {
      setLoading(false);
    }
  }

  async function handleRequestRestoreRevision(revision: number) {
    if (!selectedAppId) {
      return;
    }

    setRestoringRevision(revision);
    clearNotice();
    try {
      const [latestPayload, revisionPayload] = await Promise.all([
        adminApi.getConfig(selectedAppId),
        adminApi.getConfigRevision(selectedAppId, revision),
      ]);
      setRestoreRevision(revision);
      setRestoreOldValue(latestPayload.rawJson);
      setRestoreNewValue(revisionPayload.rawJson);
      setRestoreDesc(`回滚到版本 R${revision}`);
      setRestoreModalOpen(true);
    } catch (error) {
      setNotice(makeNotice("error", formatApiError(error)));
    } finally {
      setRestoringRevision(null);
    }
  }

  async function handleConfirmRestoreRevision() {
    if (!selectedAppId || !restoreRevision) {
      return;
    }

    setRestoringRevision(restoreRevision);
    clearNotice();
    try {
      const payload = await adminApi.restoreConfig(selectedAppId, restoreRevision, restoreDesc.trim() || undefined);
      setDocument(payload);
      setValue(payload.rawJson);
      setOriginalValue(payload.rawJson);
      setDesc("");
      setEditorError("");
      setRestoreModalOpen(false);
      setRestoreRevision(null);
      setRestoreDesc("");
      await reloadBootstrap();
      setNotice(makeNotice("success", `已恢复到版本 R${restoreRevision}。`));
    } catch (error) {
      setNotice(makeNotice("error", formatApiError(error)));
    } finally {
      setRestoringRevision(null);
    }
  }

  function openSaveModal() {
    if (!selectedAppId) {
      setNotice(makeNotice("error", "请先选择一个 App。"));
      return;
    }

    try {
      const draft = parseConfigText(value);
      const issue = selectedAppId === "ai_novel" && storyIdeasError(draft);
      if (issue) {
        if (issue.locale === "bookCoverIds") throw new Error("请选择有效且不重复的新书封面。");
        throw new Error(issue.row
          ? `开书灵感（${issue.locale}）第 ${issue.row} 行有误。请检查背景、题材格式、空白或重复的提示词。`
          : `请检查开书灵感的语言配置（${issue.locale || "storyIdeasI18n"}）。`);
      }
      setEditorError("");
      setSaveModalOpen(true);
    } catch (error) {
      const message = formatApiError(error);
      setEditorError(message);
      setNotice(makeNotice("error", message));
    }
  }

  async function handleConfirmSave() {
    if (!selectedAppId) {
      return;
    }

    setSaving(true);
    clearNotice();
    try {
      const parsed = parseConfigText(value);
      const normalized = JSON.stringify(parsed, null, 2);
      const payload = await adminApi.updateConfig(selectedAppId, normalized, desc.trim() || undefined);
      setDocument(payload);
      setValue(payload.rawJson);
      setOriginalValue(payload.rawJson);
      setDesc("");
      setEditorError("");
      setSaveModalOpen(false);
      await reloadBootstrap();
      setNotice(makeNotice("success", "配置已保存。"));
    } catch (error) {
      const message = formatApiError(error);
      setNotice(makeNotice("error", message));
    } finally {
      setSaving(false);
    }
  }

  if (!selectedApp) {
    return (
      <section className="empty-state">
        请先在“应用管理”中创建或选择一个 App，再编辑它的 `admin.delivery_config`。
      </section>
    );
  }

  return (
    <section className="stack">
      <header className="page-header">
        <div>
          <h1>配置管理</h1>
          <p>当前项目空间为 {selectedApp.appName}，这里直接编辑 `admin.delivery_config` 的 JSON 配置与版本说明。</p>
        </div>
      </header>

      {selectedAppId === "ai_novel" && <CloudSyncSettings />}
      <section className="surface-card collapse-card">
        <Collapse
          className="config-collapse"
          defaultActiveKey={[]}
          items={[
            {
              key: "structure-preview",
              label: "结构预览",
              children: editorError ? (
                <div className="empty-state">JSON 语法错误，暂时无法预览。</div>
              ) : (
                <JsonPreview value={previewValue} />
              ),
            },
          ]}
        />
      </section>

      <div className={`page-grid page-grid--config${historyExpanded ? "" : " is-history-collapsed"}`}>
        <section className="editor-card">
          <div className="card-header">
            <div>
              <h2>{selectedApp.appName}</h2>
              <p className="mono">{selectedApp.appId}</p>
            </div>
            <div className="top-actions">
              <span className="meta-chip">
                {document?.revision ? `R${document.revision}` : "未保存"}
              </span>
              <span className="meta-chip">{formatTimestamp(document?.updatedAt)}</span>
              {!document?.isLatest ? (
                <Button onClick={() => void loadLatest()} type="default">
                  回到最新
                </Button>
              ) : null}
            </div>
          </div>

          <div className="stack">
            {selectedAppId === "ai_novel" && <StoryIdeasEditor value={previewValue} disabled={loading} onChange={setValue} />}
            <label className="field">
              <span className="field-label">JSON 配置</span>
              <JsonEditor
                onChange={(nextValue) => {
                  setValue(nextValue);
                  try {
                    parseConfigText(nextValue);
                    setEditorError("");
                  } catch (error) {
                    setEditorError(formatApiError(error));
                  }
                }}
                readOnly={loading}
                value={value}
              />
              <small className="field-hint">支持直接粘贴 JSON，保存时会自动做标准化格式化。</small>
              {editorError ? <small className="form-error">{editorError}</small> : null}
            </label>

            <div className="button-row">
              <Button disabled={loading} onClick={openSaveModal} size="large" type="primary">
                保存配置
              </Button>
              <Button disabled={loading} onClick={() => void loadLatest()} size="large" type="default">
                刷新最新
              </Button>
            </div>
          </div>
        </section>

        <RevisionHistoryDock
          expanded={historyExpanded}
          onToggle={() => setHistoryExpanded((current) => !current)}
        >
          <RevisionList
            activeRevision={document?.revision}
            compact
            latestRevision={document?.revisions?.[0]?.revision}
            loadingRevision={restoringRevision}
            onRestore={(revision) => void handleRequestRestoreRevision(revision)}
            onSelect={(revision) => void handleViewRevision(revision)}
            revisions={document?.revisions ?? []}
          />
        </RevisionHistoryDock>
      </div>

      <SaveConfirmModal
        desc={desc}
        descPlaceholder="例如：新增投递渠道白名单"
        loading={saving}
        newValue={value}
        oldValue={originalValue}
        onCancel={() => setSaveModalOpen(false)}
        onConfirm={() => void handleConfirmSave()}
        onDescChange={setDesc}
        open={saveModalOpen}
        title="保存配置"
      />
      <SaveConfirmModal
        desc={restoreDesc}
        descPlaceholder="例如：误修改后回滚到稳定版本"
        loading={Boolean(restoreRevision) && restoringRevision === restoreRevision}
        newValue={restoreNewValue}
        oldValue={restoreOldValue}
        onCancel={() => {
          setRestoreModalOpen(false);
          setRestoreRevision(null);
          setRestoreDesc("");
        }}
        onConfirm={() => void handleConfirmRestoreRevision()}
        onDescChange={setRestoreDesc}
        okText="确认回滚"
        open={restoreModalOpen}
        title={restoreRevision ? `确认回滚到版本 R${restoreRevision}` : "确认回滚"}
        autoGenerateDesc={false}
      />
    </section>
  );
}
