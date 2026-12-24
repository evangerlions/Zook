import type { LearningContinuationRepository } from "./learning/learning-continuation.types.ts";
import type { NativeLearningRepository } from "./learning/native-learning.types.ts";
import type { LearningRouteRepository } from "./learning/learning-route.types.ts";
import type { LocalAdoptionRepository } from './manual/local-adoption.types.ts';
import type { RecordTransferRepository } from "./records/record-transfer.types.ts";
import type { LightTickRecord, LightTickRecordRow, RecordQuery } from "./lighttick-record.service.ts";
import type { ActionRepository } from './actions/action.types.ts';
import type { LightTickReflectionRow } from "./lighttick-reflection.service.ts";
import type {
  LightTickReadingArticleRow, LightTickReadingDailyRow, LightTickReadingFeedbackRow,
  LightTickReadingGuideRow, LightTickReadingStateRow,
} from "./reading/reading.types.ts";
import type { PlanningSession, PlanningSessionSummary } from "./planning/planning.types.ts";
import type { PlanningAvailabilityStore } from "./planning/planning-availability-store.ts";
import type { StageOutcomeEvidenceStore } from "./planning/stage-outcome-evidence-store.ts";
import type { PlannedRestStore } from "./planning/planned-rest-store.ts";
import type {
  LightTickAiRunRow, LightTickChangeProposalRow, LightTickChangeRow, LightTickChatMessageRow, LightTickDnaInsightRow,
  LightTickDeviceRow, LightTickExecutionEventRow, LightTickGoalContextRow, LightTickGoalRow, LightTickGuestIdentityRow,
  LightTickAccountUpgradeCommand, LightTickAccountUpgradeResult, LightTickInsightAuditRow,
  LightTickOperationRow, LightTickOwner, LightTickPlanRow, LightTickProfileRow,
  LightTickReviewRow, LightTickTaskRow, LightTickTaskStepRow, LightTickWeeklyPlanningBudget,
} from "./lighttick.types.ts";

export type LightTickGoalCursor = { createdAt: string; id: string };

export interface LightTickAtomicWrite {
  event: LightTickExecutionEventRow;
  additionalEvents?: LightTickExecutionEventRow[];
  change: Omit<LightTickChangeRow, "sequence">;
}

/** Product-owned persistence boundary; Common database services stay behavior-free. */
export interface LightTickRepository extends NativeLearningRepository, ActionRepository, RecordTransferRepository, LocalAdoptionRepository {
  readonly readingErasure: import("./independent-reading/reading-erasure.types.ts").ReadingErasureRepository;
  readonly readingBackups:import("./independent-reading/reading-backup.types.ts").ReadingBackupRepository;
  readonly readingWork: import("./independent-reading/reading-work.types.ts").ReadingWorkRepository;
  readonly independentReading: import("./independent-reading/reading.types.ts").ReadingRepository;
  readonly backups?: import("./backup/backup.types.ts").BackupStore;
  readonly focus: import("./focus/focus.types.ts").FocusRepository;
  readonly localGenerations: import("./personal-model/local-generation.types.ts").LocalGenerationRepository;
  getUserSubscription?(owner: LightTickOwner): Promise<import("./learning/native-learning.types.ts").UserSubscription | undefined>;
  getStorageUsage?(owner: LightTickOwner): Promise<import("./learning/native-learning.types.ts").StorageUsage>;
  readonly researchAI: import("./investments/research-ai/research-ai.types.ts").ResearchAIRepository;
  readonly householdFinance: import("./household-finance/household-finance.types.ts").HouseholdFinanceStore;
  readonly formRecords: import("./form-records/form-records.types.ts").FormRecordsRepository;
  readonly managedArchives: import("./github/managed-content-archive.ts").ManagedArchiveStore;
  readonly github: import("./github/github.types.ts").GitHubRepository;
  readonly personalModels: import("./personal-model/personal-model.types.ts").PersonalModelRepository;
  readonly investments: import("./investments/investment.types.ts").InvestmentRepository;
  readonly knowledge: import("./knowledge/knowledge.types.ts").KnowledgeRepository;
  readonly learningRoutes: LearningRouteRepository;
  readonly learningContinuations: LearningContinuationRepository;
  readonly cases?: import("./cases/case-catalog.types.ts").CaseCatalogStore;
  lockRecordOwner(owner: LightTickOwner): Promise<void>;
  getRecord(owner: LightTickOwner, id: string): Promise<LightTickRecordRow | undefined>;
  listRecords(owner: LightTickOwner, query?: RecordQuery): Promise<LightTickRecordRow[]>;
  recordVersions(owner: LightTickOwner, id: string): Promise<LightTickRecord[]>;
  getRecordVersion(owner:LightTickOwner,id:string,version:number):Promise<LightTickRecord|undefined>;
  saveRecord(row: LightTickRecordRow, baseVersion: number): Promise<void>;
  lockPlanningOwner(owner: LightTickOwner): Promise<void>;
  getPlanningSession(owner: LightTickOwner, id: string): Promise<PlanningSession | undefined>;
  listDueRoutineSessions(now: Date, limit: number): Promise<(LightTickOwner & { id: string })[]>;
  listPlanningSessions(owner: LightTickOwner, limit: number, goalId?: string, stageId?: string, subjectId?: string): Promise<PlanningSessionSummary[]>;
  savePlanningSession(row: PlanningSession, expectedVersion?: number): Promise<PlanningSession>;
  transaction<T>(owner: LightTickOwner, operation: () => Promise<T>): Promise<T>;
  getGuestIdentity(owner: LightTickOwner): Promise<LightTickGuestIdentityRow | undefined>;
  getGuestIdentityByDevice(deviceId: string): Promise<LightTickGuestIdentityRow | undefined>;
  saveGuestIdentity(row: LightTickGuestIdentityRow): Promise<LightTickGuestIdentityRow>;
  upgradeGuestAccount(command: LightTickAccountUpgradeCommand): Promise<LightTickAccountUpgradeResult>;
  getProfile(owner: LightTickOwner): Promise<LightTickProfileRow | undefined>;
  saveProfile(row: LightTickProfileRow, expectedVersion?: number): Promise<LightTickProfileRow>;
  readonly planningAvailability: PlanningAvailabilityStore;
  readonly stageOutcomeEvidence: StageOutcomeEvidenceStore;
  readonly plannedRest: PlannedRestStore;
  getWeeklyPlanningBudget(owner: LightTickOwner): Promise<LightTickWeeklyPlanningBudget | undefined>;
  saveWeeklyPlanningBudget(owner: LightTickOwner, budget: LightTickWeeklyPlanningBudget): Promise<LightTickWeeklyPlanningBudget>;
  listGoals(owner: LightTickOwner): Promise<LightTickGoalRow[]>;
  listGoalPage(owner: LightTickOwner, limit: number, after?: LightTickGoalCursor):
    Promise<Array<{ goal: LightTickGoalRow; cursorCreatedAt: string }>>;
  getGoal(owner: LightTickOwner, id: string): Promise<LightTickGoalRow | undefined>;
  saveGoal(row: LightTickGoalRow, write: LightTickAtomicWrite, expectedVersion?: number): Promise<LightTickGoalRow>;
  getGoalContext(owner: LightTickOwner, goalId: string): Promise<LightTickGoalContextRow | undefined>;
  saveGoalContext(row: LightTickGoalContextRow, expectedVersion?: number): Promise<LightTickGoalContextRow>;
  getPlan(owner: LightTickOwner, id: string): Promise<LightTickPlanRow | undefined>;
  listPlans(owner: LightTickOwner, goalId?: string): Promise<LightTickPlanRow[]>;
  getActivePlan(owner: LightTickOwner): Promise<LightTickPlanRow | undefined>;
  savePlan(row: LightTickPlanRow, write: LightTickAtomicWrite, expectedVersion?: number): Promise<LightTickPlanRow>;
  listTasks(owner: LightTickOwner, planId?: string): Promise<LightTickTaskRow[]>;
  listPlanningAgendaTasks(owner: LightTickOwner, startsOn: string, endsOn: string, canReadLearning: boolean, goalId?: string): Promise<LightTickTaskRow[]>;
  getTask(owner: LightTickOwner, id: string): Promise<LightTickTaskRow | undefined>;
  saveTask(row: LightTickTaskRow, write: LightTickAtomicWrite, expectedVersion?: number): Promise<LightTickTaskRow>;
  listTaskSteps(owner: LightTickOwner, taskId?: string): Promise<LightTickTaskStepRow[]>;
  getTaskStep(owner: LightTickOwner, taskId: string, id: string): Promise<LightTickTaskStepRow | undefined>;
  saveTaskStep(row: LightTickTaskStepRow, expectedVersion?: number): Promise<LightTickTaskStepRow>;
  getTaskExecutionEvent(owner: LightTickOwner, taskId: string, version: number): Promise<LightTickExecutionEventRow | undefined>;
  listExecutionEvents(owner: LightTickOwner, from?: string, to?: string, goalId?: string): Promise<LightTickExecutionEventRow[]>;
  saveExecutionEvents(rows: LightTickExecutionEventRow[]): Promise<void>;
  appendInsightAudit(row: LightTickInsightAuditRow): Promise<LightTickInsightAuditRow>;
  listInsightAudits(owner: LightTickOwner, from?: string, to?: string): Promise<LightTickInsightAuditRow[]>;
  saveChatMessage(row: LightTickChatMessageRow): Promise<LightTickChatMessageRow>;
  listChatMessages(owner: LightTickOwner, threadId: string, limit: number, goalId?: string): Promise<LightTickChatMessageRow[]>;
  getDnaInsight(owner: LightTickOwner, id: string): Promise<LightTickDnaInsightRow | undefined>;
  listDnaInsights(owner: LightTickOwner, goalId?: string): Promise<LightTickDnaInsightRow[]>;
  saveDnaInsight(row: LightTickDnaInsightRow, expectedVersion?: number): Promise<LightTickDnaInsightRow>;
  listReflections(owner: LightTickOwner): Promise<LightTickReflectionRow[]>;
  saveReflection(row: LightTickReflectionRow, expectedVersion?: number): Promise<LightTickReflectionRow>;
  listReadingArticles(owner: LightTickOwner): Promise<LightTickReadingArticleRow[]>;
  getReadingArticle(owner: LightTickOwner, id: string): Promise<LightTickReadingArticleRow | undefined>;
  findReadingArticleByUrlHash(owner: LightTickOwner, urlHash: string): Promise<LightTickReadingArticleRow | undefined>;
  saveReadingArticle(row: LightTickReadingArticleRow, expectedRevision?: number): Promise<LightTickReadingArticleRow>;
  deleteReadingArticle(owner: LightTickOwner, id: string): Promise<void>;
  getReadingGuide(owner: LightTickOwner, articleId: string): Promise<LightTickReadingGuideRow | undefined>;
  saveReadingGuide(row: LightTickReadingGuideRow, expectedRevision?: number): Promise<LightTickReadingGuideRow>;
  getReadingState(owner: LightTickOwner, articleId: string): Promise<LightTickReadingStateRow | undefined>;
  saveReadingState(row: LightTickReadingStateRow, expectedRevision?: number): Promise<LightTickReadingStateRow>;
  getReadingFeedback(owner: LightTickOwner, articleId: string): Promise<LightTickReadingFeedbackRow | undefined>;
  saveReadingFeedback(row: LightTickReadingFeedbackRow, expectedRevision?: number): Promise<LightTickReadingFeedbackRow>;
  listReadingDaily(owner: LightTickOwner, businessDate: string): Promise<LightTickReadingDailyRow[]>;
  replaceReadingDaily(owner: LightTickOwner, businessDate: string, ordinal: number,
    articleId: string, reason: string): Promise<void>;
  listReadingDailySince(owner: LightTickOwner, sinceDate: string): Promise<LightTickReadingDailyRow[]>;
  listReadingStates(owner: LightTickOwner): Promise<LightTickReadingStateRow[]>;
  listReadingFeedback(owner: LightTickOwner): Promise<LightTickReadingFeedbackRow[]>;
  listReadingGuides(owner: LightTickOwner): Promise<LightTickReadingGuideRow[]>;
  saveReadingDaily(rows: LightTickReadingDailyRow[]): Promise<LightTickReadingDailyRow[]>;
  listReviews(owner: LightTickOwner): Promise<LightTickReviewRow[]>;
  saveReview(row: LightTickReviewRow, expectedVersion?: number): Promise<LightTickReviewRow>;
  getProposal(owner: LightTickOwner, id: string): Promise<LightTickChangeProposalRow | undefined>;
  listProposals(owner: LightTickOwner, planId?: string): Promise<LightTickChangeProposalRow[]>;
  saveProposal(row: LightTickChangeProposalRow, expectedVersion?: number): Promise<LightTickChangeProposalRow>;
  getAiRun(owner: LightTickOwner, id: string): Promise<LightTickAiRunRow | undefined>;
  getLatestNextWeekAdvice(owner: LightTickOwner, goalId: string, periodStart: string, periodEnd: string): Promise<LightTickAiRunRow | undefined>;
  saveAiRun(row: LightTickAiRunRow): Promise<LightTickAiRunRow>;
  getOperation(owner: LightTickOwner, operationId: string): Promise<LightTickOperationRow | undefined>;
  saveOperation(row: LightTickOperationRow): Promise<LightTickOperationRow>;
  pullChanges(owner: LightTickOwner, afterSequence: number, limit: number): Promise<LightTickChangeRow[]>;
  upsertDevice(row: LightTickDeviceRow): Promise<LightTickDeviceRow>;
  listDevices(owner: LightTickOwner): Promise<LightTickDeviceRow[]>;
  deleteDevice(owner: LightTickOwner, id: string, deletedAt: string, expectedPushToken?: string): Promise<boolean>;
  deleteOwnerData(owner: LightTickOwner): Promise<void>;
  /** Aggregated, privacy-safe counters for authenticated Admin views. */
  getAdminOperationalSummary(): Promise<Record<string, number>>;
  searchRecords(owner: LightTickOwner, q: string, limit: number): Promise<import('../../infrastructure/database/postgres/postgres-lighttick-search-store.ts').LightTickSearchHit[]>;
  searchGoals(owner: LightTickOwner, q: string, limit: number): Promise<import('../../infrastructure/database/postgres/postgres-lighttick-search-store.ts').LightTickSearchHit[]>;
  searchTasks(owner: LightTickOwner, q: string, limit: number): Promise<import('../../infrastructure/database/postgres/postgres-lighttick-search-store.ts').LightTickSearchHit[]>;
  searchArticles(owner: LightTickOwner, q: string, limit: number): Promise<import('../../infrastructure/database/postgres/postgres-lighttick-search-store.ts').LightTickSearchHit[]>;
  searchCourses(owner: LightTickOwner, q: string, limit: number): Promise<import('../../infrastructure/database/postgres/postgres-lighttick-search-store.ts').LightTickSearchHit[]>;
  listTimeline(...args: Parameters<import('../../infrastructure/database/postgres/postgres-lighttick-search-store.ts').PostgresSearchStore['listTimeline']>): Promise<import('../../infrastructure/database/postgres/postgres-lighttick-search-store.ts').LightTickTimelineRow[]>;
  /** L3 周复盘足迹计数：周区间 [fromIso, toIso) 内的 AI 新提案/接受/撤销（按提案去重）。 */
  weeklyProposalSummary(owner: LightTickOwner, fromIso: string, toIso: string): Promise<import('../../infrastructure/database/postgres/postgres-lighttick-search-store.ts').WeeklyProposalSummary>;
  saveBehaviorApplication(owner: LightTickOwner, app: import('./lighttick-behavior.service.ts').BehaviorApplication): Promise<void>;
  listBehaviorApplications(owner: LightTickOwner, query: { date_from?: string; date_to?: string; module_id?: import('./lighttick-behavior.service.ts').BehaviorModule }): Promise<import('./lighttick-behavior.service.ts').BehaviorApplication[]>;
  getBehaviorApplication(owner: LightTickOwner, id: string): Promise<import('./lighttick-behavior.service.ts').BehaviorApplication | undefined>;
  updateBehaviorApplication(owner: LightTickOwner, app: import('./lighttick-behavior.service.ts').BehaviorApplication): Promise<void>;
  deleteBehaviorApplication(owner: LightTickOwner, id: string): Promise<boolean>;
  listDistinctBehaviorConcepts(owner: LightTickOwner): Promise<string[]>;
  listAiEvidenceSnapshots(owner: LightTickOwner, query?: { kind?: import('./lighttick-ai-evidence.service.ts').EvidenceKind; limit?: number }): Promise<import('./lighttick-ai-evidence.service.ts').EvidenceSnapshot[]>;
  getAiEvidenceSnapshot(owner: LightTickOwner, snapshotId: string): Promise<import('./lighttick-ai-evidence.service.ts').EvidenceSnapshot | undefined>;
  saveAiEvidenceFeedback(owner: LightTickOwner, feedback: import('./lighttick-ai-evidence.service.ts').EvidenceFeedback): Promise<void>;
  listAiEvidenceFeedback(owner: LightTickOwner): Promise<import('./lighttick-ai-evidence.service.ts').EvidenceFeedback[]>;
  saveStudyNote(owner: LightTickOwner, note: import('./lighttick-study-notes.service.ts').StudyNote): Promise<import('./lighttick-study-notes.service.ts').StudyNote>;
  getStudyNote(owner: LightTickOwner, kind: import('./lighttick-study-notes.service.ts').NoteKind, courseId: string): Promise<import('./lighttick-study-notes.service.ts').StudyNote | undefined>;
  listStudyNotes(owner: LightTickOwner, query: { q?: string; kind?: import('./lighttick-study-notes.service.ts').NoteKind; page?: number; page_size?: number }): Promise<import('./lighttick-study-notes.service.ts').StudyNoteListResult>;
}
