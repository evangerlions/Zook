import assert from "node:assert/strict";
import test from "node:test";
import { createApplication } from "../support/create-test-application.ts";
import { projectKickoff, validateStoryIdeas } from "../../src/modules/ai-novel/story-ideas.ts";
import { storyLocales, storyIdeas, storyIdeasError } from "../../src/shared/story-ideas.ts";

test("public story ideas are localized and legacy fields depend on the requesting build", async () => {
  const { app } = await createApplication();
  const path = "/api/v1/ai_novel/public/story-ideas";
  const result = await app.handle({method:"GET", path, headers:{}, query:{locale:"en-US"}});
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body.data.ideas[0], {genre:"Fantasy", prompt:"Write a progression fantasy about a sect exile."});
  assert.equal((await app.handle({method:"GET", path, headers:{}, query:{locale:"invalid"}})).statusCode, 400);
  assert.equal((await app.handle({method:"GET", path, headers:{"x-app-id":"bodylog"}, query:{locale:"en-US"}})).statusCode, 403);
  for (const version of ["2.0.0", "2.0.0+2000000", "3.0.0", "1.99.9", "unknown", ""]) {
    const res = await app.handle({method:"GET", path:"/api/v1/ai_novel/public/config",
      headers: version ? {"x-app-version":version} : {}});
    assert.equal(res.statusCode, 200);
    const kickoff = res.body.data.config.kickoff;
    for (const key of ["recommendedPrompts", "recommendedPromptsI18n"]) {
      assert.equal(key in kickoff, ["1.99.9","unknown",""].includes(version));
    }
  }
});

test("edited ideas drive both formats and custom legacy text keeps its meaning", () => {
  for (const tag of storyLocales) assert.ok(storyIdeas({}, tag).every(row => row.genre && row.prompt));
  const rows = [{genre:"悬疑",prompt:"谜题"}];
  const config = {kickoff:{storyIdeasI18n:{"zh-CN":rows}, other:true, recommendedPromptsI18n:{"en-US":["Custom"]}}};
  validateStoryIdeas(JSON.stringify(config));
  assert.deepEqual(storyIdeas(config.kickoff, "zh-CN"), rows);
  assert.equal(storyIdeas(config.kickoff, "en-US")[0]?.genre, "");
  projectKickoff(config, "1.9.9");
  assert.deepEqual(config.kickoff,{other:true,recommendedPrompts:["谜题"],recommendedPromptsI18n:{"zh-CN":["谜题"],"en-US":["Custom"]}});
  for (const bad of [[], [null], [...rows,...rows], [{genre:"",prompt:" "}]]){
    assert.throws(()=>validateStoryIdeas(JSON.stringify({kickoff:{storyIdeasI18n:{"zh-CN":bad}}})));
  }
});

test("saving Admin ideas updates both versions without leaking structured config", async () => {
  const credentials = { username: "admin", password: "LocalTestAdmin123!" };
  const runtime = await createApplication({ adminBasicAuth: credentials });
  const session = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/admin/auth/login",
    headers: {},
    body: credentials,
  });
  assert.equal(session.statusCode, 200);
  const adminHeaders = { cookie: session.headers?.["Set-Cookie"] };

  const configPath = "/api/v1/admin/apps/ai_novel/config";
  const current = await runtime.app.handle({ method: "GET", path: configPath, headers: adminHeaders });
  assert.equal(current.statusCode, 200);
  const rawConfig = JSON.parse(current.body.data.rawJson);
  const publicConfig = () => runtime.app.handle({
    method: "GET",
    path: "/api/v1/ai_novel/public/config",
    headers: { host: "preview.example.com:3196" },
  });
  const save = (rows: unknown[]) => runtime.app.handle({
    method: "PUT", path: configPath, headers: adminHeaders,
    body: {rawJson: JSON.stringify({...rawConfig, kickoff: {
      ...rawConfig.kickoff, bookCoverIds:["jade"], storyIdeasI18n: {"zh-CN": rows}
    }})}
  });
  const ideas = [{genre:"冒险",backgroundId:"train",prompt:"寻找失落的地图"}];
  assert.equal((await save(ideas)).statusCode, 200);
  assert.equal((await save([])).statusCode, 400);
  const response = await runtime.app.handle({
    method:"GET",path:"/api/v1/ai_novel/public/story-ideas",query:{locale:"zh-CN"},headers:{}
  });
  assert.deepEqual(response.body.data.ideas, ideas);
  const legacy = (await publicConfig()).body.data.config.kickoff;
  assert.deepEqual(legacy.recommendedPrompts, [ideas[0]!.prompt]);
  assert.deepEqual(legacy.recommendedPromptsI18n["zh-CN"], legacy.recommendedPrompts);
  assert.equal(legacy.storyIdeasI18n, undefined);
  assert.equal(legacy.bookCoverIds, undefined);
  const modern = await runtime.app.handle({method:"GET", path:"/api/v1/ai_novel/public/config",headers:{"x-app-version":"2.0.0"}});
  assert.deepEqual(modern.body.data.config.kickoff.bookCoverIds, ["jade"]);
  assert.equal((await save([{...ideas[0], backgroundId:"../unknown"}])).statusCode,400);
  for (const bookCoverIds of [[], ["bad"], ["jade","jade"]]) {
    assert.throws(() => validateStoryIdeas(JSON.stringify({kickoff:{bookCoverIds}})));
  }
});

test("draft validation locates hidden invalid rows across locales", () => {
  const valid = {genre:"", prompt:"one"};
  for (const prompt of [" ", " one "]) {
    const config = {kickoff:{storyIdeasI18n:{"zh-CN":[valid],"en-US":[valid,{genre:"",prompt}]}}};
    assert.deepEqual(storyIdeasError(config), {locale:"en-US", row:2});
    assert.throws(() => validateStoryIdeas(JSON.stringify(config)));
  }
});
