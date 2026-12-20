import { Card, Segmented, Space, Empty } from "antd";
import { useState, useEffect, useRef } from "react";
import { init, use } from "echarts/core";
import { LineChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import {
  bytes,
  averages,
  period,
  type Report,
  type Usage,
  type Snapshot,
} from "./metrics";
use([LineChart, GridComponent, TooltipComponent, SVGRenderer]);

const kinds = [
  ["chapters", "章节最新版本", "#386bdf"],
  ["fields", "作品资料", "#7f60d6"],
  ["history", "历史版本与冲突", "#21a595"],
  ["chat", "AI 对话", "#56addb"],
  ["trash", "回收站", "#df923c"],
] as const;
export function Composition({ data }: { data: Usage }) {
  return (
    <>
      <div className="ss-bar">
        {kinds.map(([k, , color]) => (
          <span key={k} style={{ background: color, flex: data[k] }} />
        ))}
      </div>
      {kinds.map(([k, name, color]) => (
        <div className="ss-part" key={k}>
          <span>
            <i style={{ background: color }} />
            {name}
          </span>
          <b>{bytes(data[k])}</b>
          <small>
            {data.bytes ? ((100 * data[k]) / data.bytes).toFixed(1) + "%" : "—"}
          </small>
        </div>
      ))}
    </>
  );
}
type Metric = "bytes" | "books" | "physical";
function Trend({
  report,
  days,
  mode,
  setMode,
}: {
  report: Report;
  days: number;
  mode: Metric;
  setMode: (v: Metric) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ref.current) return;
    const el = ref.current,
      chart = init(el, undefined, { renderer: "svg" });
    const points = period(report.trend, days);
    const storage = mode !== "books";
    chart.setOption({
      grid: { left: 8, right: 20, bottom: 8, top: 18, containLabel: true },
      tooltip: {
        trigger: "axis",
        valueFormatter: (n: number) => (storage ? bytes(n) : String(n)),
      },
      xAxis: {
        type: "category",
        data: points.map((p) => p.date.slice(5)),
        boundaryGap: false,
        axisLabel: { hideOverlap: true },
      },
      yAxis: {
        type: "value",
        splitNumber: 4,
        minInterval: 1,
        axisLabel: {
          formatter: (n: number) => (storage ? bytes(n) : String(n)),
        },
      },
      series: [
        {
          type: "line",
          name:
            mode === "physical"
              ? "全库同步表"
              : storage
                ? "逻辑内容"
                : "云端作品",
          showSymbol: days <= 7,
          areaStyle: { opacity: 0.07 },
          color: "#386bdf",
          data: points.map((p) => p.value?.[mode] ?? null),
        },
      ],
    });
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(el);
    return () => {
      observer.disconnect();
      chart.dispose();
    };
  }, [report, days, mode]);
  return (
    <Card
      title="趋势"
      extra={
        <Segmented
          options={[
            { label: "逻辑内容", value: "bytes" },
            { label: "作品数", value: "books" },
            { label: "全库占用", value: "physical" },
          ]}
          value={mode}
          onChange={setMode}
        />
      }
    >
      {report.trend.length < 2 ? (
        <Empty description="已记录首个快照，次日开始显示趋势" />
      ) : (
        <div style={{ height: 209 }} ref={ref} />
      )}
    </Card>
  );
}
export function Overview({ report, s }: { report: Report; s: Snapshot }) {
  const [mode, setMode] = useState<Metric>("bytes");
  const [days, setDays] = useState(30);
  const avg = averages(s),
    t = s.total;
  const points = period(report.trend, days),
    base = points[0].value;
  const current = report.trend.at(-1)!;
  const growth =
    base && !base.skipped && !s.skipped ? current[mode] - base[mode] : null;
  const format = (v: number | null) =>
    mode === "books"
      ? v == null
        ? "—"
        : v.toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + " 本"
      : bytes(v);
  const cards = [
    ["云端作品", t.active, "回收站 " + t.deleted + " 本"],
    ["有云端作品的用户", s.users, "人均 " + avg.count + " 本"],
    ["单本平均存储", bytes(avg.book), "仅统计未删除作品"],
    ["区域逻辑内容", bytes(t.bytes), "全库同步表 " + bytes(current.physical)],
  ];
  return (
    <>
      <div className="ss-grid">
        {cards.map(([label, n, sub]) => (
          <article key={label}>
            <span>{label}</span>
            <strong>{n}</strong>
            <small>{sub}</small>
          </article>
        ))}
      </div>
      <div className="ss-row">
        <Space wrap>
          <Segmented
            options={[7, 30, 90].map((value) => ({
              value,
              label: "近 " + value + " 天",
            }))}
            value={days}
            onChange={setDays}
          />
          <span>
            {mode === "physical" ? "全库" : mode === "books" ? "作品" : "内容"}
            净增长　<b>{format(growth)}</b>
          </span>
          <span>
            日均变化　<b>{format(growth === null ? null : growth / days)}</b>
          </span>
        </Space>
        <small>
          {growth === null
            ? "周期数据不足"
            : "按此速度，未来 30 天变化 " + format((growth * 30) / days)}
        </small>
      </div>
      <div className="ss-plots">
        <Trend report={report} days={days} mode={mode} setMode={setMode} />
        <Card title="逻辑内容构成" extra={bytes(t.bytes)}>
          <Composition data={t} />
        </Card>
      </div>
      <div className="ss-dist">
        {["中位数", "P90", "P95", "P99", "最大单本", "人均作品存储"].map(
          (name, i) => (
            <div key={name}>
              {name}
              <b>
                {bytes(
                  [...s.percentiles, t.active ? s.max : null, avg.user][i],
                )}
              </b>
            </div>
          ),
        )}
      </div>
    </>
  );
}
