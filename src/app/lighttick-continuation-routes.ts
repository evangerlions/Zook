import { normalizeBreakdown } from "../modules/lighttick/lighttick-effort-breakdown.ts";
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats,{ type FormatsPlugin } from 'ajv-formats';
import { LightTickConditionCommandSchema, LightTickReviewAgreementCommandSchema } from '../generated/openapi/public-contracts.generated.ts';
import { ApplicationError } from '../shared/errors.ts';
import type { HttpRequest } from '../shared/types.ts';
import type { LightTickOwner,LightTickGoalRow } from '../modules/lighttick/lighttick.types.ts';
import type { LightTickRepository } from '../modules/lighttick/lighttick.repository.ts';
import { GoalConditionsService } from '../modules/lighttick/goal-context/goal-conditions.service.ts';
import type { ReviewAgreementCommand } from '../modules/lighttick/goal-context/review-agreements.ts';
import { manualTaskData } from '../modules/lighttick/manual/manual-planning.service.ts';
import { reflectionData } from '../modules/lighttick/lighttick-reflection.service.ts';
const ajv=new Ajv2020({ strict: false,allErrors: true });
(addFormats as unknown as FormatsPlugin)(ajv);
const validate=ajv.compile(LightTickConditionCommandSchema);
const validateAgreement=ajv.compile(LightTickReviewAgreementCommandSchema);
export const continuationGoalData=(g: LightTickGoalRow) => ({ id: g.id,title: g.title,status: g.status,version: g.version,completion_criteria: typeof g.constraints.completion_criteria==='string'? g.constraints.completion_criteria:'',closure_outcome: g.constraints.closure_outcome??null });
export async function handleContinuationRequest(repository: LightTickRepository,owner: LightTickOwner,request: HttpRequest,assertActive: () => Promise<void>,clock=() => new Date()) {
  const match=/^\/api\/v1\/lighttick\/goals\/([a-zA-Z0-9_-]{1,128})\/(continuation|conditions|review-agreements)$/.exec(request.path);
  if(!match)
    return undefined;
  const service=new GoalConditionsService(repository,clock,assertActive);
  if(request.method==='GET'&&match[2]==='continuation') {
    const start=request.query?.period_start,end=request.query?.period_end;
    if(typeof start!=='string'||typeof end!=='string')
      throw new ApplicationError(400,'REQ_FIELD_REQUIRED','An explicit review window is required.');
    const c=await service.context(owner,match[1],start,end);
    return {
      continuation_enabled: process.env.LIGHTTICK_NATIVE_CONTINUATION_ENABLED!=='0',goal: continuationGoalData(c.goal),period_start: start,period_end: end,tasks: c.tasks.map(t => ({ ...manualTaskData(t,c.timezone),lineage_id: t.lineageId??t.id,actual_minutes: t.actualMinutes??null,// G5b 投入分账：逐笔来源累计（旧账按 G5a「来源未知」规则入账）。
      actual_minutes_by_source: t.actualMinutes===undefined||t.actualMinutes===null?null:normalizeBreakdown(t.actualMinutesBySource,t.actualMinutes) })),reflections: c.reflections.map(reflectionData),conditions: c.conditions,daily_limits: c.daily_limits,
      ...(c.condition_adjustment ? { condition_adjustment: c.condition_adjustment } : {}),
      ...(c.agreements ? { agreements: c.agreements, applicable_agreement_ids: c.applicable_agreement_ids } : {}),
      plans: c.plans.map(p => { const d=p.proposal.draft as any; return { id: p.id,title: d?.title??c.goal.title,status: p.status,period_start: p.periodStart.slice(0,10),period_end: p.periodEnd.slice(0,10),source_reflection_id: d?.source_reflection_id??null,source_reflection_version: d?.source_reflection_version??null }; })
    };
  }
  if(request.method==='POST'&&match[2]!=='continuation') {
    const key=request.headers['idempotency-key']??request.headers['Idempotency-Key']??'';
    if(process.env.LIGHTTICK_NATIVE_CONTINUATION_ENABLED==='0'&&!await repository.getOperation(owner,key))
      throw new ApplicationError(503,'LIGHTTICK_APP_DISABLED','New continuation writes are unavailable; saved history and accepted requests remain available.');
    if (match[2] === 'review-agreements') {
      if (!validateAgreement(request.body))
        throw new ApplicationError(422,'LIGHTTICK_PLAN_CONSTRAINT_FAILED','Review the agreement, date window, and versions.');
      const result = await service.confirmAgreement(owner, match[1], key, request.body as ReviewAgreementCommand);
      return { goal: continuationGoalData(result.goal), agreement: result.agreement };
    }
    if(!validate(request.body))
      throw new ApplicationError(422,'LIGHTTICK_PLAN_CONSTRAINT_FAILED','Review the condition, date window, and versions.');
    const result=await service.confirm(owner,match[1],key,request.body as unknown as Record<string,unknown>);
    return { goal: continuationGoalData(result.goal),condition: result.condition };
  }
  throw new ApplicationError(404,'LIGHTTICK_RESOURCE_NOT_FOUND','Continuation route was not found.');
}
