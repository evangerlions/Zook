import { useState } from "react";
import { Button, Flex, InputNumber, Modal, Select, Typography } from "antd";

import { transferAutoTraffic } from "../lib/ai-novel-auto-traffic";
import type { AiNovelChatModelOption, AiNovelModelSelectionConfig } from "../lib/types";

type Pool = AiNovelModelSelectionConfig["chat"]["default"];

export function AiNovelAutoTransfer({ items, models, disabled, onChange }: {
  items: Pool;
  models: AiNovelChatModelOption[];
  disabled: boolean;
  onChange(items: Pool): void;
}) {
  const [from, setFrom] = useState<string>();
  const [to, setTo] = useState<string>();
  const [points, setPoints] = useState<number | null>(null);
  const sources = items.filter(item => item.weight > 0);
  const targets = models.filter(model => model.configuredAvailable && model.key !== from);
  const label = (key: string) => models.find(model => model.key === key)?.label ?? key;
  const preview = !disabled && from && to && targets.some(model => model.key === to)
    ? transferAutoTraffic(items, from, to, points ?? 0) : null;

  function open() {
    setFrom(sources.reduce((a, b) => a.weight >= b.weight ? a : b).modelKey);
    setTo(undefined);
    setPoints(null);
  }

  return <>
    <Button disabled={disabled || !sources.length || models.length < 2} onClick={open}>
      转移流量
    </Button>
    <Modal title="转移 Auto 流量" open={from !== undefined} cancelText="取消" okText="应用到表单"
      okButtonProps={{ disabled: !preview }} onCancel={() => setFrom(undefined)}
      onOk={() => { if (preview) { onChange(preview); setFrom(undefined); } }}>
      <Flex vertical gap={12}>
        <label className="field">
          <span className="field-label">从</span>
          <Select aria-label="转出模型" value={from} onChange={key => { setFrom(key); setTo(undefined); }}
            options={sources.map(({ modelKey, weight }) => ({
              label: label(modelKey) + " · " + weight + "%", value: modelKey,
            }))} />
        </label>
        <label className="field">
          <span className="field-label">转到</span>
          <Select aria-label="转入模型" showSearch optionFilterProp="label" value={to} onChange={setTo}
            placeholder="选择可用模型"
            options={targets.map(model => ({ value: model.key, label: model.label + " · " + model.key }))} />
        </label>
        <label className="field">
          <span className="field-label">转移多少个百分点</span>
          <InputNumber aria-label="转移百分点" value={points} onChange={setPoints} precision={2}
            status={points !== null && to && !preview ? "error" : undefined} />
        </label>
        {points !== null && to && !preview &&
          <Typography.Text type="danger">请输入大于 0 且不超过转出模型占比的数值。</Typography.Text>}
        {preview && <div aria-live="polite">{preview.filter(item => item.modelKey === from || item.modelKey === to)
          .map(item => <Flex key={item.modelKey} justify="space-between">
            <span>{label(item.modelKey)}</span>
            <strong>{items.find(old => old.modelKey === item.modelKey)?.weight ?? 0}% → {item.weight}%</strong>
          </Flex>)}</div>}
        <Typography.Text type="secondary">可以连续转移多次，保存模型选择后一起生效。</Typography.Text>
      </Flex>
    </Modal>
  </>;
}
