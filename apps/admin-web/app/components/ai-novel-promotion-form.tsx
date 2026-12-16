import { useState } from "react";
import { Button, Card, Form, Input, InputNumber, Typography } from "antd";
import { createPromotion, type PromotionInput } from "../lib/ai-novel-invitation-api";

export function PromotionForm({
  onCreated,
  onError,
}: {
  onCreated: (code: string) => void;
  onError: (error: unknown) => void;
}) {
  const [form] = Form.useForm<PromotionInput>();
  const [saving, setSaving] = useState(false);
  const points = Form.useWatch("points", form);
  const maxUses = Form.useWatch("maxUses", form);
  const rules = [{ required: true, type: "integer" as const, min: 1, message: "请输入正整数" }];
  async function submit(input: PromotionInput) {
    if (saving) return;
    setSaving(true);
    try {
      const { code } = await createPromotion(input);
      form.resetFields();
      onCreated(code);
    } catch (error) {
      onError(error);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Card
      title="创建推广码"
      extra={
        points > 0 &&
        maxUses > 0 && (
          <Typography.Text type="secondary">最多发放 {(points * maxUses).toLocaleString()} 创作点</Typography.Text>
        )
      }
    >
      <Form
        form={form}
        layout="inline"
        onFinish={submit}
        initialValues={{ maxUses: 1, note: "" }}
        style={{ rowGap: 16 }}
      >
        <Form.Item name="points" label="每次赠送创作点" rules={rules}>
          <InputNumber min={1} />
        </Form.Item>
        <Form.Item name="maxUses" label="最大使用次数" rules={rules}>
          <InputNumber min={1} />
        </Form.Item>
        <Form.Item name="note" label="备注">
          <Input placeholder="例如：读者活动" />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={saving}>
          创建推广码
        </Button>
      </Form>
    </Card>
  );
}
