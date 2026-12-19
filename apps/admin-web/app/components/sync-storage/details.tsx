import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Input,
  Space,
  Table,
  Tag,
} from "antd";
import { useState } from "react";
import { bytes, type Row, type Snapshot, type Report } from "./metrics";
import { Composition } from "./overview";

export function Ranking({
  report,
  books,
  uid,
  book,
  onSearch,
  onPage,
  previous,
}: {
  report: Report;
  books: boolean;
  uid: string;
  book: string;
  onSearch: (uid: string, book: string, books: boolean) => void;
  onPage: (next: boolean) => void;
  previous: boolean;
}) {
  const [user, setUser] = useState(uid),
    [work, setWork] = useState(book);
  const [row, open] = useState<Row>();
  const d = row?.details;
  const search = () => onSearch(user.trim(), work.trim(), books);
  return (
    <>
      <Space wrap style={{ marginBottom: 16 }}>
        <Input
          aria-label="UID"
          allowClear
          placeholder="完整 UID"
          value={user}
          onChange={(e) => setUser(e.target.value)}
          onPressEnter={search}
        />
        {books && (
          <Input
            aria-label="作品 ID"
            allowClear
            placeholder="完整作品 ID"
            value={work}
            onChange={(e) => setWork(e.target.value)}
            onPressEnter={search}
          />
        )}
        <Button type="primary" onClick={search}>
          查询
        </Button>
        <Button
          onClick={() => {
            setUser("");
            setWork("");
            onSearch("", "", books);
          }}
        >
          重置
        </Button>
      </Space>
      <Table<Row>
        size="small"
        rowKey={(r) => JSON.stringify([r.uid, r.book])}
        pagination={false}
        dataSource={report.rows}
        scroll={{ x: 780 }}
        columns={[
          { title: "UID", dataIndex: "uid" },
          ...(books
            ? [{ title: "作品 ID", dataIndex: "book" }]
            : [
                {
                  title: "会员",
                  render: (_: unknown, r: Row) => r.details.tier,
                },
              ]),
          {
            title: books ? "状态" : "云端作品",
            render: (_, r) =>
              books
                ? r.details.deleted
                  ? "回收站"
                  : "云端"
                : r.details.active,
          },
          {
            title: "逻辑存储 ↓",
            render: (_, r) => <b>{bytes(r.details.bytes)}</b>,
          },
          { title: "历史与冲突", render: (_, r) => bytes(r.details.history) },
          { title: "回收站", render: (_, r) => bytes(r.details.trash) },
          {
            title: "操作",
            render: (_, r) => (
              <Button type="link" onClick={() => open(r)}>
                查看明细
              </Button>
            ),
          },
        ]}
      />
      <div className="ss-row" style={{ marginTop: 16 }}>
        <small>明细按账号分批更新，可能与汇总时间不同。</small>
        <Space>
          <Button disabled={!previous} onClick={() => onPage(false)}>
            上一页
          </Button>
          <Button disabled={!report.next} onClick={() => onPage(true)}>
            下一页
          </Button>
        </Space>
      </div>
      <Drawer
        open={!!row}
        onClose={() => open(undefined)}
        title={books ? "作品明细" : "账号明细"}
        size={440}
      >
        {row && d && (
          <>
            <Descriptions
              column={1}
              size="small"
              items={[
                { label: "UID", children: row.uid },
                ...(books
                  ? [
                      { label: "作品 ID", children: row.book },
                      { label: "最新章节记录", children: d.chapterCount },
                      { label: "回收站到期", children: d.expires ?? "—" },
                    ]
                  : [
                      {
                        label: "同步模式",
                        children: d.local
                          ? "本地"
                          : d.accepted
                            ? "云端"
                            : "未授权",
                      },
                      { label: "会员表记录", children: d.tier },
                      {
                        label: "云端作品 / 估算名额",
                        children:
                          d.active + " / " + report.latest?.limits[d.tier!],
                      },
                      {
                        label: "未关联作品的对话",
                        children: bytes(d.standalone),
                      },
                    ]),
                { label: "变更记录", children: d.revisions },
                { label: "未解决冲突", children: d.conflicts },
                { label: "逻辑存储", children: bytes(d.bytes) },
              ]}
            />
            <Composition data={d} />
            {!books && (
              <Button
                type="primary"
                onClick={() => {
                  open(undefined);
                  onSearch(row.uid, "", true);
                }}
              >
                查看该账号的作品
              </Button>
            )}
          </>
        )}
      </Drawer>
    </>
  );
}
export function Membership({ s }: { s: Snapshot }) {
  return (
    <>
      <p>
        已同意云同步协议 {s.accepted} 人 · 本地模式 {s.local}{" "}
        人。下表统计有云端作品的用户，按正式会员表估算，未重算支付宝订单权益，实际名额以同步服务为准。
      </p>
      <Table
        rowKey="tier"
        pagination={false}
        scroll={{ x: 720 }}
        dataSource={Object.entries(s.limits).map(([tier, limit]) => ({
          tier,
          limit,
          ...(s.tiers[tier] ?? {
            users: 0,
            books: 0,
            bytes: 0,
            full: 0,
            over: 0,
          }),
        }))}
        columns={[
          { title: "会员", dataIndex: "tier" },
          { title: "名额", dataIndex: "limit" },
          { title: "人数", dataIndex: "users" },
          { title: "作品数", dataIndex: "books" },
          { title: "逻辑存储", render: (_, r) => bytes(r.bytes) },
          { title: "已满", dataIndex: "full" },
          { title: "超额", dataIndex: "over" },
        ]}
      />
    </>
  );
}
export function Database({ s }: { s: Snapshot }) {
  const total = s.sizes.reduce((n, r) => n + r.data + r.indexes, 0);
  return (
    <>
      <Space wrap>
        <Tag color="blue">全库同步表 {bytes(total)}</Tag>
        <span>
          统计表 {bytes(s.overhead)} ·{" "}
          {total ? ((100 * s.overhead) / total).toFixed(2) + "%" : "—"}
        </span>
      </Space>
      <p>
        物理占用包含所有区域、索引和
        TOAST。删除作品后，数据库可以复用空间，文件未必立即缩小。
      </p>
      <Table
        rowKey="name"
        pagination={false}
        dataSource={s.sizes}
        scroll={{ x: 640 }}
        columns={[
          { title: "同步表", dataIndex: "name" },
          { title: "表数据", render: (_, r) => bytes(r.data) },
          { title: "索引", render: (_, r) => bytes(r.indexes) },
          { title: "合计", render: (_, r) => bytes(r.data + r.indexes) },
        ]}
      />
    </>
  );
}
export function Health({ s, h }: { s: Snapshot; h: Report["health"] }) {
  return (
    <>
      <Descriptions
        column={{ xs: 1, sm: 2, lg: 3 }}
        items={[
          { label: "未解决冲突", children: s.total.conflicts },
          {
            label: "过期未清理",
            children: s.overdue + " 本 · " + bytes(s.overdueBytes),
          },
          { label: "采集耗时", children: s.duration + " ms" },
          { label: "本轮更新账号", children: s.updated },
          { label: "变更记录", children: s.total.revisions },
          { label: "云同步开关", children: s.enabled ? "开启" : "关闭" },
        ]}
      />
      {h && (
        <>
          <h3>当前 API 实例 · 自 {new Date(h.since).toLocaleString()} 起</h3>
          <Descriptions
            items={[
              { label: "同步请求", children: h.requests },
              { label: "返回 ok", children: h.ok },
              { label: "异常", children: h.failures },
              { label: "冲突响应", children: h.conflicts },
              { label: "达到或超过上限", children: h.quota },
              { label: "其他响应", children: h.other },
              {
                label: "平均耗时",
                children: h.requests
                  ? Math.round(h.ms / h.requests) + " ms"
                  : "—",
              },
              {
                label: "请求成功率",
                children: h.requests
                  ? ((100 * h.ok) / h.requests).toFixed(2) + "%"
                  : "—",
              },
            ]}
          />
          <Alert
            type="info"
            showIcon
            title="按请求统计，重启后清零。达到上限、冲突等业务响应单独列出，不计为成功。"
          />
        </>
      )}
    </>
  );
}
