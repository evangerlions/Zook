import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { createApiHttpServer } from "../../src/api-http-server.ts";
import { createApplication } from "../support/create-test-application.ts";

test("real HTTP ingress correlates guard, refresh, CORS and invalid body without credentials", async (t) => {
  const runtime = await createApplication();
  await runtime.services.appRegistryService.ensureMembership("ai_novel", "user_alice");
  const session = await runtime.services.authService.issueSession("user_alice", "ai_novel");
  const server = createApiHttpServer(runtime);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { server.close(); await once(server,"close"); await runtime.close(); });
  const base = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const headers = {
    "content-type": "application/json",
    "x-app-id": "ai_novel",
    "x-platform": "android",
    "x-app-version": "2.0.1+2000100",
    "x-app-region": "CN",
    "x-request-id": "same-client-request",
    "x-did": "test-install-A",
    "x-uid": "user_other",
  };

  const first = await fetch(base+"/api/v1/users/me", { headers });
  assert.equal(first.status, 401);
  const refresh = await fetch(base+"/api/v1/auth/refresh", {
    method:"POST", headers,
    body: JSON.stringify({appId:"ai_novel",clientType:"app",refreshToken:session.refreshToken}),
  });
  assert.equal(refresh.status,200);
  const failed = await fetch(base+"/api/v1/auth/refresh", {
    method:"POST",headers:{...headers,"x-did":"test-install-B"},
    body: JSON.stringify({appId:"ai_novel",clientType:"app",refreshToken:session.refreshToken}),
  });
  assert.equal(failed.status,401);
  const bad = await fetch(base+"/api/v1/auth/refresh", {
    method:"POST",headers,body:"{not-json",
  });
  assert.equal(bad.status,400);
  const cors = await fetch(base+"/api/v1/users/me", {headers:{...headers,origin:"https://external.example"}});
  assert.equal(cors.status,403);
  const records=runtime.logger.records.filter(x=>x.clientRequestId==="same-client-request" && typeof x.outcome==="string");
  assert.equal(records.length,5);
  assert.equal(new Set(records.map(x=>x.requestId)).size,5);
  assert.equal(records[0].uid,null);
  assert.equal(records[0].did,"test-install-A");
  assert.equal(records[0].reason,"AUTH_BEARER_REQUIRED");
  assert.equal(records[1].uid,"user_alice");
  assert.equal(records[1].clientUidMatches,false);
  assert.equal(records[1].appVersion,"2.0.1+2000100");
  assert.equal(records[2].uid,null);
  assert.equal(records[2].did,"test-install-B");
  assert.equal(records[2].reason,"AUTH_REFRESH_TOKEN_REVOKED");
  assert.ok(records[1].credentialRecordAlias);
  assert.equal(records[1].credentialRecordAlias,records[2].credentialRecordAlias);
  assert.ok(records[1].issuedCredentialRecordAlias);
  assert.notEqual(records[1].credentialRecordAlias,records[1].issuedCredentialRecordAlias);
  assert.equal(records[2].issuedCredentialRecordAlias,null);
  assert.equal(records[3].reason,"REQ_INVALID_BODY");
  assert.equal(records[4].reason,"REQ_CORS_BLOCKED");
  assert.equal(JSON.stringify(records).includes(session.refreshToken),false);
});

test("SSE/connection interruption emits exactly one terminal record", async (t) => {
  const runtime = await createApplication();
  const original = runtime.app.handle.bind(runtime.app);
  runtime.app.handle = async request => {
    if(request.path!=="/api/v1/test-stream") return original(request);
    return {statusCode:200,body:{code:"OK",message:"",data:null,requestId:request.requestId!},
      contentType:"text/event-stream",
      streamBody:(async function*(){yield "data: first\n\n"; await new Promise(r=>setTimeout(r,100));yield "data: second\n\n";})()};
  };
  const server=createApiHttpServer(runtime);
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(async()=>{server.close();await once(server,"close");await runtime.close();});
  const controller=new AbortController();
  const response=await fetch("http://127.0.0.1:"+(server.address() as {port:number}).port+"/api/v1/test-stream",{headers:{"x-did":"stream-fixture"},signal:controller.signal});
  const reader=response.body!.getReader(); const data=await reader.read(); assert.equal(data.done,false);
  controller.abort();
  await new Promise(r=>setTimeout(r,200));
  const records=runtime.logger.records.filter(x=>x.did==="stream-fixture" && typeof x.outcome==="string");
  assert.equal(records.length,1);
  assert.equal(records[0].outcome,"aborted");
  assert.equal(records[0].statusCode,200);
});

test("encrypted business and streaming protocol failures retain HTTP 200 but log business_error", async (t) => {
  const {encryptCreditsFixture,decodeCreditsFixture}=await import("../support/credits-http-runtime.ts");
  const {ApplicationError}=await import("../../src/shared/errors.ts");
  const runtime=await createApplication({lighttickEnabled:true,logEncryptionKeys:{
    logk_d5872ff066b8450b9aeed1c53f0df7f1:Buffer.from("0123456789abcdef0123456789abcdef").toString("base64"),
  }});
  for (const app of ["ai_novel","lighttick"]) {
    await runtime.services.appRegistryService.ensureMembership(app,"user_alice");
  }
  t.mock.method(runtime.services.aiNovelLlmService,"createChatCompletionStream",async function* (body:Record<string,unknown>) {
    if(body.sceneKey==="quota") {
      yield {type:"done",completion:{finishReason:"quota_insufficient"}};
    } else if(body.sceneKey==="event") {
      yield {type:"error",payload:{code:"AINOVEL_QUOTA_INSUFFICIENT",message:"fixture secret",recoverable:false}};
    } else if (body.sceneKey==="success") {
      yield {type:"done",completion:{finishReason:"stop"}};
    } else throw new ApplicationError(400,"REQ_INVALID_BODY","fixture secret");
  });
  t.mock.method(runtime.services.lighttickRuntime.readingDiscovery!,"discoverStream", async function*(){
    yield {type:"progress",stage:"searching"};
    throw new ApplicationError(503,"READING_DISCOVERY_UNAVAILABLE","fixture secret");
  });
  const server=createApiHttpServer(runtime);
  server.listen(0,"127.0.0.1"); await once(server,"listening");
  t.after(async()=>{server.close();await once(server,"close");await runtime.close();});
  const base="http://127.0.0.1:"+(server.address() as {port:number}).port;
  async function post(path:string,app:string,body:unknown,id:string){
    const token=runtime.services.tokenService.issueAccessToken("user_alice",app);
    return fetch(base+path,{method:"POST",headers:{
      "authorization":"Bearer "+token,"x-app-id":app,"content-type":"application/json",
      "x-app-version":"1.5.0","x-request-id":id,"x-did":"test-business-install",
    },body:JSON.stringify(body)});
  }
  const chat="/api/v1/ai_novel/ai/chat-completions";
  const invalid=await post(chat,"ai_novel",encryptCreditsFixture({stream:"invalid"}),"encrypted-invalid");
  assert.equal(invalid.status,200);
  assert.equal(decodeCreditsFixture(await invalid.json()).code,"REQ_INVALID_BODY");
  for(const [sceneKey,reason] of [["quota","AINOVEL_QUOTA_INSUFFICIENT"],["event","AINOVEL_QUOTA_INSUFFICIENT"],["throw","REQ_INVALID_BODY"],["success",null]] as const){
    const response=await post(chat,"ai_novel",encryptCreditsFixture({stream:true,sceneKey}),sceneKey);
    assert.equal(response.status,200);assert.match(await response.text(),/data: /);
    const terminal=runtime.logger.records.find(x=>x.clientRequestId===sceneKey && typeof x.outcome==="string");
    assert.equal(terminal?.outcome,reason?"business_error":"finished");
    assert.equal(terminal?.reason,reason);
  }
  const discovery=await post("/api/v1/lighttick/reading/discovery/stream","lighttick",{query:"fixture"},"reading-fail");
  assert.equal(discovery.status,200);
  assert.match(await discovery.text(),/"type":"error","code":"READING_DISCOVERY_UNAVAILABLE"/);
  const records=runtime.logger.records.filter(x=>x.did==="test-business-install"&&typeof x.outcome==="string");
  assert.equal(records.length,6);
  assert.equal(records.find(x=>x.clientRequestId==="encrypted-invalid")?.outcome,"business_error");
  assert.equal(records.find(x=>x.clientRequestId==="reading-fail")?.reason,"READING_DISCOVERY_UNAVAILABLE");
  assert.equal(records.find(x=>x.clientRequestId==="reading-fail")?.outcome,"business_error");
  assert.equal(JSON.stringify(records).includes("fixture secret"),false);
});
