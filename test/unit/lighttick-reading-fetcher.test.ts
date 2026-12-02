import test from "node:test";
import assert from "node:assert/strict";
import {
  assertFetchableUrl, extractReadableText, fetchReadableDocument, isUsableText,
} from "../../src/modules/lighttick/reading/reading-fetcher.ts";

const longBody = Array.from({ length: 8 },
  (_, index) => `<p>第 ${index + 1} 段：这是文章正文的一部分，用来证明抽取器留下的是内容而不是导航。</p>`).join("");

const articleHtml = `<!doctype html><html><head><title>测试文章标题</title>
<script>window.tracker = "不该出现在正文里";</script>
<style>.nav{color:red}</style></head>
<body><header><nav>首页 科技 心理 关于我们</nav></header>
<article><h1>测试文章标题</h1>${longBody}</article>
<footer>版权所有 不该出现</footer></body></html>`;

test("抽正文：留下 article 里的段落，去掉脚本、样式和导航", () => {
  const { title, text } = extractReadableText(articleHtml);
  assert.equal(title, "测试文章标题");
  assert.match(text, /第 1 段/);
  assert.match(text, /第 8 段/);
  assert.doesNotMatch(text, /window\.tracker/);
  assert.doesNotMatch(text, /首页 科技 心理/);
  assert.doesNotMatch(text, /版权所有/);
  assert.ok(isUsableText(text), "正文够长才允许存成全文");
});

test("抽正文：块级标签分段、实体解码、重复行只留一次", () => {
  const html = `<main><p>A &amp; B</p><p>&ldquo;引号&rdquo; &#20013;文</p><p>重复的一行文本内容</p><p>重复的一行文本内容</p></main>`;
  const { text } = extractReadableText(html);
  assert.match(text, /A & B/);
  assert.match(text, /“引号” 中文/);
  assert.equal(text.split("重复的一行文本内容").length - 1, 1, "完全相同的行只保留一次");
  assert.match(text, /\n\n/, "段落之间留空行");
});

test("抽正文：只有导航的页面抽不出可用正文", () => {
  const html = `<body><nav>首页</nav><div>登录 注册 更多</div><ul><li>上一页</li><li>下一页</li></ul></body>`;
  const { text } = extractReadableText(html);
  assert.equal(isUsableText(text), false);
});

test("格式化正文保留阅读结构并移除远端媒体和原文内嵌链接", () => {
  const html = `<article><h2>先看方法</h2>${longBody}
    <ol><li>第一步</li><li>第二步</li></ol><blockquote>示例引用</blockquote>
    <pre><code>const value = 1;</code></pre>
    <p><a href="https://example.com/more">延伸说明</a></p>
    <img src="https://example.com/pixel" alt="跟踪图"><script>window.tracker = 1;</script></article>`;
  const { text, markdown } = extractReadableText(html);
  assert.match(text, /先看方法/);
  assert.match(markdown!, /^## 先看方法/m);
  assert.match(markdown!, /^1\. {1,4}第一步/m);
  assert.match(markdown!, /^> 示例引用/m);
  assert.match(markdown!, /const value = 1;/);
  assert.match(markdown!, /延伸说明/);
  assert.doesNotMatch(markdown!, /example\.com|跟踪图|window\.tracker/);
});

test("抓取地址：只放公网 http/https，本机与内网一律拒绝", () => {
  assert.equal(assertFetchableUrl("https://example.com/a").hostname, "example.com");
  for (const url of [
    "http://127.0.0.1:3100/x", "http://localhost/x", "http://10.0.0.5/x",
    "http://192.168.1.2/x", "http://172.20.1.1/x", "http://169.254.169.254/latest",
    "file:///etc/passwd", "ftp://example.com/a", "https://user:pass@example.com/a",
    "http://printer.local/x",
  ]) {
    assert.throws(() => assertFetchableUrl(url), (error: any) => error?.code === "READING_FETCH_BLOCKED", url);
  }
});

function fakeFetch(body: string, init: { status?: number; contentType?: string } = {}) {
  return (async () => new Response(body, {
    status: init.status ?? 200,
    headers: { "content-type": init.contentType ?? "text/html; charset=utf-8" },
  })) as unknown as typeof fetch;
}

test("抓取：stub 返回网页时能拿到抽取后的正文", async () => {
  const document = await fetchReadableDocument("https://example.com/a", { fetchImpl: fakeFetch(articleHtml) });
  assert.match(document.text, /第 3 段/);
  assert.equal(document.finalUrl, "https://example.com/a");
  assert.ok(document.bytes > 0);
});

test("抓取：非网页、5xx、超时都按真实原因报错", async () => {
  await assert.rejects(
    () => fetchReadableDocument("https://example.com/a", { fetchImpl: fakeFetch("{}", { contentType: "application/json" }) }),
    (error: any) => error?.code === "READING_FETCH_EMPTY",
  );
  await assert.rejects(
    () => fetchReadableDocument("https://example.com/a", { fetchImpl: fakeFetch("nope", { status: 403 }) }),
    (error: any) => error?.code === "READING_FETCH_FAILED",
  );
  const hanging = (async (_url: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  })) as unknown as typeof fetch;
  await assert.rejects(
    () => fetchReadableDocument("https://example.com/a", { fetchImpl: hanging, timeoutMs: 30 }),
    (error: any) => error?.code === "READING_FETCH_FAILED" && /12 秒/.test(error.message),
  );
});

test("抓取：重定向到内网必须再校验并拒绝，不能跟随", async () => {
  const seen: string[] = [];
  const redirector = (async (url: unknown) => {
    seen.push(String(url));
    return new Response(null, { status: 302, headers: { location: "http://127.0.0.1:8080/secret" } });
  }) as unknown as typeof fetch;
  await assert.rejects(
    () => fetchReadableDocument("https://example.com/a", { fetchImpl: redirector }),
    (error: any) => error?.code === "READING_FETCH_BLOCKED",
  );
  assert.deepEqual(seen, ["https://example.com/a"], "内网这一跳不允许真的发出去");
});

test("抓取：相对重定向按当前地址解析，多跳后正常抽取", async () => {
  let call = 0;
  const chained = (async () => {
    call += 1;
    if (call === 1) return new Response(null, { status: 301, headers: { location: "/next" } });
    return new Response(articleHtml, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  }) as unknown as typeof fetch;
  const document = await fetchReadableDocument("https://example.com/start", { fetchImpl: chained });
  assert.equal(call, 2);
  assert.equal(document.finalUrl, "https://example.com/next");
  assert.match(document.text, /第 1 段/);
});

test("抓取：重定向死循环按失败处理，不会一直跟", async () => {
  const loop = (async () => new Response(null, { status: 302, headers: { location: "/loop" } })) as unknown as typeof fetch;
  await assert.rejects(
    () => fetchReadableDocument("https://example.com/loop", { fetchImpl: loop }),
    (error: any) => error?.code === "READING_FETCH_FAILED" && /重定向次数过多/.test(error.message),
  );
});

test("抓取：按响应 charset 解码 GBK 页面，不出现乱码", async () => {
  // 真实 GBK 字节：<html><head><meta charset="gbk">…正文重复 80 遍“中文正文编码验收。”
  const gbk = Buffer.from(
    "PGh0bWw+PGhlYWQ+PG1ldGEgY2hhcnNldD0iZ2JrIj48dGl0bGU+R0JLINKzw+Y8L3RpdGxlPjwvaGVhZD48Ym9keT48YXJ0aWNsZT7W0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaPW0M7E1f3OxLHgwuvR6crVoaM8L2FydGljbGU+PC9ib2R5PjwvaHRtbD4=",
    "base64",
  );
  const fetchGbk = (async () => new Response(gbk, {
    status: 200, headers: { "content-type": "text/html; charset=gbk" },
  })) as unknown as typeof fetch;
  const document = await fetchReadableDocument("https://example.com/gbk", { fetchImpl: fetchGbk });
  assert.match(document.text, /中文正文编码验收/);
  assert.doesNotMatch(document.text, /�/);
});
