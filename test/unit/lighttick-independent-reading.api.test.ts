import test from "node:test";
import assert from "node:assert/strict";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import * as schemas from "../../src/generated/openapi/public-contracts.generated.ts";
import { createApplication } from "../support/create-test-application.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
test("independent reading HTTP auth, generated contracts, receipts, history, export and core scope", async () => {
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  seed.appUsers.push({
    id: "reading-member",
    appId: "lighttick",
    userId: "user_alice",
    status: "ACTIVE",
    accountRegion: "UNKNOWN",
    joinedAt: new Date().toISOString(),
  });
  const app = await createApplication({ seed, lighttickEnabled: true });
  const headers = {
    authorization:
      "Bearer " +
      app.services.tokenService.issueAccessToken("user_alice", "lighttick"),
    "x-app-id": "lighttick",
    "idempotency-key": "reading-http-original",
  };
  const call = (path: string, method = "GET", body?: unknown, h = headers) =>
    app.app.handle({
      path: "/api/v1/lighttick/reading/independent" + path,
      method,
      body,
      headers: h,
    });
  const ajv = new Ajv2020({ strict: false });
  addFormats(ajv);
  const validate = (name: string, response: any) => {
    assert.equal(response.statusCode, 200, JSON.stringify(response.body));
    const check = ajv.compile(
      (schemas as any)["LightTickReadingIndependent" + name + "EnvelopeSchema"],
    );
    assert.equal(check(response.body), true, JSON.stringify(check.errors));
  };
  const input = {
    base_revision: 0,
    content: {
      title: "阅读API",
      body: "原文",
      source_url: null,
      language: "zh",
      published_at: null,
    },
  };
  const result = await call("/articles/article-http-original", "PUT", input);
  validate("Article", result);
  validate("Article", await call("/articles/article-http-original"));
  validate("Page", await call("/library"));
  validate(
    "HistoryPage",
    await call("/articles/article-http-original/history"),
  );
  validate("Article", await call("/receipts/reading-http-original"));
  validate("Export", await call("/export"));
  const version = (result.body.data as any).content_version;
  const word = await call(
    "/vocabulary/vocab-http-one",
    "PUT",
    {
      base_revision: 0,
      word: "word",
      article_id: "article-http-original",
      source_version: version,
    },
    { ...headers, "idempotency-key": "vocabulary-http-add" },
  );
  validate("VocabularyResult", word);
  validate("VocabularyPage", await call("/vocabulary"));
  validate("VocabularyDetail", await call("/vocabulary/vocab-http-one"));
  validate(
    "VocabularyResult",
    await call(
      "/vocabulary/vocab-http-one/review",
      "POST",
      { base_revision: 1, feedback: "good" },
      { ...headers, "idempotency-key": "vocabulary-http-review" },
    ),
  );
  validate("Export", await call("/export"));
  assert.equal(
    (
      await call("/articles/article-http-original", "PUT", input, {
        "x-app-id": "lighttick",
      } as typeof headers)
    ).statusCode,
    401,
  );
  validate(
    "Article",
    await call(
      "/articles/article-http-original/draft",
      "POST",
      {
        base_revision: 1,
        content_version: version,
        kind: "summary",
        paragraph_id: null,
        text: "草稿摘要",
      },
      { ...headers, "idempotency-key": "material-http-draft" },
    ),
  );
  validate(
    "Article",
    await call(
      "/articles/article-http-original/adopt",
      "POST",
      {
        base_revision: 2,
        content_version: version,
        kind: "summary",
        paragraph_id: null,
        draft_version: 1,
      },
      { ...headers, "idempotency-key": "material-http-adopt" },
    ),
  );
  validate("Export", await call("/export"));
  await app.services.appConfigService.setValue(
    "lighttick",
    "admin.delivery_config",
    JSON.stringify({ enabled: true, settings: { runtimeScope: "core" } }),
  );
  validate("Article", await call("/articles/article-http-original"));
  validate("VocabularyDetail", await call("/vocabulary/vocab-http-one"));
  assert.equal(
    (
      await call(
        "/vocabulary/vocab-http-one/pause",
        "POST",
        { base_revision: 2, value: true },
        { ...headers, "idempotency-key": "vocabulary-core-block" },
      )
    ).statusCode,
    503,
  );
  const blocked = await call("/articles/article-http-new", "PUT", input);
  assert.equal(blocked.statusCode, 503);
  assert.equal(blocked.body.code, "LIGHTTICK_CAPABILITY_UNAVAILABLE");
});

test("article deletion HTTP contract requires a frozen preview, rejects new core writes and recovers the original deletion without private receipt resurrection",async()=>{
 const seed=buildDefaultSeed(undefined,{includeLightTick:true});seed.appUsers.push({id:"erasure-http-member",appId:"lighttick",userId:"user_alice",status:"ACTIVE",accountRegion:"UNKNOWN",joinedAt:new Date().toISOString()});
 const app=await createApplication({seed,lighttickEnabled:true}),headers={authorization:"Bearer "+app.services.tokenService.issueAccessToken("user_alice","lighttick"),"x-app-id":"lighttick","idempotency-key":"erasure-http-import"};
 const call=(path:string,method="GET",body?:unknown,key=headers["idempotency-key"])=>app.app.handle({path:"/api/v1/lighttick/reading/independent"+path,method,body,headers:{...headers,"idempotency-key":key}});
 const ajv=new Ajv2020({strict:false});addFormats(ajv);
 const validate=(name:string,r:any)=>{assert.equal(r.statusCode,200,JSON.stringify(r.body));const check=ajv.compile((schemas as any)["LightTickReading"+name+"EnvelopeSchema"]);assert.equal(check(r.body),true,JSON.stringify(check.errors));};
 const input={base_revision:0,content:{title:"HTTP synthetic erasure",body:"Private original",source_url:null,language:"en",published_at:null}};
 validate("Article",await call("/articles/article-http-erasure","PUT",input));
 const preview=await call("/articles/article-http-erasure/deletion-preview");validate("DeletionPreview",preview);
 const p=preview.body.data as any,body={base_revision:p.base_revision,content_version:p.content_version,scope_digest:p.scope_digest};
 await app.services.appConfigService.setValue("lighttick","admin.delivery_config",JSON.stringify({enabled:true,settings:{runtimeScope:"core"}}));
 assert.equal((await call("/articles/article-http-erasure/delete","POST",body,"erasure-http-delete")).statusCode,503);
 validate("DeletionPreview",await call("/articles/article-http-erasure/deletion-preview"));
 await app.services.appConfigService.setValue("lighttick","admin.delivery_config",JSON.stringify({enabled:true,settings:{runtimeScope:"full"}}));
 const deleted=await call("/articles/article-http-erasure/delete","POST",body,"erasure-http-delete");validate("Deleted",deleted);
 const replay=await call("/articles/article-http-erasure/delete","POST",body,"erasure-http-delete");validate("Deleted",replay);assert.deepEqual(replay.body.data,deleted.body.data);
 await app.services.appConfigService.setValue("lighttick","admin.delivery_config",JSON.stringify({enabled:true,settings:{runtimeScope:"core"}}));
 validate("ErasureReceipt",await call("/erasure-receipts/erasure-http-delete"));
 for(const path of ["/articles/article-http-erasure","/receipts/erasure-http-import"]){const r=await call(path);assert.equal(r.statusCode,410);assert.equal(r.body.code,"LIGHTTICK_READING_ERASED");}
 assert.equal((await call("/erasure-receipts/erasure-other-original")).statusCode,404);
});
