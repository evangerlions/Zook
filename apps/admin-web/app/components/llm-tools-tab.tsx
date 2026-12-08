import { Alert, Card, Col, Flex, Row, Select, Statistic, Table } from "antd";
import { useEffect, useState } from "react";

import { adminPath, requestJson } from "../lib/admin-api-client";
import { useAdminSession } from "../lib/admin-session";
import { formatApiError } from "../lib/format";
import type { LlmMetricsRange } from "../lib/types";

const DEFAULT_APP = "ai_novel";
const RANGE_OPTIONS: LlmMetricsRange[] = ["24h", "48h", "7d", "30d"];

interface UsageCount {
  name: string;
  count: number;
}

interface ToolUsageReport {
  scenes: string[];
  totalToolExecutions: number;
  totalSkillLoads: number;
  distinctTools: number;
  distinctSkills: number;
  tools: UsageCount[];
  skills: UsageCount[];
}

interface UsageQueryState {
  query: string;
  report?: ToolUsageReport;
  error?: string;
}

function useToolUsage(appId: string, range: LlmMetricsRange, scene: string) {
  const params = new URLSearchParams({ appId, range });
  if (scene) params.set("scene", scene);
  const query = params.toString();
  const [state, setState] = useState<UsageQueryState>();
  const sceneOptionsKey = `${appId}:${range}`;
  const [sceneOptions, setSceneOptions] = useState<{ key: string; values: string[] }>();

  useEffect(() => {
    const controller = new AbortController();
    void requestJson<ToolUsageReport>(
      adminPath(`/apps/common/llm-service/tool-usage?${query}`),
      { signal: controller.signal },
    ).then((report) => {
      if (controller.signal.aborted) return;
      setState({ query, report });
      setSceneOptions({ key: sceneOptionsKey, values: report.scenes });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setState({ query, error: formatApiError(error) });
    });
    return () => controller.abort();
  }, [query, sceneOptionsKey]);

  return {
    report: state?.query === query ? state.report : undefined,
    error: state?.query === query ? state.error : undefined,
    loading: state?.query !== query,
    scenes: sceneOptions?.key === sceneOptionsKey ? sceneOptions.values : [],
  };
}

export function LlmToolsTab() {
  const { apps } = useAdminSession();
  const [appId, setAppId] = useState(DEFAULT_APP);
  const [range, setRange] = useState<LlmMetricsRange>("48h");
  const [scene, setScene] = useState("");
  const { report, error, loading, scenes } = useToolUsage(appId, range, scene);
  const appOptions = apps.map((app) => ({
    value: app.appId,
    label: app.appId === DEFAULT_APP ? "AINovel" : app.appName,
  }));
  if (!appOptions.some((option) => option.value === DEFAULT_APP)) {
    appOptions.unshift({ value: DEFAULT_APP, label: "AINovel" });
  }

  const sceneChoices = scene && !scenes.includes(scene) ? [...scenes, scene] : scenes;

  return (
    <section className="stack llm-dashboard" aria-label="工具与技能用量">
      <Flex className="surface-card llm-filter-bar" gap={16} wrap="wrap" justify="start">
        <Flex gap={8} align="center">
          <label htmlFor="llm-tool-app">应用</label>
          <Select id="llm-tool-app" value={appId} options={appOptions} popupMatchSelectWidth={false} onChange={(value) => {
            setAppId(value);
            setScene("");
          }} />
        </Flex>
        <Flex gap={8} align="center">
          <label htmlFor="llm-tool-range">时间范围</label>
          <Select id="llm-tool-range" value={range}
            options={RANGE_OPTIONS.map((value) => ({ value, label: value }))}
            onChange={setRange}
          />
        </Flex>
        <Flex gap={8} align="center">
          <label htmlFor="llm-tool-scene">场景</label>
          <Select id="llm-tool-scene" value={scene} popupMatchSelectWidth={false} style={{ minWidth: 160 }}
            options={[{ value: "", label: "全部场景" }, ...sceneChoices.map((value) => ({ value, label: value }))]}
            onChange={setScene}
          />
        </Flex>
      </Flex>
      {error && <Alert type="error" showIcon message={error} />}
      <Row gutter={[12, 12]}>
        {[
          { title: "工具执行次数", value: report?.totalToolExecutions },
          { title: "技能加载次数", value: report?.totalSkillLoads },
          { title: "已用工具种类", value: report?.distinctTools },
          { title: "已用技能种类", value: report?.distinctSkills },
        ].map(({ title, value }) => (
          <Col key={title} xs={12} md={6}>
            <Card size="small"><Statistic title={title} value={value ?? "—"} loading={loading} /></Card>
          </Col>
        ))}
      </Row>
      <Row gutter={[12, 12]}>
        <UsageTable title="工具" countLabel="执行次数" rows={report?.tools} loading={loading} />
        <UsageTable title="技能" countLabel="加载次数" rows={report?.skills} loading={loading} />
      </Row>
    </section>
  );
}

function UsageTable({ title, countLabel, rows, loading }: {
  title: string;
  countLabel: string;
  rows?: UsageCount[];
  loading: boolean;
}) {
  return (
    <Col xs={24} lg={12}>
      <Card title={title} size="small">
        <Table<UsageCount>
          size="small"
          rowKey="name"
          loading={loading}
          dataSource={rows ?? []}
          pagination={false}
          locale={{ emptyText: "暂无记录" }}
          columns={[
            { title: "名称", dataIndex: "name" },
            { title: countLabel, dataIndex: "count", align: "right", render: (count: number) => count.toLocaleString() },
          ]}
        />
      </Card>
    </Col>
  );
}
