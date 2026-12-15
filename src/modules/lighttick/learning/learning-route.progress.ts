import type { NativeLearningService } from "./native-learning.service.ts";
import type { LightTickOwner } from "../lighttick.types.ts";
import { fail } from "./native-learning.validation.ts";
import { tutorFollowupPrerequisite } from "./tutor-followup.ts";
import { STRUCTURED_THINKING_FOLLOWUP, tutorMaterial } from "./tutor-material.ts";
import { routeMasteryLabels } from "./concept-ledger.ts";
import { businessDateAt } from "../lighttick-today.service.ts";
// Preserve the legacy Python banker-rounding percentage semantics.
function counts(total: number, published: number, completed: number) {
  const raw=total?completed*100/total:0, lower=Math.floor(raw);
  const percent=raw-lower===0.5 ? lower%2===0?lower:lower+1 : Math.round(raw);
  return {total_lessons:total,published_lessons:published,completed_lessons:completed,percent};
}
export async function routeProgress(native: NativeLearningService, owner: LightTickOwner, id: string, showTutorFollowup = false) {
  const repo=native.repository;
  return repo.transaction(owner,async()=>{
    const a=await native.requireActive(owner);if(!a.readingEnabled)fail(403,"Reading consent is required.");
    const route=await repo.learningRoutes.getLearningRoute(owner,id);
    if(!route?.publishedVersion)fail(404,"Formal course route is not published.");
    const v=(await repo.learningRoutes.getLearningRouteVersion(owner,id,route.publishedVersion))!;
    const facts=await repo.learningRoutes.readRouteProgressFacts(owner,id);
    const completed=(n:number)=>facts.some(f=>f.number===n&&(a.privateEnabled&&f.completed||f.sourceCompleted));
    const stages=v.document.stages.map((stage,index)=>{
      const specs=v.document.lessons.filter(l=>l.stage===index+1);
      return {number:index+1,title:stage.title,...counts(specs.length,specs.filter(l=>facts.some(f=>f.number===l.number)).length,specs.filter(l=>completed(l.number)).length)};
    });
    const followup = showTutorFollowup && route.status === "active" && v.document.lessons.some(lesson => lesson.number === 2)
      && await tutorFollowupPrerequisite(repo, owner, id, a, facts);
    const material = followup ? tutorMaterial(STRUCTURED_THINKING_FOLLOWUP) : undefined;
    // AINovel 借鉴批次 4：掌握标签（练过／独立通过／待复习）。needs_review 只出标签，
    // 不改 completed——「学完」事实由本行 completed 原样保留。
    const today=businessDateAt(native.clock(),(await repo.getProfile(owner))?.timezone??"UTC");
    const mastery=await routeMasteryLabels(repo,owner,id,today);
    return {id,name:v.brief.title,version:v.version,status:route.status as "active"|"paused"|"archived",
      ...(material && { next_tutor_lesson: { number: 2, tutor_topic: STRUCTURED_THINKING_FOLLOWUP, title: material.title,
        source_title: material.source.title } }),
      ...counts(v.document.lessons.length,facts.length,v.document.lessons.filter(l=>completed(l.number)).length),stages,
      lessons:v.document.lessons.map(l=>({number:l.number,stage:l.stage,topic:l.topic,requires:l.requires,kind:l.kind,
        lesson_id:facts.find(f=>f.number===l.number)?.lessonId??null,content_version:facts.find(f=>f.number===l.number)?.contentVersion??null,completed:completed(l.number),
        ...(mastery.get(l.number)?{mastery:mastery.get(l.number)}:{})}))};
  });
}
export async function compatibleRouteProgress(native: NativeLearningService, owner: LightTickOwner, webUrl: string | null) {
  return native.repository.transaction(owner,async()=>{
    const a=await native.requireActive(owner);
    if(!a.readingEnabled||!webUrl)return null;
    const routes=await native.repository.learningRoutes.listLearningRoutes(owner,"",101,true);
    if(routes.length>100)fail(409,"Course progress exceeds compatibility capacity; use paginated routes.");
    const plans=[];
    for(const route of routes){const {lessons,...p}=await routeProgress(native,owner,route.id);
      if(p.name.length>500||p.stages.length>100||p.stages.some(s=>s.title.length>500))fail(409,"Course exceeds legacy progress capacity; use the canonical route projection.");
      plans.push(p);
    }
    if(!plans.length)return null;
    const observed=native.clock().toISOString();
    return {source_revision:a.revision,observed_at:observed,received_at:observed,web_url:webUrl,plans};
  });
}
