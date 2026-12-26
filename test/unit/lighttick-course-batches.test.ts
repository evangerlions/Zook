import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryLightTickRepository } from "../../src/testing/in-memory-lighttick-repository.ts";
import { InMemoryJobQueue } from "../../src/infrastructure/queue/bullmq/in-memory-queue.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import { LearningRouteService } from "../../src/modules/lighttick/learning/learning-route.service.ts";
import { LearningWorkRunner } from "../../src/modules/lighttick/learning/learning-work.runner.ts";
import { LearningWorkService } from "../../src/modules/lighttick/learning/learning-work.service.ts";
import { batchCalls } from "../../src/modules/lighttick/learning/course-batches.ts";
import { compactDesign, sampleCheckpoint } from "../../src/modules/lighttick/learning/checkpoint-sampling.ts";
import { syntheticLearningOutput } from "../support/lesson-draft-fixture.ts";

const owner={appId:"lighttick" as const,userId:"edge-user"};
const route_id="plan-edge-regression";
const brief={title:"从客户端到端智能",goal:"特征提取、训练与端侧部署",level:"客户端开发",pacing:"weekly",weeks:16,sessions:2,minutes:45};
const titles=["数据与特征","训练与评估","语义与部署","真机与端云"];
const plan={prerequisites:"客户端经验",stages:titles.map((title,i)=>({title,goal:"写出"+title+"实验",end:(i+1)*8}))};
function setup(fault:"retry"|"reject"|"cancel"|"none"){
  const repo=new InMemoryLightTickRepository();
  const native=new NativeLearningService(repo,true);
  const routes=new LearningRouteService(native);
  const work=new LearningWorkService(routes,new InMemoryJobQueue());
  const starts:number[]=[];
  let id="";
  const llm={complete:async (req:any)=>{
    const input=JSON.parse(req.messages[1].content.split("INPUT_JSON=").at(-1));
    let reply:any;
    if(input.task==="course_plan") reply=plan;
    else if(input.task==="course_batch"){
      const n=input.slots[0].number;
      starts.push(n);
      if(n===9 && fault==="cancel"){
        const current=await work.read(owner,id);
        await work.cancel(owner,id,{base_revision:current.revision},"cancel-course-id");
      }
      if(n===9 && fault==="retry" && starts.length===2)
        return {finishReason:"length",text:'{"lessons":['};
      const lessons=input.slots.map((slot:any)=>({topic:"训练样本"+slot.number,goal:"写出一行样本",exercise:"用两条事件标注一条样本",assessment:"标签可核查"}));
      if(n===9 && fault==="reject") lessons.pop();
      reply={lessons};
    } else reply=syntheticLearningOutput(input);
    return {text:JSON.stringify(reply),provider:"test",providerModel:"fixture",finishReason:"stop"};
  }};
  const runner=new LearningWorkRunner(work,llm as any,{} as any);
  async function generate(){
    const entry=await work.create(owner,{kind:"route_draft",route_id,base_revision:0,brief},"edge-route-create");
    id=entry.id;
    await runner.execute(owner,id);
    return work.read(owner,id);
  }
  return {generate,starts,work,routes,runner,native};
}
test("32 lessons: repair only the truncated batch, adopt, publish, validate first lesson and complete",async()=>{
  const f=setup("retry");
  const draft=await f.generate();
  assert.equal(draft.status,"succeeded",draft.error_message??"");
  assert.deepEqual(f.starts,[1,9,9,17,25]);
  assert.equal(draft.progress?.lesson_count_so_far,32);
  const lessons=draft.output!.document.lessons;
  assert.equal(lessons.length,32);
  for(const [i,l] of lessons.entries()){
    assert.equal(l.stage,Math.floor(i/8)+1);
    assert.equal(l.kind,i===31?"review":"lesson");
    assert.equal(l.minutes,45);
    assert.deepEqual(l.requires,i?[i]:[]);
  }
  const saved=await f.work.adopt(owner,draft.id,{base_revision:draft.revision,base_route_revision:0,expected_digest:draft.output_digest},"edge-route-adopt");
  const pub=await f.routes.publish(owner,route_id,{base_revision:saved.result.revision},"edge-route-publish");
  const job=await f.work.create(owner,{kind:"lesson_draft",number:1,route_id,base_revision:pub.revision},"edge-lesson-draft");
  await f.runner.execute(owner,job.id);
  const body=await f.work.read(owner,job.id);
  assert.equal(body.status,"succeeded",body.error_message??"");
  assert.equal(body.output!.solvability.answerable,true);
  const {result:l}=await f.work.adopt(owner,job.id,{base_revision:body.revision,base_route_revision:pub.revision,expected_digest:body.output_digest},"edge-lesson-adopt");
  await f.native.privateCommand(owner,l.id,{content_version:l.content_version,action:"complete",base_revision:0},"edge-complete-1");
  assert.equal((await f.native.privateState(owner,l.id,l.content_version)).completed,true);
});
test("invalid batch fails closed, names the range, never silently cuts a lesson",async()=>{
  const f=setup("reject"); const draft=await f.generate();
  assert.deepEqual(f.starts,[1,9,9]);
  assert.equal(draft.status,"failed");assert.equal(draft.output,null);
  assert.match(draft.error_message!,/Batch 9-16: Lesson count: expected 8, got 7/);
});
test("cancellation fences off later model calls",async()=>{
  const f=setup("cancel");assert.equal((await f.generate()).status,"cancelled");
  assert.deepEqual(f.starts,[1,9]);
});
test("account for calls without increasing personal, tutor, or frozen jobs",()=>{
  const input={brief,model_selection:{mode:"platform"}};
  assert.equal(batchCalls(input,0),7);
  assert.equal(batchCalls(input,1),0);
  assert.equal(batchCalls({...input,model_selection:{mode:"personal"}},0),0);
  assert.equal(batchCalls({...input,tutor_topic:"starter"},0),0);
});
test("graduation context samples the whole course without changing original designs",()=>{
  const all=Array.from({length:32},(_,i)=>({number:i+1,objective:"分析模型",kind:"lesson",design:{primary_concept:"模型",unused:"x".repeat(5000)}}));
  const sampled=sampleCheckpoint(all.map(compactDesign),5);
  assert.deepEqual(sampled.map(s=>s.number),[1,9,17,24,32]);
  assert.ok(JSON.stringify(sampled).length<2000);
  assert.equal(all[0]!.design.unused.length,5000);
});
