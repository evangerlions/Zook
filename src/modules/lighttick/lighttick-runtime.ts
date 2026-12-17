import { FocusService } from "./focus/focus.service.ts";
import type { LearningContinuationService } from "./learning/learning-continuation.service.ts";
import type { PlanningRoutineRunner } from "./planning/planning-routine-runner.ts";
import { LightTickScopePolicy } from "./lighttick-runtime-scope.ts";
import {NativeLearningService} from "./learning/native-learning.service.ts";
import {LearningActionProjection} from "./learning/learning-action-projection.ts";
import {LearningRouteProjection} from "./learning/learning-route-projection.ts";
import type {LearningWorkService} from "./learning/learning-work.service.ts";
import {RecordTransferService} from './records/record-transfer.service.ts';
import {ActionService} from './actions/action.service.ts';
import {ActionLinkService} from './actions/action-link.service.ts';
import type { LightTickRepository } from "./lighttick.repository.ts";
import { LightTickGoalService } from "./lighttick-goal.service.ts";
import { LightTickPlanService } from "./lighttick-plan.service.ts";
import { LightTickProfileService } from "./lighttick-profile.service.ts";
import { LightTickProposalService } from "./lighttick-proposal.service.ts";
import { LightTickReviewService } from "./lighttick-review.service.ts";
import { LightTickTaskService } from "./lighttick-task.service.ts";
import { LightTickTodayService } from "./lighttick-today.service.ts";
import { LightTickSyncService } from "./lighttick-sync.service.ts";
import { LightTickProgressiveService } from "./lighttick-progressive.service.ts";
import { LightTickFeedbackService, profileTimezoneResolver } from "./lighttick-feedback.service.ts";
import { LightTickDnaService } from "./lighttick-dna.service.ts";
import { LightTickDeepReviewService } from "./lighttick-deep-review.service.ts";
import { LightTickRhythmSuggestionService } from "./lighttick-rhythm.service.ts";
import type { LightTickJobService, LightTickWorker } from "./lighttick-worker.ts";
import type { LightTickNotificationService } from "./lighttick-notifications.ts";
import type { LightTickGuestIdentityService } from "./lighttick-guest-identity.service.ts";
import type { LightTickAccountUpgradeService } from "./lighttick-account-upgrade.service.ts";
import type { LightTickAnalyticsService } from "./lighttick-analytics.ts";

export interface LightTickRuntime {
  scopePolicy: LightTickScopePolicy;
  resolveAiScene?: import("./personal-model/local-generation-rules.ts").ResolveLocalScene;
  householdFinanceReview?: (owner: LightTickOwner, kind: "goal" | "report" | "investment", codes: string[]) => Promise<string[]>;
 portfolio?:import("./investments/portfolio/portfolio.service.ts").PortfolioService;
 strategies?:import("./investments/strategies/strategy.service.ts").StrategyService;
 observations?:import("./investments/observations/observation.work-service.ts").ObservationWorkService;
 screening?:import("./investments/screening/screen.service.ts").ScreeningService;
 researchAI?:import("./investments/research-ai/research-ai.service.ts").ResearchAIService;
 readingDiscovery?:import("./reading/reading-discovery.service.ts").ReadingDiscoveryService;
 readingTranslation?:import("./reading/reading-translation.service.ts").ReadingTranslationService;
  managedContentArchive?: import("./github/managed-content-archive.ts").ManagedContentArchive;
  managedRepository?: import("./github/managed-repository-settings.ts").ManagedRepositorySettings;
 github?:import("./github/github.service.ts").GitHubService;
 personalModel?:import("./personal-model/personal-model.service.ts").PersonalModelService;
 personalModelDispatcher?:import("./personal-model/personal-model.dispatcher.ts").PersonalModelDispatcher;
 marketWork?:import("./investments/market/market-work.service.ts").MarketWorkService;
 marketPolicy?:import("./investments/market/market-policy.service.ts").MarketPolicyService;
  investmentLedger?:import("./investments/ledger.service.ts").InvestmentLedgerService;
  learningWork?:LearningWorkService;
  learningContinuation?: LearningContinuationService;
  planningRoutines?: PlanningRoutineRunner;
  nativeLearning:NativeLearningService;
  recordHandoffEnabled:boolean;
  recordTransfers:RecordTransferService;
  actionsEnabled:boolean;
  actions:ActionService;
  actionLinks:ActionLinkService;
  planningEnabled: boolean;
  repository: LightTickRepository;
  profile: LightTickProfileService;
  goals: LightTickGoalService;
  plans: LightTickPlanService;
  tasks: LightTickTaskService;
  focus: FocusService;
  backups?: import("./backup/account-backup.service.ts").AccountBackupService;
  readingWork?: import("./independent-reading/reading-work.service.ts").ReadingWorkService;
  today: LightTickTodayService;
  reviews: LightTickReviewService;
  proposals: LightTickProposalService;
  sync: LightTickSyncService;
  progressive: LightTickProgressiveService;
  feedback: LightTickFeedbackService;
  dna: LightTickDnaService;
  deepReview: LightTickDeepReviewService;
  rhythm: LightTickRhythmSuggestionService;
  jobs?: LightTickJobService;
  worker?: LightTickWorker;
  notifications?: LightTickNotificationService;
  guestIdentity?: LightTickGuestIdentityService;
  accountUpgrade?: LightTickAccountUpgradeService;
  analytics?: LightTickAnalyticsService;
}

export function createLightTickRuntime(repository: LightTickRepository): LightTickRuntime {
  const actions=new ActionService(repository,()=>new Date(),undefined,process.env.LIGHTTICK_ACTIONS_V2_ENABLED==='1',()=>runtime.scopePolicy.assertFull());
  const tasks = new LightTickTaskService(repository);
  const runtime: LightTickRuntime = {
    scopePolicy: new LightTickScopePolicy(),
    nativeLearning:new NativeLearningService(repository,process.env.LIGHTTICK_NATIVE_LEARNING_ENABLED==='1'),
    recordHandoffEnabled:process.env.LIGHTTICK_RECORD_HANDOFF_ENABLED==='1',
    recordTransfers:new RecordTransferService(repository,{sourceInstance:process.env.GROW_RECORDS_SOURCE_ID??'',secret:process.env.GROW_RECORDS_BRIDGE_SECRET??''}),
    actionsEnabled:process.env.LIGHTTICK_ACTIONS_ENABLED==='1',
    actions,
    actionLinks:new ActionLinkService(actions,process.env.GROW_ACTION_BRIDGE_SECRET??''),
    planningEnabled: process.env.LIGHTTICK_CONVERSATIONAL_PLANNING_ENABLED === "1",
    repository,
    profile: new LightTickProfileService(repository),
    goals: new LightTickGoalService(repository),
    plans: new LightTickPlanService(repository),
    tasks,
    focus: new FocusService(repository),
    today: new LightTickTodayService(repository),
    reviews: new LightTickReviewService(repository),
    proposals: new LightTickProposalService(repository),
    sync: new LightTickSyncService(repository, tasks),
    progressive: new LightTickProgressiveService(repository, tasks, () => runtime.today.now()),
    feedback: new LightTickFeedbackService(repository, profileTimezoneResolver(repository)),
    dna: new LightTickDnaService(repository),
    deepReview: new LightTickDeepReviewService(repository),
    rhythm: new LightTickRhythmSuggestionService(repository),
  };
  if (runtime.actionsEnabled) {
    const projection = new LearningActionProjection(actions, repository.learningRoutes);
    runtime.nativeLearning.completionSink = (owner, lessonId, contentVersion) =>
      projection.onLessonCompleted(owner, lessonId, contentVersion);
    const routeProjection = new LearningRouteProjection(actions, repository.learningRoutes);
    runtime.nativeLearning.routePublishedSink = (owner, routeId, version) =>
      routeProjection.onRoutePublished(owner, routeId, version);
  }
  // M8 combined completion: the task service marks the referenced lesson learned via
  // the authoritative private-learning command inside the same owner transaction.
  tasks.completeLesson = (owner, lessonId, contentVersion, baseRevision, key, taskId) =>
    runtime.nativeLearning.privateCommand(owner, lessonId,
      { content_version: contentVersion, base_revision: baseRevision, action: "complete" }, key, undefined, false, taskId);
  tasks.canUndoLessonCompletion = async (owner, lessonId, version) =>
    !(await runtime.nativeLearning.privateState(owner, lessonId, version)).completed &&
    await runtime.nativeLearning.mayUndoLessonCompletion(owner, lessonId, version);
  tasks.undoLessonCompletion = (owner, taskId, lesson) =>
    runtime.nativeLearning.undoPairedCompletion(owner, taskId, lesson);
  return runtime;
}
