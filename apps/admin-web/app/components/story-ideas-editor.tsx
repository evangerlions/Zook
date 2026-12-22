import { Button, Collapse, Flex, Input, Select, Typography } from "antd";
import { useState } from "react";
import { artworkIds, record, storyIdeas, storyLocales, validIdeas, type StoryIdea, type StoryLocale } from "../../../../src/shared/story-ideas.ts";

const artworkOptions = artworkIds.map(value => ({
  value, label: <Flex align="center" gap={6}>
    <img alt="" width={32} height={23} src={`${import.meta.env.BASE_URL}story-art/${value}.webp`} />
    {value}
  </Flex>,
}));

type Props = { value: unknown; disabled: boolean; onChange: (json: string) => void };

export function StoryIdeasEditor({ value, disabled, onChange }: Props) {
  const [locale, setLocale] = useState<StoryLocale>("zh-CN");
  if (!record(value)) return null;
  const kickoff = record(value.kickoff) ? value.kickoff : {};
  const overrides = record(kickoff.storyIdeasI18n) ? kickoff.storyIdeasI18n : {};
  const current = overrides[locale];
  const rows = Array.isArray(current) && current.every(row =>
    record(row) && typeof row.prompt === "string" && typeof row.genre === "string")
    ? current as StoryIdea[] : storyIdeas(kickoff, locale);
  function update(next?: StoryIdea[]) {
    const storyIdeasI18n = {...overrides};
    if (next) storyIdeasI18n[locale] = next;
    else delete storyIdeasI18n[locale];
    onChange(JSON.stringify({...value as object, kickoff: {...kickoff, storyIdeasI18n}}, null, 2));
  }
  function edit(index: number, patch: Partial<StoryIdea>) {
    update(rows.map((row, i) => i === index ? {...row, ...patch} : row));
  }
  return <Collapse items={[{ key: "ideas", label: "开书灵感", children:
    <Flex vertical gap="small">
      <Typography.Text>新书封面（所有语言，留空使用默认封面池）</Typography.Text>
      <Select mode="multiple" aria-label="新书封面" disabled={disabled} allowClear
        optionFilterProp="value" options={artworkOptions}
        value={Array.isArray(kickoff.bookCoverIds) ? kickoff.bookCoverIds : []}
        onChange={ids => onChange(JSON.stringify({...value, kickoff: {...kickoff,
          bookCoverIds: ids.length ? ids : undefined}}, null, 2))} />
      <Flex gap="small" align="center" wrap>
        <Select aria-label="灵感语言" value={locale} onChange={setLocale}
          options={storyLocales.map(value => ({value}))} />
        <Button disabled={disabled} onClick={() => update([...rows, {genre:"", prompt:""}])}>添加灵感</Button>
        <Button disabled={disabled || !current} onClick={() => update()}>恢复原始提示词</Button>
      </Flex>
      <Typography.Text type="secondary">题材可留空。旧版只显示提示词。编辑后点击「保存配置」生效。</Typography.Text>
      {rows.map(({genre, prompt, backgroundId}, index) =>
        <Flex gap="small" key={index} align="start">
          <Select aria-label={`背景 ${index + 1}`} allowClear placeholder="自动背景"
            style={{width:"24%"}} disabled={disabled} value={backgroundId}
            options={artworkOptions} onChange={id => edit(index, {backgroundId:id})} />
          <Input style={{width:"25%"}} aria-label={`题材 ${index + 1}`} placeholder="题材" disabled={disabled}
            value={genre} onChange={e => edit(index, {genre:e.target.value})} />
          <Input.TextArea style={{flex:1}} aria-label={`提示词 ${index + 1}`} placeholder="提示词"
            autoSize disabled={disabled} value={prompt} onChange={e => edit(index, {prompt:e.target.value})} />
          <Button disabled={disabled || rows.length === 1} onClick={() => update(rows.filter((_, i) => i !== index))}>删除</Button>
        </Flex>)}
      {!validIdeas(rows) && <Typography.Text type="danger">请检查背景和题材，提示词不能为空或重复。</Typography.Text>}
    </Flex>
  }]} />;
}
