import { Alert, Button, Card, Form, InputNumber, Space, Switch } from "antd";
import { useEffect, useState } from "react";
import { adminPath, requestJson } from "../lib/admin-api-client";
import { formatApiError } from "../lib/format";

const tiers = { free: "免费", plus: "Plus", pro: "Pro", max: "Max" };
type Limits = {
  enabled: boolean;
  maxBooks: Record<keyof typeof tiers, number>;
  revision: number;
};
const path = adminPath("/apps/ai_novel/cloud-sync");
export function CloudSyncSettings() {
  const [form] = Form.useForm<Limits>();
  const [revision, setRevision] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function apply(data: Limits) {
    form.setFieldsValue(data);
    setRevision(data.revision);
    setError("");
  }
  useEffect(() => {
    let active = true;
    requestJson<Limits>(path)
      .then((data) => {
        if (active) apply(data);
      })
      .catch((e) => {
        if (active) setError(formatApiError(e));
      });
    return () => {
      active = false;
    };
  }, [form]);
  async function save(values: Limits) {
    setBusy(true);
    try {
      apply(await requestJson<Limits>(path, { method: "PUT", body: values }));
    } catch (e) {
      setError(formatApiError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title="云同步作品上限" extra={revision ? "R" + revision : null}>
      {error && <Alert type="error" message={error} />}
      <Form
        form={form}
        layout="inline"
        onFinish={save}
        disabled={revision === undefined || busy}
      >
        <Space wrap size="middle">
          <Form.Item valuePropName="checked" name="enabled" label="云同步">
            <Switch />
          </Form.Item>
          {Object.entries(tiers).map(([key, name]) => (
            <Form.Item
              key={key}
              name={["maxBooks", key]}
              label={name}
              rules={[
                {
                  required: true,
                  type: "integer",
                  min: 0,
                  message: "请输入非负整数",
                },
              ]}
            >
              <InputNumber min={0} precision={0} aria-label={name} />
            </Form.Item>
          ))}
          <Button type="primary" htmlType="submit" loading={busy}>
            保存额度
          </Button>
        </Space>
      </Form>
    </Card>
  );
}
