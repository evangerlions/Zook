import type { CourseOutcomesRecord } from "./course-outcomes.ts";
import type {
  ConceptStateRecord,
  CourseConceptRecord,
  LessonItemRecord,
  ReviewQueueRecord,
} from "./concept-ledger.types.ts";
import type {
  LightTickOperationRow,
  LightTickOwner,
} from "../lighttick.types.ts";
export type LearningAuthorityPhase =
  | "legacy"
  | "frozen"
  | "imported"
  | "verified"
  | "zook";
export interface LearningAuthority extends LightTickOwner {
  module: "learning";
  readingEnabled: boolean;
  privateEnabled: boolean;
  consentRevision?: number;
  phase: LearningAuthorityPhase;
  epoch: number;
  revision: number;
  manifestHash: string | null;
  sourceBinding: string | null;
  updatedAt: string;
}
export interface LearningCollection extends LightTickOwner {
  id: string;
  moduleId: string | null;
  title: string;
  description: string;
  revision: number;
  archived: boolean;
  updatedAt: string;
}
export interface NativeLesson extends LightTickOwner {
  id: string;
  moduleId: string | null;
  collectionId: string;
  number: number;
  title: string;
  revision: number;
  publishedVersion: string | null;
  sourceCompleted?: boolean;
  sourceCompletedVersion?: string | null;
  archived: boolean;
  updatedAt: string;
}
export interface LessonPublication extends LightTickOwner {
  lessonId: string;
  contentVersion: string;
  content: string;
  references: string;
  sourceUrl: string;
  tutorTopic?: string | null;
  createdAt: string;
}
/** 发布态课节设计：与 content_version 一一对应，正文改版即产生新记录。 */
export interface LessonDesignRecord extends LightTickOwner {
  lessonId: string;
  contentVersion: string;
  design: Record<string, unknown>;
  createdAt: string;
}
/** 课节报错：用户对发布态课节某处内容的纠错记录（AINovel 借鉴批次 2）。 */
export type LessonIssueLocation =
  | "lesson_body"
  | "exercise"
  | "reference_analysis"
  | "feedback"
  | "other";
export type LessonIssueKind =
  | "answer_key"
  | "factual_error"
  | "instruction"
  | "format"
  | "other";
export interface LessonIssueReportRecord extends LightTickOwner {
  reportId: string;
  lessonId: string;
  contentVersion: string;
  location: LessonIssueLocation;
  kind: LessonIssueKind;
  message: string;
  quote: string;
  status: "open" | "resolved";
  createdAt: string;
}
/** 课程目标草案与逐项确认记录（AINovel 借鉴批次 3）。 */
export interface LearningAnswer {
  id: string;
  prompt: string;
  answer: string;
}
export interface NativePrivateState extends LightTickOwner {
  moduleId: string | null;
  lessonId: string;
  contentVersion: string;
  revision: number;
  draftVersion?: string;
  notesRevision: number;
  positionRevision: number;
  completionRevision: number;
  notes: string;
  answers: LearningAnswer[];
  position: number;
  completed: boolean;
  completedAt: string | null;
  updatedAt: string;
}
/** Read-only projection of a completed lesson, used by stage archive aggregation. */
export interface CompletedLessonEntry {
  lessonId: string;
  contentVersion: string;
  completedAt: string;
}
export interface LearningHistoryEntry extends LightTickOwner {
  id: string;
  lessonId: string;
  contentVersion: string;
  component: "initial" | "notes" | "position" | "completion" | "import";
  revision: number;
  state: NativePrivateState;
  createdAt: string;
}
export interface LearningModule extends LightTickOwner {
  id: string;
  title: string;
  description: string;
  enabled: boolean;
  sourceType: "github" | "local" | "manual";
  sourceUrl: string | null;
  sourcePath: string | null;
  // 新增字段（107 迁移）
  ownerId?: string | null;
  isPublic?: boolean;
  subscriberCount?: number;
  lastSyncedAt?: string | null;
  syncStatus?: "idle" | "syncing" | "error" | "disabled";
  storageUsed?: number;
  sourceConfig?: SourceConfig | null;
  storageConfig?: StorageConfig | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

// 新增：来源配置
export interface SourceConfig {
  github?: {
    repository: string;
    branch: string;
    prefix: string;
    token?: string;
    syncInterval: "manual" | "hourly" | "daily" | "webhook";
    lastCommitSha?: string;
  };
  url?: {
    url: string;
    fetchInterval: "manual" | "daily" | "weekly";
    selector?: string;
    format: "markdown" | "html" | "json";
  };
  subscription?: {
    moduleId: string;
    ownerId: string;
    autoSync: boolean;
  };
}

// 新增：存储配置
export interface StorageConfig {
  type: "cloud" | "github" | "local" | "hybrid";
  github?: {
    repository: string;
    branch: string;
    token: string;
    prefix: string;
  };
  local?: {
    directory: string;
    autoSync: boolean;
  };
  cloud?: {
    region: string;
    bucket?: string;
  };
}

export interface UserStorageConfig extends StorageConfig {
  userId: string;
  id?: string;
  isDefault?: boolean;
}

// 新增：用户订阅（付费套餐）
export interface UserSubscription {
  userId: string;
  planId: "basic" | "premium" | "professional" | "enterprise";
  status: "active" | "cancelled" | "expired" | "pending";
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  paymentMethod?: {
    type: "alipay" | "wechat" | "stripe";
    last4?: string;
  };
  createdAt: string;
  updatedAt: string;
}

// 新增：存储使用统计
export interface StorageUsage {
  userId: string;
  totalUsed: number;
  totalLimit: number;
  percentage: number;
  breakdown: {
    modules: { count: number; size: number };
    lessons: { count: number; size: number };
    attachments: { count: number; size: number };
    versions: { count: number; size: number };
  };
  topModules: Array<{
    moduleId: string;
    title: string;
    size: number;
  }>;
  updatedAt: string;
}

// 新增：存储配额定义
export interface StorageQuota {
  totalSpace: number;
  maxFileSize: number;
  maxFiles: number;
  maxVersions: number;
  maxModules: number;
  githubStorage: boolean;
  cloudStorage: boolean;
  urlImport: boolean;
  marketplace: boolean;
}
export interface LearningModuleTemplate {
  id: string;
  title: string;
  description: string;
  sourceType: "github" | "local" | "manual";
  sourceUrl: string | null;
  sourcePath: string | null;
  displayOrder: number;
}
export interface NativeLearningRepository {
  getNativeLearningCounts(
    owner: LightTickOwner,
  ): Promise<Record<string, number>>;
  clearNativeLearningStaging(owner: LightTickOwner): Promise<void>;
  listLearningReceipts(
    owner: LightTickOwner,
    lessonId: string,
  ): Promise<LightTickOperationRow[]>;
  getLearningAuthority(
    owner: LightTickOwner,
  ): Promise<LearningAuthority | undefined>;
  saveLearningAuthority(
    row: LearningAuthority,
    expectedRevision: number,
  ): Promise<void>;
  listLearningCollections(
    owner: LightTickOwner,
    after: string,
    limit: number,
    moduleId?: string,
  ): Promise<LearningCollection[]>;
  getLearningCollection(
    owner: LightTickOwner,
    id: string,
  ): Promise<LearningCollection | undefined>;
  saveLearningCollection(
    row: LearningCollection,
    expectedRevision: number,
  ): Promise<void>;
  listNativeLessons(
    owner: LightTickOwner,
    after: string,
    limit: number,
    collectionId?: string,
    moduleId?: string,
  ): Promise<NativeLesson[]>;
  getNativeLesson(
    owner: LightTickOwner,
    id: string,
  ): Promise<NativeLesson | undefined>;
  saveNativeLesson(row: NativeLesson, expectedRevision: number): Promise<void>;
  getLessonPublication(
    owner: LightTickOwner,
    lessonId: string,
    version: string,
  ): Promise<LessonPublication | undefined>;
  insertLessonPublication(row: LessonPublication): Promise<void>;
  getLessonDesign(
    owner: LightTickOwner,
    lessonId: string,
    version: string,
  ): Promise<LessonDesignRecord | undefined>;
  insertLessonDesign(row: LessonDesignRecord): Promise<void>;
  /** 幂等写入：report_id 由去重键派生，重复提交返回既有记录。 */
  insertLessonIssueReport(
    row: LessonIssueReportRecord,
  ): Promise<LessonIssueReportRecord>;
  listLessonIssueReports(
    owner: LightTickOwner,
    lessonId: string,
    contentVersion: string,
  ): Promise<LessonIssueReportRecord[]>;
  getLessonIssueReport(
    owner: LightTickOwner,
    reportId: string,
  ): Promise<LessonIssueReportRecord | undefined>;
  updateLessonIssueReportStatus(
    owner: LightTickOwner,
    reportId: string,
    status: "open" | "resolved",
  ): Promise<void>;
  /** 跨用户计数：同课节报错人数达到阈值即标「待复核」。 */
  countLessonIssueReporters(
    appId: "lighttick",
    lessonId: string,
  ): Promise<number>;
  /** 课程目标草案（每个课程一份，逐项确认在 answers 里按序留痕）。 */
  getCourseOutcomes(
    owner: LightTickOwner,
    routeId: string,
  ): Promise<CourseOutcomesRecord | undefined>;
  saveCourseOutcomes(row: CourseOutcomesRecord): Promise<CourseOutcomesRecord>;
  /** 概念账本（AINovel 借鉴批次 4）：概念与课节项目不可变，insert-on-conflict-do-nothing。 */
  insertCourseConcept(row: CourseConceptRecord): Promise<void>;
  getCourseConcepts(
    owner: LightTickOwner,
    routeId: string,
  ): Promise<CourseConceptRecord[]>;
  insertLessonItems(rows: LessonItemRecord[]): Promise<void>;
  listLessonItems(
    owner: LightTickOwner,
    lessonId: string,
    contentVersion: string,
  ): Promise<LessonItemRecord[]>;
  getConceptState(
    owner: LightTickOwner,
    routeId: string,
    conceptId: string,
  ): Promise<ConceptStateRecord | undefined>;
  saveConceptState(row: ConceptStateRecord): Promise<void>;
  getConceptStates(
    owner: LightTickOwner,
    routeId: string,
  ): Promise<ConceptStateRecord[]>;
  saveReviewQueue(row: ReviewQueueRecord): Promise<void>;
  listReviewQueue(
    owner: LightTickOwner,
    routeId: string,
  ): Promise<ReviewQueueRecord[]>;
  getNativePrivateState(
    owner: LightTickOwner,
    lessonId: string,
    version: string,
  ): Promise<NativePrivateState | undefined>;
  saveNativePrivateState(
    row: NativePrivateState,
    expectedRevision: number,
  ): Promise<void>;
  appendLearningHistory(row: LearningHistoryEntry): Promise<void>;
  /**
   * Read-only window query for stage archive aggregation. Returns lessons marked completed whose
   * completed_at calendar date falls inside [startsOn, endsOn] inclusive, newest first.
   * Never writes; bounded by limit so an archive read cannot scan an unbounded history.
   */
  listCompletedLessons(
    owner: LightTickOwner,
    startsOn: string,
    endsOn: string,
    limit: number,
  ): Promise<CompletedLessonEntry[]>;
  listLearningHistory(
    owner: LightTickOwner,
    lessonId: string,
    version: string,
    before: string,
    limit: number,
  ): Promise<LearningHistoryEntry[]>;
  listLearningModules(owner: LightTickOwner): Promise<LearningModule[]>;
  getLearningModule(
    owner: LightTickOwner,
    id: string,
  ): Promise<LearningModule | undefined>;
  saveLearningModule(
    row: LearningModule,
    expectedRevision: number,
  ): Promise<void>;
  listLearningModuleTemplates(): Promise<LearningModuleTemplate[]>;
}

export interface LearningStorageRepository {
  getUserSubscription(
    owner: LightTickOwner,
  ): Promise<UserSubscription | undefined>;
  saveUserSubscription(row: UserSubscription): Promise<void>;
  // 新增：存储使用统计
  getStorageUsage(owner: LightTickOwner): Promise<StorageUsage>;
  // 新增：存储配置管理
  getUserStorage(
    owner: LightTickOwner,
    id: string,
  ): Promise<UserStorageConfig | undefined>;
  listUserStorage(owner: LightTickOwner): Promise<UserStorageConfig[]>;
  saveUserStorage(row: UserStorageConfig): Promise<void>;
  deleteUserStorage(owner: LightTickOwner, id: string): Promise<void>;
}
