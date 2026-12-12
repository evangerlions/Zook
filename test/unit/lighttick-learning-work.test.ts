import test from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { InMemoryLightTickRepository } from "../../src/testing/in-memory-lighttick-repository.ts";
import { InMemoryJobQueue } from "../../src/infrastructure/queue/bullmq/in-memory-queue.ts";
import type { CourseReferenceSearch } from "../../src/modules/lighttick/learning/course-reference-search.ts";
import type { LightTickOwner } from "../../src/modules/lighttick/lighttick.types.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import { LearningRouteService } from "../../src/modules/lighttick/learning/learning-route.service.ts";
import { LearningWorkService, LEARNING_WORK_LIMITS } from "../../src/modules/lighttick/learning/learning-work.service.ts";
import { LearningWorkRunner } from "../../src/modules/lighttick/learning/learning-work.runner.ts";
import { LightTickWorker } from "../../src/modules/lighttick/lighttick-worker.ts";
import { LightTickAiRunner } from "../../src/modules/lighttick/ai/lighttick-ai-runner.ts";
import { digest } from "../../src/modules/lighttick/learning/native-learning.validation.ts";
import { routeFixture } from "../support/learning-route-fixture.ts";
const owner={appId:'lighttick' as const,userId:'learning-work-synthetic'},routeId='plan-learning-worker';
function setup(complete?: (input:any)=>Promise<any>, courseReferences?: Pick<CourseReferenceSearch, "find">,
  repo = new InMemoryLightTickRepository()){
  let now=new Date('2026-11-04T08:00:00Z');const queue=new InMemoryJobQueue();
  const native=new NativeLearningService(repo,true,()=>now),routes=new LearningRouteService(native);
  const work=new LearningWorkService(routes,queue,undefined,undefined,courseReferences);
  const llm={complete:complete??(async()=>({text:JSON.stringify(routeFixture().document),provider:'synthetic',providerModel:'fixture'}))} as any;
  const runner=new LearningWorkRunner(work,llm,{readFile:async()=>{throw Error('Unavailable owner file');},fetchUrl:async()=>{throw Error('Unexpected external fetch');}});
  return {repo,queue,native,routes,work,runner,llm,advance:(ms:number)=>{now=new Date(now.getTime()+ms);}};
}
async function expireLease(f:ReturnType<typeof setup>,id:string){
 const row=await f.work.store.get(owner,id);assert.ok(row?.leaseUntil);
 f.advance(Date.parse(row.leaseUntil)-f.native.clock().getTime()+1);
}
const platformCapacity=Math.min(LEARNING_WORK_LIMITS.dailyJobs,Math.floor(LEARNING_WORK_LIMITS.dailyEstimatedMicros/750000));
const request=()=>({kind:'route_draft',route_id:routeId,base_revision:0,brief:routeFixture().brief});
function signal(){let resolve!:(value?:any)=>void;const promise=new Promise<any>(r=>{resolve=r;});return {resolve,promise};}
test('existing worker dispatches durable work, restores missing queue delivery, and adopts only an explicitly reviewed draft once',async()=>{
  let calls=0;const f=setup(async input=>{calls++;assert.deepEqual(input.usageOwner,owner);assert.ok(input.signal instanceof AbortSignal);return {text:JSON.stringify(routeFixture().document),provider:'synthetic',providerModel:'fixture'};});
  f.queue.markNextAddAsFailure();const created=await f.work.create(owner,request(),'work-original-create');
  assert.equal((await f.work.read(owner,created.id)).error_code,'QUEUE_UNAVAILABLE');
  const worker=new LightTickWorker(new LightTickAiRunner(f.repo,f.llm),undefined,f.runner);
  assert.equal(await worker.recover(),1);
  assert.equal(JSON.stringify(f.queue.jobs).includes('Synthetic course'),false,'shared queue carries IDs, not source body');
  await f.queue.processDueJobs(job=>worker.process(job));
  const done=await f.work.read(owner,created.id);assert.equal(done.status,'succeeded');
  await f.runner.execute(owner,created.id);assert.equal(calls,1);
  assert.equal(await f.repo.learningRoutes.getLearningRoute(owner,routeId),undefined,'generation never publishes or creates a course');
  const b={base_revision:done.revision,base_route_revision:0,expected_digest:done.output_digest};
  const adopted=await f.work.adopt(owner,created.id,b,'work-adopt-original');
  assert.equal(adopted.result.published_version,0);assert.equal(adopted.result.status,'draft');
  assert.deepEqual(await f.work.adopt(owner,created.id,b,'work-adopt-original'),adopted);
  await assert.rejects(f.work.adopt(owner,created.id,{...b,base_revision:done.revision+1},'work-adopt-again'),{statusCode:409});
  await assert.rejects(f.work.read({...owner,userId:'other-owner'},created.id),{statusCode:404});
});
test("queued course generation uses public references with the confirmed learning conditions", async () => {
  const transactionOwner = new AsyncLocalStorage<LightTickOwner>();
  const repo = new class extends InMemoryLightTickRepository {
    override transaction<T>(owner: LightTickOwner, operation: () => Promise<T>) {
      return super.transaction(owner, () => transactionOwner.run(owner, operation));
    }
  }();
  const fixture = routeFixture();
  const brief = { ...fixture.brief, title: "Practical Statistics", level: "I can summarize survey data",
    goal: "Explain confidence intervals to my team in a short presentation" };
  const candidate = { title: "Introductory Statistics Syllabus", url: "https://college.edu/courses/statistics",
    summary: "The syllabus covers distributions, confidence intervals, and a final project." };
  const f = setup(async input => {
    const message = input.messages.find((message: { role: string }) => message.role === "user");
    const prompt = JSON.parse(message.content.split("\nINPUT_JSON=")[1]);
    assert.deepEqual(prompt.brief, brief);
    assert.deepEqual(prompt.course_reference_candidates, [{ number: 1, title: candidate.title, summary: candidate.summary }]);
    assert.match(message.content, /prerequisites, progression, and assessment/);
    assert.match(message.content, /"lesson_count":2.*"max_lesson_minutes":20/);
    return { text: JSON.stringify({ ...fixture.document, reference_numbers: [1] }), provider: "synthetic", providerModel: "fixture" };
  }, {
    async find(title, signal) {
      assert.equal(transactionOwner.getStore(), undefined);
      assert.equal(title, brief.title);
      assert.ok(signal instanceof AbortSignal);
      return { status: "available", candidates: [candidate] };
    },
  }, repo);
  const created = await f.work.create(owner, { ...request(), brief }, "work-course-references-create");
  assert.equal(created.status, "queued");
  const worker = new LightTickWorker(new LightTickAiRunner(f.repo, f.llm), undefined, f.runner);
  await f.queue.processDueJobs(job => worker.process(job));
  const done = await f.work.read(owner, created.id);
  assert.equal(done.status, "succeeded");
  const references = { status: "used", sources: [{ title: candidate.title, url: candidate.url }] };
  assert.deepEqual(done.output?.course_references, references);
  assert.equal(await f.repo.learningRoutes.getLearningRoute(owner, routeId), undefined);

  await f.work.adopt(owner, created.id, {
    base_revision: done.revision, base_route_revision: 0, expected_digest: done.output_digest,
  }, "work-course-references-adopt");
  const adopted = await f.work.read(owner, created.id);
  assert.deepEqual(adopted.output?.course_references, references);
  assert.equal(adopted.output_digest, done.output_digest);
  assert.deepEqual(adopted.adopted?.brief, brief);
});

test("queued course generation can finish without claiming references when search is unavailable", async () => {
  const f = setup(async input => {
    const message = input.messages.find((message: { role: string }) => message.role === "user");
    const prompt = JSON.parse(message.content.split("\nINPUT_JSON=")[1]);
    assert.equal(prompt.course_reference_candidates, undefined);
    return { text: JSON.stringify(routeFixture().document), provider: "synthetic", providerModel: "fixture" };
  }, { find: async () => ({ status: "unavailable", candidates: [] }) });

  const created = await f.work.create(owner, request(), "work-course-references-unavailable");
  await f.runner.execute(owner, created.id);
  const result = await f.work.read(owner, created.id);
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.output?.course_references, { status: "unavailable", sources: [] });
});

test('cancelled or superseded lease cannot persist a late model result after restart',async()=>{
  for(const cancel of [true,false]){
    const started=signal(),release=signal();let calls=0;
    const f=setup(async()=>{const attempt=++calls;if(attempt===1){started.resolve();await release.promise;}
      const document=routeFixture().document;document.stages[0].title=attempt===1?'Old attempt':'Winning attempt';
      return {text:JSON.stringify(document),provider:'synthetic',providerModel:'fixture'};
    });
    const created=await f.work.create(owner,request(),'work-lease-original'),first=f.runner.execute(owner,created.id);await started.promise;
    if(cancel){const current=await f.work.read(owner,created.id);await f.work.cancel(owner,created.id,{base_revision:current.revision},'work-cancel-original');}
    else{await expireLease(f,created.id);const restarted=new LearningWorkRunner(f.work,f.llm,f.runner.sources);await restarted.execute(owner,created.id);}
    release.resolve();await first;const result=await f.work.read(owner,created.id);
    assert.equal(result.status,cancel?'cancelled':'succeeded');
    if(cancel)assert.equal(result.output,null);else{assert.equal(result.attempt,2);assert.equal(result.output!.document.stages[0].title,'Winning attempt');}
  }
});
test('invalid model data, owner revocation, daily budget and original-body identity never publish or leak a draft',async()=>{
  const f=setup(async()=>({text:JSON.stringify({...routeFixture().document,lessons:[]}),provider:'synthetic',providerModel:'fixture'}));
  const created=await f.work.create(owner,request(),'work-invalid-original');await f.runner.execute(owner,created.id);
  assert.equal((await f.work.read(owner,created.id)).error_code,'LEARNING_OUTPUT_INVALID');
  await assert.rejects(f.work.create(owner,{...request(),brief:{...routeFixture().brief,title:'Different body'}},'work-invalid-original'),{code:'LIGHTTICK_IDEMPOTENCY_MISMATCH'});
  const second=await f.work.create(owner,request(),'work-before-revocation');
  const a=(await f.native.authority(owner))!;await f.native.consent(owner,{base_revision:a.revision,reading_enabled:false,private_enabled:false},'work-revoke-reading');
  await f.runner.execute(owner,second.id);assert.equal((await f.work.store.get(owner,second.id))?.output,null);
  await assert.rejects(f.work.read(owner,second.id),{statusCode:403});
  const g=setup();for(let i=0;i<platformCapacity;i++)await g.work.create(owner,request(),'work-budget-'+i);
  await assert.rejects(g.work.create(owner,request(),'work-budget-third'),{statusCode:429});
  assert.equal((await g.repo.learningRoutes.listLearningRoutes(owner,'',100)).length,0);
});
test('bounded source collection preserves provenance and file work runs outside owner transactions',async()=>{
  const f=setup();let fetched=0;
  const runner=new LearningWorkRunner(f.work,f.llm,{readFile:async(o,key)=>{assert.equal(o.userId,owner.userId);assert.equal(key,'files/lighttick/synthetic.txt');return 'Owned file content';},
    fetchUrl:async()=>{fetched++;return 'Reviewed page content';},writeFile:async(o,id,name,content)=>({storage_key:'files/lighttick/'+id+'.txt',file_name:name,size_bytes:Buffer.byteLength(content)})});
  const job=await f.work.create(owner,{kind:'collect_sources',route_id:routeId,base_revision:0,sources:[{kind:'file',title:'File',storage_key:'files/lighttick/synthetic.txt'},{kind:'url',title:'URL',url:'https://example.com/source'}]},'work-collect-original');
  await runner.execute(owner,job.id);const result=await f.work.read(owner,job.id);
  assert.equal(result.status,'succeeded');assert.equal(fetched,1);assert.equal(result.output!.sources[0].digest,digest('Owned file content'));
  const file=await f.work.create(owner,{kind:'file_ingest',route_id:routeId,base_revision:0,file_name:'synthetic.txt',content:'Explicit user text'},'work-file-original');
  await runner.execute(owner,file.id);assert.equal((await f.work.read(owner,file.id)).output!.file.file_name,'synthetic.txt');
});
test('cancel polling aborts supported model transport without accepting a late completion',async()=>{
 const started=signal(),aborted=signal();
 const f=setup(async input=>{started.resolve();return new Promise((_,reject)=>{input.signal.addEventListener('abort',()=>{aborted.resolve();reject(Error('Transport cancelled'));},{once:true});});});
 const job=await f.work.create(owner,request(),'work-transport-cancel'),running=f.runner.execute(owner,job.id);await started.promise;
 const current=await f.work.read(owner,job.id);await f.work.cancel(owner,job.id,{base_revision:current.revision},'work-transport-stop');
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{await Promise.race([Promise.all([running,aborted.promise]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Cancellation did not abort model transport')),2500);})]);}finally{if(timer)clearTimeout(timer);}
 assert.equal((await f.work.read(owner,job.id)).status,'cancelled');assert.equal((await f.work.read(owner,job.id)).output,null);
});

test('final commit rejects membership revocation and a lease expiring during authorization',async()=>{
 for(const expire of [false,true]){
  const f=setup();let checks=0;
  const runner=new LearningWorkRunner(f.work,f.llm,f.runner.sources,async()=>{
   if(++checks===3){if(expire)await expireLease(f,job.id);else throw Object.assign(Error('Membership revoked'),{statusCode:403});}
  });
  const job=await f.work.create(owner,request(),'work-final-authorization');await runner.execute(owner,job.id);
  const current=await f.work.read(owner,job.id);assert.equal(current.output,null);
  assert.equal(current.status,expire?'running':'failed');
  if(expire){await f.runner.execute(owner,job.id);assert.equal((await f.work.read(owner,job.id)).attempt,2);}
  else assert.equal(current.error_code,'LEARNING_CONTEXT_STALE');
 }
});

test('personal generation bypasses platform daily limits and never consumes platform allowance',async()=>{
  const f=setup();
  for(let i=0;i<platformCapacity;i++)await f.work.create(owner,request(),'platform-budget-'+i);
  await assert.rejects(f.work.create(owner,request(),'platform-over-budget'),{statusCode:429});
  await f.repo.personalModels.save(owner,{mode:'personal',revision:1,base_url:'https://model.example/v1',model_name:'my-model',secret:null,updated_at:null},0);
  for(let i=0;i<21;i++){
    const job=await f.work.create(owner,request(),'personal-'+i);
    const stored=await f.work.store.get(owner,job.id);
    assert.equal(stored!.reservedMicros,0);
    assert.deepEqual(stored!.input.model_selection,{mode:'personal',revision:1});
  }
  await f.repo.personalModels.save(owner,{mode:'platform',revision:2,base_url:null,model_name:null,secret:null,updated_at:null},1);
  await assert.rejects(f.work.create(owner,request(),'platform-still-over-budget'),{statusCode:429});
});

test('personal tasks do not use up platform task count after switching models',async()=>{
  const f=setup();
  await f.repo.personalModels.save(owner,{mode:'personal',revision:1,base_url:'https://model.example/v1',model_name:'my-model',secret:null,updated_at:null},0);
  for(let i=0;i<21;i++)await f.work.create(owner,request(),'personal-count-'+i);
  await f.repo.personalModels.save(owner,{mode:'platform',revision:2,base_url:null,model_name:null,secret:null,updated_at:null},1);
  const job=await f.work.create(owner,request(),'platform-after-personal');
  assert.equal((await f.work.store.get(owner,job.id))!.reservedMicros,750000);
});

test('personal mode exempts every server work kind from the exhausted platform budget',async()=>{
  const f=setup();
  for(let i=0;i<platformCapacity;i++)await f.work.create(owner,request(),'platform-fill-'+i);
  await assert.rejects(f.work.create(owner,request(),'platform-over-budget'),{statusCode:429});
  await f.repo.personalModels.save(owner,{mode:'personal',revision:1,base_url:'https://model.example/v1',model_name:'my-model',secret:null,updated_at:null},0);
  const file=await f.work.create(owner,{kind:'file_ingest',route_id:routeId,base_revision:0,file_name:'notes.txt',content:'Personal mode text'},'personal-file-ingest');
  const stored=await f.work.store.get(owner,file.id);
  assert.equal(stored!.reservedMicros,0);
  assert.deepEqual(stored!.input.model_selection,{mode:'personal',revision:1});
  const collect=await f.work.create(owner,{kind:'collect_sources',route_id:routeId,base_revision:0,sources:[{kind:'text',title:'Note',text:'Personal source'}]},'personal-collect-sources');
  assert.equal((await f.work.store.get(owner,collect.id))!.reservedMicros,0);
});

test("ordinary chapter drafting freezes useful points from a long published predecessor without completing it", async () => {
  const f = setup();
  const fixture = routeFixture();
  fixture.brief.goal = "统一案例：北辰客户门户计划11月22日试用，10项功能完成8项。";
  fixture.document.lessons[0]!.exercise = "请把事实按类别分类：A. 计划11月22日试用；B. 10项功能完成8项。例：进展：B...；风险：A...。";
  const saved = await f.routes.save(owner, routeId, { base_revision: 0, ...fixture }, "continuity-route-save");
  const route = await f.routes.publish(owner, routeId, { base_revision: saved.revision }, "continuity-route-publish");
  const chapterTwo = { kind: "lesson_draft", route_id: routeId, base_revision: route.revision, number: 2 };
  await assert.rejects(f.work.create(owner, chapterTwo, "continuity-out-of-order"), { statusCode: 409 });
  const fact = "北辰客户门户计划11月22日试用，10项功能中完成8项，剩2项联调。";
  const padding = "一段没有关键资料的普通教学文字。\n".repeat(900);
  const previous = await f.routes.publishLesson(owner, routeId, 1, {
    base_revision: route.revision, base_lesson_revision: 0, lesson_id: "lesson-continuity-one",
    content: "## 概念\n" + padding + "\n## 示范\n" + fact + "\n## 迁移任务\n假设全部20项功能已经完成。",
  }, "continuity-first-publish");
  const command = { ...chapterTwo, base_revision: previous.route_revision };
  const next = await f.work.create(owner, command, "continuity-second-draft");
  const row = await f.work.store.get(owner, next.id);
  assert.equal(row?.input.course_continuity.outline_version, 1);
  assert.deepEqual(row?.input.course_continuity.review_case.labeled_facts, [
    { label: "A", fact: "计划11月22日试用" },
    { label: "B", fact: "10项功能完成8项" },
  ]);
  const frozen = row?.input.course_continuity.previous;
  assert.equal(frozen.version, previous.content_version);
  assert.ok(frozen.key_points.includes(fact));
  assert.ok(!frozen.key_points.some((point: string) => point.includes("20项")));
  assert.ok(Buffer.byteLength(JSON.stringify(frozen.key_points)) < 2000);
  assert.equal((await f.native.privateState(owner, previous.id, previous.content_version)).completed, false);
  assert.deepEqual(await f.work.create(owner, command, "continuity-second-draft"), next);
});
