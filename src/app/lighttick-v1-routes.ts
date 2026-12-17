import { handleBackupRequest } from "./lighttick-backup-routes.ts";
import { handleFocusRequest } from "./lighttick-focus-routes.ts";
import { handleConfirmedPlanReschedule } from "./lighttick-confirmed-plan-reschedule-routes.ts";
import {
  bodyOf, idempotencyKeyOf, idempotent, numberOf, recordFact, response, stringOf,
} from "./lighttick-v1-http.ts";
import { handleHouseholdFinanceRequest } from "./lighttick-household-finance-routes.ts";
import { handleInvestmentBucketRequest } from "./lighttick-investment-bucket-routes.ts";
import { handleInvestmentJournalRequest } from "./lighttick-investment-journal-routes.ts";
import { assertGuestRouteAllowed } from "./lighttick-guest-route-policy.ts";
import {handleAccountSettingsRequest} from "./lighttick-account-settings-routes.ts";
import { handleLocalGenerationRequest } from "./lighttick-local-generation-routes.ts";
import { createLightTickAiRun } from "../modules/lighttick/ai/lighttick-ai-run-record.ts";
import {handleResearchRequest} from "./lighttick-research-routes.ts";
import {handleMarketRequest} from "./lighttick-market-routes.ts";
import {handleInvestmentRequest} from "./lighttick-investment-routes.ts";
import {handleKnowledgeRequest} from "./lighttick-knowledge-routes.ts";
import {handleManualRequest} from './lighttick-manual-routes.ts';
import {profileData,goalData,variantData,variantsData,taskData,planData,reviewData,proposalData,runData} from "./lighttick-route-mappers.ts";
import { handleRecordRequest } from "./lighttick-record-routes.ts";
import { handleSearchRequest } from "./lighttick-search-routes.ts";
import { handleRhythmRequest, handleLearningContinuationRequest } from "./lighttick-rhythm-routes.ts";
import { handleBehaviorRequest } from "./lighttick-behavior-routes.ts";
import { handleKnowledgeGraphRequest, handleReflectionAssistRequest } from "./lighttick-knowledge-graph-routes.ts";
import { handleGoalWorkspaceRequest, handleAiEvidenceRequest } from "./lighttick-workspace-evidence-routes.ts";
import { handleStudyNotesRequest } from "./lighttick-study-routes.ts";
import { handleContinuationRequest } from './lighttick-continuation-routes.ts';
import { handleGoalAgreementRequest } from './lighttick-goal-agreement-routes.ts';
import { handleReflectionRequest } from "./lighttick-reflection-routes.ts";
import { LIGHTTICK_APP_ID } from "../modules/lighttick/lighttick-app.ts";
import type { LightTickRuntime } from "../modules/lighttick/lighttick-runtime.ts";
import type { LightTickAiRunRow, LightTickOwner } from "../modules/lighttick/lighttick.types.ts";
import { ApplicationError } from "../shared/errors.ts";
import type { HttpRequest, HttpResponse } from "../shared/types.ts";
import { assertIanaTimezone } from "../modules/lighttick/lighttick-profile.service.ts";
import { buildLightTickPublicConfiguration } from "../modules/lighttick/lighttick-public-config.ts";
import type { BackendRouteContext } from "./backend-route-context.ts";
import type { LightTickAiSceneName } from "../modules/lighttick/ai/lighttick-ai-scenes.ts";
import { taskProgressCommandOf } from "../modules/lighttick/lighttick-task-progress-command.ts";
import { handleLightTickNextWeekAdvice } from "./lighttick-next-week-routes.ts";
import { handleProfileOnboardingRequest } from "./lighttick-profile-routes.ts";
import { handlePlanningCalendarRequest } from "./lighttick-planning-calendar-routes.ts";
import { handleTaskPrerequisiteRequest } from "./lighttick-task-prerequisite-routes.ts";
import { readWeeklyPlanningCapacity, saveWeeklyPlanningCapacity } from "../modules/lighttick/planning/weekly-capacity.ts";
import { handlePlanningExecutionReadRequest } from "./lighttick-planning-execution-read-routes.ts";
import { handleBillingRequest } from "./lighttick-billing-handler.ts";
import { planSubjectData } from "../modules/lighttick/planning/subject-plan-projection.ts";
import { subjectIdForPlan } from "../modules/lighttick/planning/goal-subjects.ts";
import { handleHouseholdAnalysisRequest } from "./lighttick-household-analysis-routes.ts";
const PREFIX = "/api/v1/lighttick/";
type Json = Record<string, unknown>;
function reviewCadenceOf(value: unknown): { layers: ("day" | "week" | "month")[] } | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ApplicationError(400, "REQ_FIELD_INVALID", "review_cadence is invalid.");
  const layers = (value as Json).layers;
  if (!Array.isArray(layers) || layers.some(layer => !["day", "week", "month"].includes(layer as string)))
    throw new ApplicationError(400, "REQ_FIELD_INVALID", "review_cadence.layers is invalid.");
  return { layers: [...new Set(layers as ("day" | "week" | "month")[])] };
}
async function createRun(runtime: LightTickRuntime, owner: LightTickOwner, kind: string, sceneName: LightTickAiSceneName,
  resourceId: string | undefined, input: Json): Promise<LightTickAiRunRow> {
  await runtime.scopePolicy.assertFull();
  return createLightTickAiRun(runtime.repository, owner, kind, sceneName, resourceId, input, new Date().toISOString());
}

export async function tryHandleLightTickV1Routes(context: BackendRouteContext, enabled: boolean,
  runtime: LightTickRuntime | undefined, request: HttpRequest): Promise<HttpResponse<unknown> | undefined> {
  if (!request.path.startsWith(PREFIX)) return undefined;
  const methodOverride = request.headers["x-http-method-override"] ?? request.headers["X-HTTP-Method-Override"];
  if (methodOverride !== undefined) {
    const acceptsPatchOverride = request.path === `${PREFIX}profile` || request.path === `${PREFIX}planning-capacity` ||
      /^\/api\/v1\/lighttick\/manual-plans\/[a-zA-Z0-9_-]{1,128}$/.test(request.path);
    if (!acceptsPatchOverride || request.method !== "POST" || methodOverride.toUpperCase() !== "PATCH")
      throw new ApplicationError(400, "REQ_METHOD_OVERRIDE_INVALID", "HTTP method override is not allowed for this route.");
    request = { ...request, method: "PATCH" };
  }
  if (request.method === "GET" && request.path === `${PREFIX}public/config`) {
    const requestAppId = request.headers["x-app-id"] ?? request.headers["X-App-Id"];
    if (requestAppId && requestAppId !== LIGHTTICK_APP_ID)
      throw new ApplicationError(403, "AUTH_APP_SCOPE_MISMATCH", `X-App-Id must match ${LIGHTTICK_APP_ID}.`);
    if (request.headers.authorization ?? request.headers.Authorization)
      await context.authenticateProductRequest(request, LIGHTTICK_APP_ID);
    const config = await context.database.findAppConfig(LIGHTTICK_APP_ID, "admin.delivery_config");
    const result = response(context, request, buildLightTickPublicConfiguration(enabled, config, undefined, runtime?.planningEnabled === true));
    result.headers = { ...result.headers, "Cache-Control": "no-store" };
    return result;
  }
  if (!enabled || !runtime) throw new ApplicationError(503, "LIGHTTICK_APP_DISABLED", "LightTick is not enabled for this deployment.");
  if (request.method === "POST" && request.path === `${PREFIX}account/guest-sessions`) {
    if (!runtime.guestIdentity) throw new ApplicationError(503, "LIGHTTICK_APP_DISABLED", "LightTick guest sessions are unavailable.");
    const body = bodyOf(request); const platform = stringOf(body.platform, "platform");
    if (platform !== "ios" && platform !== "android") throw new ApplicationError(400, "REQ_FIELD_INVALID", "platform is invalid.");
    const timezone = stringOf(body.timezone, "timezone"); assertIanaTimezone(timezone);
    const deviceSecret = stringOf(body.device_secret, "device_secret");
    if (deviceSecret.length < 32 || deviceSecret.length > 4096)
      throw new ApplicationError(400, "REQ_FIELD_INVALID", "device_secret is invalid.");
    const operationId = idempotencyKeyOf(request);
    const created = await runtime.guestIdentity.createOrRecover({
      deviceId: stringOf(body.device_id, "device_id"), deviceSecret, platform, timezone,
      locale: stringOf(body.locale, "locale"), appVersion: stringOf(body.app_version, "app_version"),
      idempotencyKey: operationId, ipAddress: request.ipAddress ?? "unknown", requestId: request.requestId,
    });
    await recordFact(runtime, request, created.record.userId, "lighttick_guest_created", operationId, "account",
      { operation_id: operationId, account_kind: "guest", platform });
    return response(context, request, { account_kind: "guest", user_id: created.record.userId,
      device_id: created.record.deviceId, access_token: created.session.accessToken,
      refresh_token: created.session.refreshToken, expires_in: created.session.expiresIn,
      guest_expires_at: created.record.expiresAt, upgrade_token: created.upgradeToken }, 201);
  }
  const auth = await context.authenticateProductRequest(request, LIGHTTICK_APP_ID);
  const owner: LightTickOwner = { appId: LIGHTTICK_APP_ID, userId: auth.userId };
  const guest = runtime.guestIdentity ? await runtime.guestIdentity.getActive(auth.userId) : undefined;
  if (guest) assertGuestRouteAllowed(request);
  await runtime.scopePolicy.assertRequest(request);
  const assertActive=async()=>{
    await runtime.scopePolicy.assertRequest(request);
    const membership=await context.database.findAppUser(owner.appId,owner.userId),user=await context.database.findUserById(owner.userId);
    if(membership?.status!=="ACTIVE"||user?.status!=="ACTIVE")throw new ApplicationError(403,"AUTH_ACCESS_DENIED","Account access is unavailable.");
  };
  const householdAnalysis = await handleHouseholdAnalysisRequest(runtime, owner, request, assertActive);
  if (householdAnalysis !== undefined) {
    const result = response(context, request, householdAnalysis);
    result.headers = { ...result.headers, "Cache-Control": "no-store" };
    return result;
  }
  const localGeneration = await handleLocalGenerationRequest(context, runtime, owner, request, async () => {
    await context.authenticateProductRequest(request, LIGHTTICK_APP_ID);
    await assertActive();
  });
  if (localGeneration) return localGeneration;
  const householdFinance = handleHouseholdFinanceRequest(runtime.repository, owner, request, assertActive);
  if (householdFinance !== undefined) {
    const result = response(context, request, await householdFinance);
    result.headers = { ...result.headers, "Cache-Control": "no-store" };
    return result;
  }
  const modelResult=await handleAccountSettingsRequest(runtime,owner,request,assertActive);if(modelResult!==undefined){const result=response(context,request,modelResult);result.headers={...result.headers,"Cache-Control":"no-store"};return result;}
  const researchResult=await handleResearchRequest(runtime.repository,owner,request,assertActive);if(researchResult!==undefined){const result=response(context,request,researchResult);result.headers={...result.headers,"Cache-Control":"no-store"};return result;}
  const marketResult=await handleMarketRequest(runtime,owner,request,assertActive);if(marketResult!==undefined){const result=response(context,request,marketResult);result.headers={...result.headers,"Cache-Control":"no-store"};return result;}
  const buckets = await handleInvestmentBucketRequest(runtime.repository, owner, request, assertActive);
  if (buckets !== undefined) {
    const result = response(context, request, buckets);
    result.headers = { ...result.headers, "Cache-Control": "no-store" };
    return result;
  }
  const journalResult = await handleInvestmentJournalRequest(runtime.repository, owner, request, assertActive);
  if (journalResult !== undefined) {
    const result = response(context, request, journalResult);
    result.headers = { ...result.headers, "Cache-Control": "no-store" };
    return result;
  }
  const investmentResult=await handleInvestmentRequest(runtime.repository,owner,request,assertActive,runtime.investmentLedger);
  if(investmentResult!==undefined)return response(context,request,investmentResult);
  const knowledgeResult=await handleKnowledgeRequest(runtime.repository,owner,request,assertActive);
  if(knowledgeResult!==undefined)return response(context,request,knowledgeResult);
  const continuationResult=await handleContinuationRequest(runtime.repository,owner,request,assertActive,() => runtime.today.now());
  if(continuationResult!==undefined)return response(context,request,continuationResult);
  const agreementResult=await handleGoalAgreementRequest(runtime.repository,owner,request,assertActive,() => runtime.today.now());
  if(agreementResult!==undefined)return response(context,request,agreementResult);
  const nextWeekAdvice = await handleLightTickNextWeekAdvice(context, runtime, owner, request, assertActive);
  if (nextWeekAdvice) return nextWeekAdvice;
  const backup = await handleBackupRequest(runtime, owner, request, assertActive);
  if (backup !== undefined) {
    const result = response(context, request, backup);
    result.headers = { ...result.headers, "Cache-Control": "no-store" };
    return result;
  }
  const focus = await handleFocusRequest(runtime, owner, request, assertActive);
  if (focus) {
    const result = response(context, request, focus.data, focus.statusCode);
    result.headers = { ...result.headers, "Cache-Control": "no-store" };
    return result;
  }
  const manualResult=await handleManualRequest(runtime.repository,owner,request,assertActive);
  if(manualResult!==undefined)return response(context,request,manualResult);
  const taskSchema=request.headers["x-lighttick-task-schema"]??request.headers["X-LightTick-Task-Schema"];
  if(taskSchema!=="2"&&/^\/api\/v1\/lighttick\/(today|plans|tasks|sync)(\/|$)/.test(request.path)&&
    (await runtime.repository.listPlans(owner)).some(p=>["manual_native","local_adoption"].includes(p.source)))
    throw new ApplicationError(426,"CONTRACT_UPGRADE_REQUIRED","Update the client to read manual task dates and unknown effort.");
  const reschedule = await handleConfirmedPlanReschedule(context, runtime, owner, request, assertActive);
  if (reschedule) return reschedule;
  const recordResult = await handleRecordRequest(runtime.repository, owner, request, async current => {
    const membership=await context.database.findAppUser(current.appId,current.userId),user=await context.database.findUserById(current.userId);
    if(membership?.status!=="ACTIVE"||user?.status!=="ACTIVE")throw new ApplicationError(403,"AUTH_ACCESS_DENIED","Account access is unavailable.");
  });
  if (recordResult !== undefined) {
    const result = response(context, request, recordResult);
    if (request.method === "GET") result.headers = { ...result.headers, "Cache-Control": "no-store" };
    return result;
  }

  const searchResult = await handleSearchRequest(runtime.repository, owner, request);
  if (searchResult !== undefined) {
    const result = response(context, request, searchResult);
    result.headers = { ...result.headers, "Cache-Control": "no-store" };
    return result;
  }

  const rhythmResult = await handleRhythmRequest(runtime.repository, owner, request);
  if (rhythmResult !== undefined) return response(context, request, rhythmResult);

  const learningResult = await handleLearningContinuationRequest(runtime.repository, owner, request);
  if (learningResult !== undefined) return response(context, request, learningResult);

  const behaviorResult = await handleBehaviorRequest(runtime.repository, owner, request);
  if (behaviorResult !== undefined) return response(context, request, behaviorResult);

  const knowledgeGraphResult = await handleKnowledgeGraphRequest(runtime.repository, owner, request);
  if (knowledgeGraphResult !== undefined) return response(context, request, knowledgeGraphResult);

  const reflectionAssistResult = await handleReflectionAssistRequest(runtime.repository, owner, request, runtime.personalModelDispatcher);
  if (reflectionAssistResult !== undefined) return response(context, request, reflectionAssistResult);

  const workspaceResult = await handleGoalWorkspaceRequest(runtime.repository, owner, request);
  if (workspaceResult !== undefined) return response(context, request, workspaceResult);

  const evidenceResult = await handleAiEvidenceRequest(runtime.repository, owner, request);
  if (evidenceResult !== undefined) return response(context, request, evidenceResult);

  const studyNotesResult = await handleStudyNotesRequest(runtime, owner, request, assertActive);
  if (studyNotesResult !== undefined) return response(context, request, studyNotesResult);

  // 学习资料（study-materials）路由已下线：仓储缺少 listStudyLessons 等实现，
  // 且合同未声明。恢复前先补 Postgres/内存实现 + 合同，见
  // docs/04-planning/lighttick-branch-consolidation-2026-11-24.md。

  if (request.method === "GET" && request.path === `${PREFIX}account/session`) {
    await recordFact(runtime, request, auth.userId, "lighttick_session_recovered", `session:${auth.expiresAt}`, "account",
      { account_kind: guest ? "guest" : "registered", result: "active" });
    return response(context, request, { app_id: LIGHTTICK_APP_ID, account_kind: guest ? "guest" : "registered",
      user_id: auth.userId, membership_status: "ACTIVE", session_expires_at: auth.expiresAt,
      guest_expires_at: guest?.expiresAt });
  }

  if (request.method === "POST" && request.path === `${PREFIX}account/upgrade`) {
    if (!runtime.accountUpgrade)
      throw new ApplicationError(503, "LIGHTTICK_APP_DISABLED", "LightTick account upgrade is unavailable.");
    const body = bodyOf(request);
    const operationId = idempotencyKeyOf(request);
    const upgraded = await runtime.accountUpgrade.upgrade({ operationId,
      guestUserId: stringOf(body.guest_user_id, "guest_user_id"), targetUserId: auth.userId,
      guestUpgradeToken: stringOf(body.guest_upgrade_token, "guest_upgrade_token"),
      deviceId: stringOf(body.device_id, "device_id"), requestId: request.requestId });
    const targetOwner: LightTickOwner = { appId: LIGHTTICK_APP_ID, userId: upgraded.targetUserId };
    await recordFact(runtime, request, upgraded.targetUserId, "lighttick_account_upgraded", operationId, "account",
      { operation_id: operationId, account_kind: "registered", result: upgraded.idempotencyReplayed ? "replayed" : "upgraded" });
    return response(context, request, { account_kind: "registered", user_id: upgraded.targetUserId,
      previous_guest_user_id: upgraded.guestUserId, guest_session_revoked: true,
      idempotency_replayed: upgraded.idempotencyReplayed,
      sync_cursor: runtime.sync.cursorForSequence(targetOwner, upgraded.lastSequence),
      transferred_resource_counts: upgraded.transferredResourceCounts });
  }

  if (request.method === "POST" && request.path === `${PREFIX}account/reauthentication`) {
    const currentPassword = stringOf(bodyOf(request).current_password, "current_password");
    if (currentPassword.length < 8 || currentPassword.length > 64)
      throw new ApplicationError(400, "REQ_FIELD_INVALID", "current_password is invalid.");
    const proof = await context.authService.issueReauthenticationProof(LIGHTTICK_APP_ID, auth.userId, currentPassword);
    return response(context, request, { reauthentication_token: proof.token, expires_at: proof.expiresAt });
  }

  if (request.method === "DELETE" && request.path === `${PREFIX}me/account`) {
    const body = bodyOf(request); const confirmation = stringOf(body.confirmation, "confirmation");
    if (confirmation !== "DELETE")
      throw new ApplicationError(400, "AUTH_ACCOUNT_DELETE_CONFIRMATION_INVALID", "Type DELETE to confirm account deletion.");
    await context.authService.consumeReauthenticationProof(LIGHTTICK_APP_ID, auth.userId,
      stringOf(body.reauthentication_token, "reauthentication_token"));
    const result = await context.authService.deleteCurrentAppAccount({ appId: LIGHTTICK_APP_ID, userId: auth.userId, confirmation });
    return context.ok({ app_id: LIGHTTICK_APP_ID, membership_status: "DELETED", sessions_revoked: true,
      product_data_deleted: result.deleted, platform_account_retained: true, other_memberships_retained: true },
      request.requestId as string, { "Set-Cookie": context.authService.buildClearRefreshCookie() });
  }

  const profileResult = await handleProfileOnboardingRequest(context, runtime, auth.userId, owner, request, assertActive,
    (kind, sceneName, resourceId, input) => createRun(runtime, owner, kind, sceneName, resourceId, input));
  if (profileResult) return profileResult;

  const planningCalendar = await handlePlanningCalendarRequest(context, runtime, owner, request, assertActive);
  if (planningCalendar) return planningCalendar;

  const taskPrerequisite = await handleTaskPrerequisiteRequest(context, runtime, owner, request, assertActive);
  if (taskPrerequisite) return taskPrerequisite;

  // Billing routes (read-only)
  if (request.path.startsWith(`${PREFIX}billing/`)) {
    return await handleBillingRequest(context, runtime, owner, request);
  }

  if (request.path === `${PREFIX}goals` && request.method === "GET") {
    const page = await runtime.goals.listPage(owner, request.query ?? {});
    return response(context, request, { items: page.goals.map(goalData), next_cursor: page.next_cursor });
  }
  if (request.path === `${PREFIX}goals` && request.method === "POST") {
    const body = bodyOf(request);
    const data = await idempotent(runtime, owner, request, "goal", "new", "create", async () => goalData(await runtime.goals.create(owner, {
      title: stringOf(body.title, "title"), description: body.description as string | undefined,
      targetDate: body.target_date as string | undefined, constraints: body.constraints as Json ?? {},
      reviewCadence: reviewCadenceOf(body.review_cadence) })));
    return response(context, request, data, 201);
  }
  const goalMatch = request.path.match(/^\/api\/v1\/lighttick\/goals\/([^/]+)$/);
  if (goalMatch && request.method === "GET") return response(context, request, goalData(await runtime.goals.get(owner, goalMatch[1]!)));
  if (goalMatch && request.method === "PATCH") {
    const body = bodyOf(request); const data = await idempotent(runtime, owner, request, "goal", goalMatch[1]!, "update", async () =>
      goalData(await runtime.goals.update(owner, goalMatch[1]!, numberOf(body.base_version, "base_version"), {
        title: body.title as string | undefined, description: body.description as string | undefined,
        targetDate: body.target_date as string | undefined, constraints: body.constraints as Json | undefined,
        reviewCadence: reviewCadenceOf(body.review_cadence) })));
    return response(context, request, data);
  }
  const lifecycleMatch = request.path.match(/^\/api\/v1\/lighttick\/goals\/([^/]+)\/lifecycle$/);
  if (lifecycleMatch && request.method === "POST") {
    const body = bodyOf(request); const operationId = idempotencyKeyOf(request);
    const action = stringOf(body.action, "action") as "pause" | "resume" | "complete" | "archive";
    if (!["pause", "resume", "complete", "archive"].includes(action)) throw new ApplicationError(400, "REQ_FIELD_INVALID", "action is invalid.");
    const data = await idempotent(runtime, owner, request, "goal", lifecycleMatch[1]!, action, async () =>
      goalData(await runtime.goals.transition(owner, lifecycleMatch[1]!, numberOf(body.base_version, "base_version"), action, {
        reason: body.reason as string | undefined, expectedResumeAt: body.expected_resume_at as string | undefined,
        keepLightTasks: body.keep_light_tasks as boolean | undefined, notificationPolicy: body.notification_policy as any,
        resumeMode: body.resume_mode as any })));
    if (action === "pause" || action === "resume") await recordFact(runtime, request, auth.userId,
      action === "pause" ? "lighttick_goal_paused" : "lighttick_goal_resumed", operationId, "journey",
      { operation_id: operationId, goal_id: lifecycleMatch[1], mode: body.resume_mode, status: (data as any).status });
    if (action === "resume" && body.resume_mode === "recovery") await recordFact(runtime, request, auth.userId,
      "lighttick_recovery_started", operationId, "journey", { operation_id: operationId, goal_id: lifecycleMatch[1], mode: "recovery" });
    return response(context, request, data);
  }
  if (request.path === `${PREFIX}plan-runs` && request.method === "POST") {
    const body = bodyOf(request); const granularity = stringOf(body.granularity, "granularity");
    if (!["month", "week", "day"].includes(granularity))
      throw new ApplicationError(400, "REQ_FIELD_INVALID", "granularity is invalid.");
    const planScene = `${granularity}_plan` as "month_plan" | "week_plan" | "day_plan";
    const data = await idempotent(runtime, owner, request, "plan", String(body.goal_id), "generate", async () => {
      await runtime.goals.get(owner, stringOf(body.goal_id, "goal_id"));
      return runData(await createRun(runtime, owner, "plan", planScene, String(body.goal_id), body));
    });
    await runtime.jobs?.enqueueAiRun(owner, (data as any).id, planScene); return response(context, request, data, 202);
  }
  if (request.method === "GET") {
    const executionRead = await handlePlanningExecutionReadRequest(context, runtime, owner, request);
    if (executionRead) return executionRead;
  }
  const confirmMatch = request.path.match(/^\/api\/v1\/lighttick\/plans\/([^/]+)\/confirm$/);
  if (confirmMatch && request.method === "POST") {
    const body = bodyOf(request); const operationId = idempotencyKeyOf(request);
    const data = await idempotent(runtime, owner, request, "plan", confirmMatch[1]!, "confirm", async () => {
      const saved = await runtime.plans.confirm(owner, confirmMatch[1]!, numberOf(body.base_version, "base_version"));
      return planData(saved.plan, saved.tasks);
    });
    await recordFact(runtime, request, auth.userId, "lighttick_plan_confirmed", operationId, "journey",
      { operation_id: operationId, plan_id: confirmMatch[1], status: (data as any).status });
    return response(context, request, data);
  }
  const progressMatch = request.path.match(/^\/api\/v1\/lighttick\/tasks\/([^/]+)\/progress$/);
  if (progressMatch && request.method === "POST") {
    const body = bodyOf(request);
    const baseVersion = numberOf(body.base_version, "base_version");
    const command = taskProgressCommandOf(body);
    const data = await idempotent(runtime, owner, request, "task", progressMatch[1]!, "progress", async () => {
      const { task, remainingTask } = await runtime.tasks.progress(owner, progressMatch[1]!, baseVersion, command);
      return { task: taskData(task, await runtime.repository.listTaskSteps(owner, task.id)),
        ...(remainingTask ? { remaining_task: taskData(remainingTask) } : {}) };
    });
    return response(context, request, data);
  }
  const taskMatch = request.path.match(/^\/api\/v1\/lighttick\/tasks\/([^/]+)\/(start|complete|undo-complete|skip|defer|cancel|reschedule)$/);
  if (taskMatch && request.method === "POST") {
    const body = bodyOf(request); const operationId = idempotencyKeyOf(request); const action = taskMatch[2]!; const command: any = action === "complete"
      ? { action, actualMinutes: body.actual_duration_minutes, actualMinutesIncremental: body.actual_duration_incremental === true,
        difficulty: body.difficulty, notes: body.note, durationSource: body.duration_source,
          ...(body.learning_completion ? { learningCompletion: { contentVersion: (body.learning_completion as any).content_version,
            baseRevision: (body.learning_completion as any).base_revision } } : {}) }
      : action === "skip" ? { action, reason: body.reason_code === "no_longer_relevant" ? "not_relevant" : body.reason_code, notes: body.reason_note }
      : action === "reschedule" ? { action, date: stringOf(body.target_date, "target_date") }
      : action === "defer" ? { action, scheduledFor: `${stringOf(body.target_date, "target_date")}T12:00:00.000Z`, notes: body.reason_note }
      : action === "cancel" ? { action, notes: body.note }
      : { action };
    if (action === "undo-complete" && Object.keys(body).some(key => key !== "base_version"))
      throw new ApplicationError(400, "REQ_FIELD_INVALID", "Use the completed task version for undo.");
    if (action === "complete" && body.actual_duration_incremental !== undefined && typeof body.actual_duration_incremental !== "boolean")
      throw new ApplicationError(400, "REQ_FIELD_INVALID", "actual_duration_incremental is invalid.");
    if (action === "complete" && body.duration_source !== undefined && !["timer", "manual", "estimate"].includes(body.duration_source))
      throw new ApplicationError(400, "REQ_FIELD_INVALID", "duration_source is invalid.");
    const data = await idempotent(runtime, owner, request, "task", taskMatch[1]!, action, async () => {
      const task = await runtime.tasks.command(owner, taskMatch[1]!, numberOf(body.base_version, "base_version"), command);
      const rendered = taskData(task, await runtime.repository.listTaskSteps(owner, task.id));
      if (action === "complete") {
        if (body.actual_duration_minutes !== undefined && task.actualMinutes !== undefined) {
          const feedback = await runtime.feedback.singleCompletionFeedback(owner, task, task.actualMinutes);
          rendered.feedback = { rule_id: feedback.ruleId, kind: feedback.kind, message: feedback.message,
            evidence_count: feedback.evidenceCount, data_range: feedback.dataRange, confident: false };
        }
      }
      const expiresAt = action === "complete" ? await runtime.tasks.completionUndoExpiry(owner, task) : undefined;
      return { ...rendered, ...(expiresAt ? { completion_undo_expires_at: expiresAt } : {}) };
    });
    const event = ({ start: "lighttick_task_started", complete: "lighttick_task_completed", skip: "lighttick_task_skipped",
      defer: "lighttick_task_deferred" } as const)[action as "start" | "complete" | "skip" | "defer"];
    if (event) await recordFact(runtime, request, auth.userId, event, operationId, "today", { operation_id: operationId,
      task_id: taskMatch[1], variant: (data as any).selected_variant, actual_minutes: body.actual_duration_minutes,
      reason_code: body.reason_code, result: "accepted" });
    return response(context, request, data);
  }
  const variantMatch = request.path.match(/^\/api\/v1\/lighttick\/tasks\/([^/]+)\/variant$/);
  if (variantMatch && request.method === "POST") {
    const body = bodyOf(request); const data = await idempotent(runtime, owner, request, "task", variantMatch[1]!, "variant", async () => {
      const task = await runtime.tasks.switchVariant(owner, variantMatch[1]!, numberOf(body.base_version, "base_version"), body.variant as any);
      return taskData(task, await runtime.repository.listTaskSteps(owner, task.id));
    });
    return response(context, request, data);
  }
  const stepMatch = request.path.match(/^\/api\/v1\/lighttick\/tasks\/([^/]+)\/steps\/([^/]+)$/);
  if (stepMatch && request.method === "POST") {
    const body = bodyOf(request);
    if (typeof body.completed !== "boolean") throw new ApplicationError(400, "REQ_FIELD_INVALID", "completed is invalid.");
    const data = await idempotent(runtime, owner, request, "task", stepMatch[1]!, "step", async () => {
      const result = await runtime.tasks.setStepCompletion(owner, stepMatch[1]!, stepMatch[2]!,
        numberOf(body.base_version, "base_version"), body.completed);
      return taskData(result.task, result.steps);
    });
    return response(context, request, data);
  }

  const reflectionResult = await handleReflectionRequest(runtime.repository, owner, request, assertActive);
  if (reflectionResult) return response(context, request, reflectionResult);

  if (request.path === `${PREFIX}review-runs` && request.method === "POST") {
    const body = bodyOf(request); const period = stringOf(body.period, "period");
    if (!["daily", "weekly", "monthly"].includes(period))
      throw new ApplicationError(400, "REQ_FIELD_INVALID", "period is invalid.");
    const reviewScene = period === "daily" ? "daily_review" : period === "monthly" ? "monthly_review" : "weekly_review";
    const data = await idempotent(runtime, owner, request, "review", String(body.goal_id), "generate", async () => {
      const review = await runtime.reviews.create(owner, stringOf(body.goal_id, "goal_id"), period === "daily" ? "day" : period === "monthly" ? "month" : "week",
        stringOf(body.period_start, "period_start"), stringOf(body.period_end, "period_end"),
        { planId: body.plan_id === undefined ? undefined : stringOf(body.plan_id, "plan_id"), fresh: true, notes: { mood: body.mood, next_action: body.next_action, self_reflection: body.self_reflection } });
      const run = await createRun(runtime, owner, "review", reviewScene, review.id, { ...body, review_id: review.id });
      return runData(run);
    });
    await runtime.jobs?.enqueueReview(owner, (data as any).id, reviewScene);
    return response(context, request, data, 202);
  }
  if (request.path === `${PREFIX}coach-runs` && request.method === "POST") {
    const body = bodyOf(request); const scene = stringOf(body.scene, "scene");
    if (scene === "chat") return undefined;
    if (!["task_breakdown", "plan_explanation", "recovery", "review_explanation"].includes(scene))
      throw new ApplicationError(400, "REQ_FIELD_INVALID", "Coach scene is invalid.");
    const goalId = stringOf(body.goal_id, "goal_id"); await runtime.goals.get(owner, goalId);
    if (body.plan_id && !await runtime.repository.getPlan(owner, String(body.plan_id)))
      throw new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "Plan was not found.");
    if (body.review_id && !(await runtime.repository.listReviews(owner)).some(item => item.id === body.review_id))
      throw new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "Review was not found.");
    const data = await idempotent(runtime, owner, request, "coach_reply", goalId, scene, async () =>
      runData(await createRun(runtime, owner, "coach_reply", "coach_reply", undefined,
        { goal_id: goalId, plan_id: body.plan_id, review_id: body.review_id, task_id: body.task_id, coach_scene: scene })));
    await runtime.jobs?.enqueueAiRun(owner, (data as any).id, "coach_reply"); return response(context, request, data, 202);
  }
  if (request.path === `${PREFIX}reviews` && request.method === "GET")
    return response(context, request, { items: (await runtime.repository.listReviews(owner)).sort((a,b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).map(reviewData), next_cursor: null });
  const reviewMatch = request.path.match(/^\/api\/v1\/lighttick\/reviews\/([^/]+)$/);
  if (reviewMatch && request.method === "GET") {
    const review = (await runtime.repository.listReviews(owner)).find(item => item.id === reviewMatch[1]);
    if (!review) throw new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "Review was not found.");
    await recordFact(runtime, request, auth.userId, "lighttick_review_viewed", `review:${review.id}:v${review.version}`, "review",
      { review_id: review.id, goal_id: review.goalId, period: review.period, status: review.status });
    return response(context, request, reviewData(review));
  }
  if (request.path === `${PREFIX}change-proposal-runs` && request.method === "POST") {
    const body = bodyOf(request); const data = await idempotent(runtime, owner, request, "change_proposal", String(body.plan_id), "generate", async () => {
      const plan = await runtime.repository.getPlan(owner, stringOf(body.plan_id, "plan_id"));
      if (!plan) throw new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "Plan was not found.");
      if (plan.version !== numberOf(body.base_version, "base_version")) throw new ApplicationError(409, "LIGHTTICK_VERSION_CONFLICT", "Plan version is stale.");
      if (body.goal_id && body.goal_id !== plan.goalId) throw new ApplicationError(422, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "Plan belongs to another goal.");
      if (body.review_id) {
        const review = (await runtime.repository.listReviews(owner)).find(item => item.id === body.review_id);
        if (!review) throw new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "Review was not found.");
        if (review.goalId !== plan.goalId) throw new ApplicationError(422, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "Review belongs to another goal.");
      }
      return runData(await createRun(runtime, owner, "change_proposal", "change_proposal", plan.id, { ...body, goal_id: plan.goalId }));
    }); await runtime.jobs?.enqueueAiRun(owner, (data as any).id, "change_proposal"); return response(context, request, data, 202);
  }
  if (request.path === `${PREFIX}change-proposals` && request.method === "GET") {
    const planId = request.query?.plan_id?.trim() || undefined;
    const proposals = await runtime.repository.listProposals(owner, planId);
    const items = await Promise.all(proposals.map(async proposal =>
      proposalData(proposal, await runtime.proposals.undoAvailability(owner, proposal))));
    return response(context, request, { items, next_cursor: null });
  }
  const proposalMatch = request.path.match(/^\/api\/v1\/lighttick\/change-proposals\/([^/]+)$/);
  if (proposalMatch && request.method === "GET") {
    const proposal = await runtime.repository.getProposal(owner, proposalMatch[1]!);
    if (!proposal) throw new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "Change proposal was not found.");
    return response(context, request, proposalData(proposal, await runtime.proposals.undoAvailability(owner, proposal)));
  }
  const proposalUndo = request.path.match(/^\/api\/v1\/lighttick\/change-proposals\/([^/]+)\/undo$/);
  if (proposalUndo && request.method === "POST") {
    const body = bodyOf(request); const operationId = idempotencyKeyOf(request);
    const data = await idempotent(runtime, owner, request, "change_proposal", proposalUndo[1]!, "undo", async () => {
      // 两套撤销实现合并后统一返回 { proposal, tasks }；工时回滚无任务列表，回空数组。
      const { proposal } = await runtime.proposals.undo(owner, proposalUndo[1]!, numberOf(body.base_version, "base_version"));
      return proposalData(proposal, await runtime.proposals.undoAvailability(owner, proposal));
    });
    await recordFact(runtime, request, auth.userId, "lighttick_proposal_undo", operationId, "coach",
      { operation_id: operationId, proposal_id: proposalUndo[1], status: (data as any).status });
    return response(context, request, data);
  }
  const decisionMatch = request.path.match(/^\/api\/v1\/lighttick\/change-proposals\/([^/]+)\/(accept|reject)$/);
  if (decisionMatch && request.method === "POST") {
    const body = bodyOf(request); const operationId = idempotencyKeyOf(request); const action = decisionMatch[2]!;
    const data = await idempotent(runtime, owner, request, "change_proposal", decisionMatch[1]!, action, async () => {
      const version = numberOf(body.base_version, "base_version");
      if (action === "reject") return proposalData(await runtime.proposals.reject(owner, decisionMatch[1]!, version));
      const { proposal } = await runtime.proposals.accept(owner, decisionMatch[1]!, version, {
        acceptedDiffIndices: body.accepted_diff_indices as number[] | undefined,
        editedDiffs: body.edited_diff as unknown[] | undefined,
      });
      return proposalData(proposal, await runtime.proposals.undoAvailability(owner, proposal));
    });
    await recordFact(runtime, request, auth.userId,
      action === "accept" ? "lighttick_proposal_accepted" : "lighttick_proposal_rejected", operationId, "coach",
      { operation_id: operationId, proposal_id: decisionMatch[1], status: (data as any).status });
    return response(context, request, data);
  }
  const explainMatch = request.path.match(/^\/api\/v1\/lighttick\/change-proposals\/([^/]+)\/explain$/);
  if (explainMatch && request.method === "POST") {
    const proposal = await runtime.repository.getProposal(owner, explainMatch[1]!);
    if (!proposal) throw new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "Change proposal was not found.");
    const body = bodyOf(request);
    if (numberOf(body.base_version, "base_version") !== proposal.version)
      throw new ApplicationError(409, "LIGHTTICK_VERSION_CONFLICT", "Proposal version is stale.");
    const data = await idempotent(runtime, owner, request, "change_proposal", proposal.id, "explain", async () => ({
      proposal_id: proposal.id, conclusion: `建议基于“${proposal.reason}”调整当前计划。`,
      evidence: Object.entries(proposal.impact).map(([key, value]) => ({ key, value })),
      changes: proposal.diff, plan_version: proposal.basePlanVersion,
    }));
    return response(context, request, data);
  }
  if (request.path === `${PREFIX}sync/push` && request.method === "POST") {
    const operations = bodyOf(request).operations as any[]; const data = await runtime.sync.push(owner, operations);
    for (const result of data.results as any[]) {
      const operation = operations.find(item => item.operation_id === result.operation_id);
      if (result.status === "conflict") await recordFact(runtime, request, auth.userId, "lighttick_sync_conflict",
        String(result.operation_id), "sync", { operation_id: result.operation_id, resource_id: result.entity_id,
          conflict_code: result.error_code, result: "conflict" });
      if (operation && (result.status === "accepted" || result.status === "duplicate")) {
        const event = ({ start: "lighttick_task_started", complete: "lighttick_task_completed", skip: "lighttick_task_skipped",
          defer: "lighttick_task_deferred" } as const)[operation.action as "start" | "complete" | "skip" | "defer"];
        if (event) await recordFact(runtime, request, auth.userId, event, String(result.operation_id), "sync",
          { operation_id: result.operation_id, task_id: result.entity_id, source: "sync", result: result.status,
            variant: operation.payload?.selected_variant, actual_minutes: operation.payload?.actual_duration_minutes,
            reason_code: operation.payload?.reason_code });
      }
    }
    return response(context, request, data);
  }
  if (request.path === `${PREFIX}sync/pull` && request.method === "GET") {
    const limit = request.query?.limit === undefined ? 100 : Number(request.query.limit);
    return response(context, request, await runtime.sync.pull(owner, request.query?.cursor, limit));
  }
  if (request.path === `${PREFIX}devices` && request.method === "POST") {
    const body = bodyOf(request); const data = await idempotent(runtime, owner, request, "device", String(body.device_id), "register", async () => {
      const timezone = stringOf(body.timezone, "timezone"); assertIanaTimezone(timezone); const now = new Date().toISOString();
      const platform = stringOf(body.platform, "platform"); const pushProvider = stringOf(body.push_provider, "push_provider");
      const pushToken = stringOf(body.push_token, "push_token");
      if (![["ios", "apns"], ["android", "fcm"]].some(([candidatePlatform, candidateProvider]) =>
        platform === candidatePlatform && pushProvider === candidateProvider) || pushToken.length < 16 || pushToken.length > 4096)
        throw new ApplicationError(400, "REQ_FIELD_INVALID", "Device platform, provider, or push token is invalid.");
      const device = await runtime.repository.upsertDevice({ ...owner, id: stringOf(body.device_id, "device_id"),
        platform: platform as any, pushProvider: pushProvider as any, pushToken, timezone, locale: stringOf(body.locale, "locale"),
        appVersion: stringOf(body.app_version, "app_version"), notificationsEnabled: body.notifications_enabled !== false,
        active: true, createdAt: now, updatedAt: now });
      return { id: device.id, platform: device.platform, push_provider: device.pushProvider, timezone: device.timezone,
        locale: device.locale, app_version: device.appVersion, active: device.active, created_at: device.createdAt, updated_at: device.updatedAt };
    }); return response(context, request, data);
  }
  const deviceMatch = request.path.match(/^\/api\/v1\/lighttick\/devices\/([^/]+)$/);
  if (deviceMatch && request.method === "DELETE") {
    const removed = await runtime.repository.deleteDevice(owner, deviceMatch[1]!, new Date().toISOString());
    if (!removed) throw new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "Device was not found.");
    return response(context, request, { id: deviceMatch[1], active: false });
  }
  return undefined;
}
