import { useEffect, useState } from "react";
import { Alert, Button, Card, Col, Input, Popconfirm, Row, Space, Statistic, Table, Tabs, Tag, Typography } from "antd";
import type { TableColumnsType } from "antd";
import { useAdminSession } from "../lib/admin-session";
import { invitationReport, revokePromotion, type CodeType, type CodeRow } from "../lib/ai-novel-invitation-api";
import { useBillingQuery } from "../lib/use-billing-query";
import { PromotionForm } from "../components/ai-novel-promotion-form";

function promotionState(row: CodeRow) {
  if (row.revokedAt) return <Tag>已撤销</Tag>;
  if (row.uses === row.maxUses) return <Tag color="orange">已用完</Tag>;
  return <Tag color="green">可使用</Tag>;
}

function Report({ type }: { type: CodeType }) {
  const promotion = type === "promotion";
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [created, setCreated] = useState("");
  const [availableOnly, setAvailableOnly] = useState(false);
  const report = useBillingQuery(
    () => invitationReport(type, query, page, availableOnly),
    JSON.stringify([type, query, page, availableOnly]),
  );
  const totals = report.data?.summary;
  function fail(reason: unknown) {
    setError(reason instanceof Error ? reason.message : "操作失败");
  }
  function filter(value: string) {
    setSearch(value);
    setQuery(value.trim());
    setPage(1);
  }
  async function revoke(code: string) {
    try {
      await revokePromotion(code);
      if (created === code) setCreated("");
      setError("");
      report.refresh();
    } catch (reason) {
      fail(reason);
      report.refresh();
    }
  }
  const columns: TableColumnsType<CodeRow> = [
    {
      title: promotion ? "推广码" : "邀请码",
      dataIndex: "code",
      render: (code) => (
        <Typography.Text strong copyable>
          {code}
        </Typography.Text>
      ),
    },
  ];
  if (promotion) {
    columns.push(
      { title: "状态", render: (_, row) => promotionState(row) },
      { title: "创作点 / 次", dataIndex: "points" },
      { title: "已用 / 上限", render: (_, row) => row.uses + " / " + row.maxUses },
      { title: "剩余次数", render: (_, row) => (row.revokedAt ? 0 : Number(row.maxUses) - row.uses) },
      { title: "备注", dataIndex: "note" },
      { title: "创建人", dataIndex: "createdBy" },
    );
  } else {
    columns.push(
      { title: "邀请人 UID", dataIndex: "owner" },
      { title: "状态", render: (_, row) => (row.uses ? <Tag color="green">已使用</Tag> : <Tag>未使用</Tag>) },
      { title: "兑换人数", dataIndex: "uses" },
      { title: "已生成章节人数", dataIndex: "qualified" },
    );
  }
  columns.push({
    title: "创建时间",
    dataIndex: "createdAt",
    render: (value) => (value ? new Date(value).toLocaleString() : "—"),
  });
  if (promotion)
    columns.push({
      title: "操作",
      render: (_, row) =>
        row.revokedAt ? (
          <span>
            {row.revokedBy} · {new Date(row.revokedAt).toLocaleString()}
          </span>
        ) : row.uses === row.maxUses ? (
          "—"
        ) : (
          <Popconfirm
            title={"撤销推广码 " + row.code + "？"}
            description="剩余次数将失效，已发放的创作点会保留。"
            okText="撤销"
            cancelText="取消"
            onConfirm={() => revoke(row.code)}
          >
            <Button danger type="link">
              撤销
            </Button>
          </Popconfirm>
        ),
    });
  return (
    <section className="stack">
      {promotion && (
        <PromotionForm
          onError={fail}
          onCreated={(code) => {
            setCreated(code);
            setError("");
            filter("");
            report.refresh();
          }}
        />
      )}
      {created && (
        <Alert
          type="success"
          showIcon
          message={
            <span>
              已创建推广码{" "}
              <Typography.Text copyable strong>
                {created}
              </Typography.Text>
            </span>
          }
        />
      )}
      {(error || report.error) && <Alert type="error" message={error || report.error} />}
      <Card
        title={promotion ? "推广码记录" : "好友邀请统计"}
        extra={
          <Space>
            {promotion && (
              <Button
                type={availableOnly ? "primary" : "default"}
                aria-pressed={availableOnly}
                onClick={() => {
                  setAvailableOnly(!availableOnly);
                  setPage(1);
                }}
              >
                仅看可用
              </Button>
            )}
            <Input.Search
              allowClear
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onSearch={filter}
              placeholder={promotion ? "推广码或备注" : "邀请码或邀请人 UID"}
            />
            <Button onClick={report.refresh}>刷新</Button>
          </Space>
        }
      >
        <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
          <Col xs={12} lg={6}>
            <Statistic title={promotion ? "推广码总数" : "邀请码总数"} value={totals?.total} />
          </Col>
          <Col xs={12} lg={6}>
            <Statistic title="已使用的码" value={totals?.used} />
          </Col>
          <Col xs={12} lg={6}>
            <Statistic title="兑换次数" value={totals?.uses} />
          </Col>
          <Col xs={12} lg={6}>
            <Statistic
              title={promotion ? "可用次数" : "已生成章节人数"}
              value={promotion ? totals?.remaining : totals?.qualified}
            />
          </Col>
        </Row>
        <Table<CodeRow>
          loading={report.loading}
          columns={columns}
          rowKey="code"
          dataSource={report.data?.items}
          scroll={{ x: "max-content" }}
          pagination={{ current: page, pageSize: 25, total: totals?.total, showSizeChanger: false, onChange: setPage }}
        />
      </Card>
    </section>
  );
}

export default function Invitations() {
  const { selectedAppId, completeWorkspaceTransition } = useAdminSession();
  useEffect(() => {
    completeWorkspaceTransition();
  }, [completeWorkspaceTransition]);
  if (selectedAppId !== "ai_novel") return <Alert type="info" message="请选择橘子写作项目空间。" />;
  return (
    <section className="stack">
      <header className="page-header">
        <h1>邀请码管理</h1>
      </header>
      <Tabs
        destroyOnHidden
        items={[
          { key: "friend", label: "好友邀请", children: <Report type="friend" /> },
          { key: "promotion", label: "推广码", children: <Report type="promotion" /> },
        ]}
      />
    </section>
  );
}
