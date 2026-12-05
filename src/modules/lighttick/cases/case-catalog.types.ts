import type { LightTickOwner } from "../lighttick.types.ts";
import type { RoutineRule, RoutineTemplate } from "../planning/planning-routine.ts";

export type CaseKind = "plan" | "course";
export type CaseVisibility = "link" | "discoverable";

export interface CaseDetails {
  title: string;
  description: string;
  level: string;
  attribution: string;
  method: string;
  share_method: boolean;
  recommend: boolean;
  visibility: CaseVisibility;
  include_lessons: boolean;
}

export interface CaseRow extends LightTickOwner {
  id: string;
  revision: number;
  kind: CaseKind;
  sourceId: string;
  sourceVersion: number;
  details: CaseDetails;
  pending?: number;
  published?: { version: number; visibility: CaseVisibility };
  approvedVersions?: number[];
  reviewReason?: string;
}

export interface CourseCase {
  kind: "course";
  lesson_minutes: number;
  available_lessons: number;
  stages: { title: string; goal: string }[];
  lessons: { number: number; title: string; minutes: number; body?: string }[];
}

export interface PlanCase {
  kind: "plan";
  days: number;
  horizon_days: number;
  excluded_actions: number;
  actions: { title: string; day_offset: number; minutes: number; steps: string[]; criterion: string }[];
  routine?: { rule: RoutineRule; templates: RoutineTemplate[] };
  framework?: {
    rationale: string;
    stages: { title: string; outcome_criteria: string; start_offset: number | null; end_offset: number | null }[];
    monthly_focus: { day_offset: number; focus: string }[];
  };
}

export interface CaseSnapshot {
  id: string;
  version: number;
  title: string;
  description: string;
  level: string;
  attribution: string;
  visibility: CaseVisibility;
  method?: string;
  recommend: boolean;
  content: CourseCase | PlanCase;
}

export interface CaseEnrollment extends LightTickOwner {
  id: string;
  caseId: string;
  caseVersion: number;
  title: string;
  revision: number;
  lessons: Record<string, { notes: string; answers: string; completed: boolean }>;
}

export interface CaseCatalogStore {
  get(id: string, lock?: boolean): Promise<CaseRow | undefined>;
  own(owner: LightTickOwner, after: string, limit: number): Promise<CaseRow[]>;
  list(kind: CaseKind | undefined, query: string, after: string, limit: number): Promise<CaseSnapshot[]>;
  pending(after: string, limit: number): Promise<CaseSnapshot[]>;
  published(after: string, limit: number): Promise<CaseSnapshot[]>;
  save(row: CaseRow, base: number): Promise<void>;
  addSnapshot(snapshot: CaseSnapshot): Promise<void>;
  snapshot(id: string, version: number): Promise<CaseSnapshot | undefined>;
  enrollment(owner: LightTickOwner, id: string): Promise<CaseEnrollment | undefined>;
  enrollments(owner: LightTickOwner, after: string, limit: number): Promise<CaseEnrollment[]>;
  enroll(row: CaseEnrollment): Promise<CaseEnrollment>;
  saveEnrollment(row: CaseEnrollment): Promise<void>;
}
