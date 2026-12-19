import {
  Alert,
  Button,
  Card,
  Empty,
  Select,
  Space,
  Spin,
  Tabs,
  Modal,
} from "antd";
import { useState, useEffect } from "react";
import { useAdminSession } from "../lib/admin-session";
import { adminPath, requestJson } from "../lib/admin-api-client";
import { formatApiError } from "../lib/format";
import { Overview } from "../components/sync-storage/overview";
import {
  Database,
  Membership,
  Health,
  Ranking,
} from "../components/sync-storage/details";
import type { Report } from "../components/sync-storage/metrics";
import "../components/sync-storage/storage.css";
export default function SyncStorage() {
  const { selectedAppId, completeWorkspaceTransition } = useAdminSession();
  useEffect(() => completeWorkspaceTransition(), [completeWorkspaceTransition]);
  return selectedAppId === "ai_novel" ? (
    <Page />
  ) : (
    <Alert type="info" title="请选择橘子写作项目空间。" />
  );
}
function Page() {
  const [region, choose] = useState("CN"),
    [help, explain] = useState(false);
  return (
    <section className="stack ss">
      <header className="page-header">
        <h1>云同步存储</h1>
        <Space wrap>
          <Select
            aria-label="账号区域"
            value={region}
            onChange={choose}
            options={[
              { value: "CN", label: "中国区" },
              { value: "GLOBAL", label: "全球区" },
              { value: "UNKNOWN", label: "未确定区域" },
            ]}
          />
          <Button onClick={() => explain(true)}>统计口径</Button>
        </Space>
      </header>
      <ReportView key={region} region={region} />
      <Modal
        open={help}
        title="统计口径"
        onCancel={() => explain(false)}
        footer={null}
      >
        <p>
          云端作品包含占用名额的作品，本地模式保留的云端副本也计入。回收站不占名额。
        </p>
        <p>
          单本和人均存储只计算未删除作品的变更、历史版本及关联对话。分位数为近似值。最新章节按对象最新保存记录统计。
        </p>
        <p>
          区域逻辑内容按 JSON
          文本字节统计，包含回收站、未关联的开书对话和删除记录。数据库物理占用单独统计。趋势使用每日最后一次采集值，按
          UTC 分日。
        </p>
      </Modal>
    </section>
  );
}
function ReportView({ region }: { region: string }) {
  const [tab, select] = useState("account"),
    [filter, set] = useState({ uid: "", book: "", pages: [""] });
  const [version, reload] = useState(0),
    [error, fail] = useState(""),
    [loading, busy] = useState(true);
  const [result, save] = useState<{ key: string; report: Report }>();
  const key = new URLSearchParams({
    region,
    group: tab === "book" ? "book" : "account",
    uid: filter.uid,
    book: filter.book,
    cursor: filter.pages.at(-1)!,
  }).toString();
  useEffect(() => {
    let active = true;
    busy(true);
    fail("");
    requestJson<Report>(adminPath("/apps/ai_novel/cloud-sync/storage?" + key))
      .then((report) => {
        if (active) save({ key, report });
      })
      .catch((e) => {
        if (active) fail(formatApiError(e));
      })
      .finally(() => {
        if (active) busy(false);
      });
    return () => {
      active = false;
    };
  }, [key, version]);
  const report = result?.report,
    s = report?.latest;
  function search(uid: string, book: string, books: boolean) {
    set({ uid, book, pages: [""] });
    select(books ? "book" : "account");
  }
  return (
    <>
      <div className="ss-row">
        <small>
          {s
            ? "最近汇总　" + s.at.slice(0, 19).replace("T", " ") + " UTC"
            : "每小时后台汇总"}
        </small>
        <Button loading={loading} onClick={() => reload((v) => v + 1)}>
          {error ? "重试" : "刷新"}
        </Button>
      </div>
      {error && (
        <Alert
          showIcon
          type="error"
          title={error}
          description={s ? "保留上次汇总。" : undefined}
        />
      )}
      {!result && loading && <Spin />}
      {report && !s && <Empty description="等待首次后台采集" />}
      {report && s && (
        <>
          {Date.now() - Date.parse(s.at) > 7200000 && (
            <Alert
              type="warning"
              showIcon
              title="汇总超过两小时未更新，请检查后台采集任务。"
            />
          )}
          {s.skipped > 0 && (
            <Alert
              showIcon
              type="warning"
              title={
                s.skipped + " 个账号未完成采集，数据可能缺失或保留上次结果"
              }
            />
          )}
          {s.overdue > 0 && (
            <Alert
              type="warning"
              showIcon
              title={s.overdue + " 本作品已过期，等待清理"}
            />
          )}
          <Overview report={report} s={s} />
          <Card>
            <Tabs
              activeKey={tab}
              onChange={(t) => {
                select(t);
                set({ uid: "", book: "", pages: [""] });
              }}
              items={[
                "账号排行",
                "作品排行",
                "使用与会员",
                "同步健康度",
                "数据库占用",
              ].map((label, i) => ({
                label,
                key: ["account", "book", "tier", "health", "db"][i],
              }))}
            />
            {tab === "db" ? (
              <Database s={s} />
            ) : tab === "tier" ? (
              <Membership s={s} />
            ) : tab === "health" ? (
              <Health s={s} h={report.health} />
            ) : result.key === key ? (
              <Ranking
                key={key}
                report={report}
                books={tab === "book"}
                uid={filter.uid}
                book={filter.book}
                onSearch={search}
                previous={filter.pages.length > 1}
                onPage={(next) =>
                  set({
                    ...filter,
                    pages: next
                      ? [...filter.pages, report.next!]
                      : filter.pages.slice(0, -1),
                  })
                }
              />
            ) : loading ? (
              <Spin />
            ) : (
              <Button onClick={() => search("", "", false)}>
                返回账号排行
              </Button>
            )}
          </Card>
        </>
      )}
    </>
  );
}
