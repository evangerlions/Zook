import { ApplicationError } from "../../../shared/errors.ts";
import { randomId, sha256 } from "../../../shared/utils.ts";
import { addDays } from "../growth/lighttick-growth.service.ts";
import { LearningRouteService } from "../learning/learning-route.service.ts";
import { NativeLearningService } from "../learning/native-learning.service.ts";
import { businessDateAt } from "../lighttick-today.service.ts";
import type { LightTickRepository } from "../lighttick.repository.ts";
import type { LightTickOwner } from "../lighttick.types.ts";
import { ManualPlanningService } from "../manual/manual-planning.service.ts";
import { dateOnly } from "../manual/manual-planning.types.ts";
import { canonical } from "../planning/planning-context.ts";
import type { validatePlanningFramework } from "../planning/planning-framework.ts";
import type { CaseCatalogStore, CaseDetails, CaseEnrollment, CaseKind, CaseRow, CaseSnapshot, PlanCase } from "./case-catalog.types.ts";

const notFound = () => new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "This case is unavailable.");
const conflict = () => new ApplicationError(409, "LIGHTTICK_VERSION_CONFLICT", "Review the current case version.");
const invalid = () => new ApplicationError(422, "REQ_FIELD_INVALID", "Review the case fields and sharing conditions.");
const day = 86_400_000;
const offset = (date: string, start: string) => (Date.parse(date) - Date.parse(start)) / day;
const fieldsByAction: Record<string, string[]> = {
  create: ["kind", "source_id"], edit: ["base_revision", "details"],
  submit: ["base_revision", "reviewed", "preview_hash"], withdraw: ["base_revision"],
  adopt: ["version", "starts_on", "weekdays", "goal_id"],
  progress: ["base_revision", "lesson", "notes", "answers", "completed"],
};

function shareText(value: unknown) {
  if (typeof value !== "string") return "";
  return value.replace(/!\[[^\]]*\]\([^\n]*\)|<[^>]*>/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\b(?:https?:\/\/|file:\/\/|www\.)[^\s]+/gi, "").trim();
}

function text(input: unknown, limit: number, required = false) {
  if (typeof input !== "string" || input.length > limit || (required && !input.trim())) throw invalid();
  return input.trim();
}

function details(input: Record<string, unknown>): CaseDetails {
  if (!input || !["link", "discoverable"].includes(String(input.visibility)) ||
      typeof input.share_method !== "boolean" || typeof input.recommend !== "boolean" ||
      typeof input.include_lessons !== "boolean" || input.recommend && !input.share_method) throw invalid();
  return {
    title: text(input.title, 200, true), description: text(input.description, 1000),
    level: text(input.level, 240), attribution: text(input.attribution, 120),
    method: text(input.method, 2500, input.share_method), share_method: input.share_method,
    recommend: input.recommend, visibility: input.visibility as CaseDetails["visibility"], include_lessons: input.include_lessons,
  };
}

function publicPreview(snapshot: CaseSnapshot, firstLesson: boolean): CaseSnapshot {
  const { content } = snapshot;
  if (content.kind === "plan") return snapshot;
  return { ...snapshot, content: { ...content, lessons: content.lessons.map(({ body, ...lesson }, index) =>
    firstLesson && index === 0 && body ? { ...lesson, body } : lesson) } };
}

function enrollmentView({ id, caseId, caseVersion, title, revision, lessons }: CaseEnrollment) {
  return { id, case_id: caseId, case_version: caseVersion, title, revision, lessons };
}

export class LightTickCaseCatalog {
  readonly store: CaseCatalogStore;
  constructor(private readonly repository: LightTickRepository, private readonly clock = () => new Date()) {
    if (!repository.cases) throw new ApplicationError(503, "LIGHTTICK_CAPABILITY_UNAVAILABLE", "Case storage is unavailable.");
    this.store = repository.cases;
  }

  async list(kind: CaseKind | undefined, query: string, after: string) {
    return this.page((await this.store.list(kind, text(query, 120), text(after, 128), 25)).map(item => publicPreview(item, false)));
  }

  async own(owner: LightTickOwner, after: string) {
    return this.page((await this.store.own(owner, text(after, 128), 25)).map(({ appId, userId, ...row }) => row));
  }

  async privateDetail(owner: LightTickOwner, id: string) {
    const { appId, userId, ...row } = await this.requireOwned(owner, id);
    let provenance: Record<string, unknown> = { source_version: row.sourceVersion };
    if (row.kind === "plan") {
      const plan = await this.repository.getPlan(owner, row.sourceId);
      const run = typeof plan?.proposal.ai_run_id === "string" ? await this.repository.getAiRun(owner, plan.proposal.ai_run_id) : undefined;
      if (run) provenance = { ...provenance, scene: run.sceneKey, prompt_version: run.promptVersion,
        ...(typeof run.inputContext.message === "string" ? { instruction: run.inputContext.message } : {}) };
    } else {
      const source = await this.repository.learningRoutes.getLearningRouteVersion(owner, row.sourceId, row.sourceVersion);
      if (source) provenance = { ...provenance, course_brief: source.brief };
    }
    return { ...row, provenance };
  }

  async moderationQueue(state: "pending" | "published", after: string) {
    return this.page(await this.store[state](text(after, 128), 25));
  }

  async listEnrollments(owner: LightTickOwner, after: string) {
    return this.page((await this.store.enrollments(owner, text(after, 128), 25)).map(enrollmentView));
  }

  private page<T extends { id: string }>(items: T[]) {
    return { items: items.slice(0, 24), next_cursor: items.length > 24 ? items[23]!.id : null };
  }

  async current(id: string, version?: number, lock = false) {
    const row = await this.store.get(id, lock);
    if (!row?.published || (version !== undefined && row.published.version !== version)) throw notFound();
    const value = await this.store.snapshot(id, row.published.version);
    if (!value) throw notFound();
    return value;
  }

  async detail(id: string) {
    return publicPreview(await this.current(id), true);
  }

  async preview(owner: LightTickOwner, id: string) {
    const row = await this.requireOwned(owner, id);
    const snapshot = await this.buildSnapshot(row, row.revision + 1);
    return { snapshot, preview_hash: sha256(canonical(snapshot)) };
  }

  async enrollment(owner: LightTickOwner, id: string) {
    const row = await this.store.enrollment(owner, id);
    if (!row) throw notFound();
    const source = await this.store.get(row.caseId);
    const content = source?.published && source.approvedVersions?.includes(row.caseVersion)
      ? (await this.store.snapshot(row.caseId, row.caseVersion))?.content : undefined;
    const authority = await this.repository.getLearningAuthority(owner);
    return { ...enrollmentView(row), content: authority?.readingEnabled && content?.kind === "course" ? content : null };
  }

  async command(owner: LightTickOwner, key: string, action: string, id: string, payload: Record<string, unknown>,
    eligible: () => Promise<boolean> = async () => false, authorize: () => Promise<void> = async () => {}) {
    if (!fieldsByAction[action] || Object.keys(payload).some(field => !fieldsByAction[action]!.includes(field))) throw invalid();
    if (typeof key !== "string" || !/^[\w-]{8,100}$/.test(key))
      throw new ApplicationError(400, "REQ_FIELD_REQUIRED", "A valid Idempotency-Key is required.");
    const operationId = "shared-case:" + text(key, 100, true);
    const payloadHash = sha256(canonical({ action, id, payload }));
    return this.repository.transaction(owner, async () => {
      await this.repository.lockPlanningOwner(owner);
      await authorize();
      const prior = await this.repository.getOperation(owner, operationId);
      if (prior) {
        if (prior.payloadHash !== payloadHash) throw new ApplicationError(409, "LIGHTTICK_IDEMPOTENCY_MISMATCH", "The request key is already in use.");
        return prior.resultPayload;
      }
      const result = await this.apply(owner, key, action, id, payload, eligible);
      const now = this.clock().toISOString();
      await this.repository.saveOperation({ ...owner, operationId, deviceId: "cases", entityType: "case", entityId: id,
        action, payloadHash, requestPayload: {}, resultPayload: result, status: "accepted", createdAt: now, updatedAt: now });
      return result;
    });
  }

  async moderate(id: string, version: number, action: "approve" | "reject" | "withdraw", reason: string) {
    const found = await this.store.get(id);
    if (!found) throw notFound();
    return this.repository.transaction(found, async () => {
      await this.repository.lockPlanningOwner(found);
      const row = await this.requireOwned(found, id, true);
      if (action === "withdraw" ? row.published?.version !== version : row.pending !== version) throw conflict();
      const value = await this.store.snapshot(id, version);
      if (!value) throw notFound();
      const next = { ...row, pending: undefined, revision: row.revision + 1, reviewReason: text(reason, 500) };
      if (action === "approve") {
        next.published = { version, visibility: value.visibility };
        next.approvedVersions = [...(row.approvedVersions ?? []), version];
      } else if (action === "withdraw") {
        next.published = undefined;
        next.approvedVersions = [];
      }
      await this.store.save(next, row.revision);
      return { id, version, decision: action };
    });
  }

  private async apply(owner: LightTickOwner, key: string, action: string, id: string, payload: Record<string, unknown>,
    eligible: () => Promise<boolean>): Promise<Record<string, unknown>> {
    if (action === "create") {
      if (payload.kind !== "plan" && payload.kind !== "course") throw invalid();
      const row = await this.createDraft(owner, payload.kind, text(payload.source_id, 128, true));
      await this.store.save(row, 0);
      return { id: row.id, revision: row.revision };
    }
    if (action === "adopt") return this.adopt(owner, key, id, payload);
    if (action === "progress") return this.saveProgress(owner, id, payload);
    const row = await this.requireOwned(owner, id, true);
    if (payload.base_revision !== row.revision) throw conflict();
    const next = { ...row, revision: row.revision + 1 };
    switch (action) {
      case "edit":
        if (row.pending) throw conflict();
        next.details = details(payload.details as Record<string, unknown>);
        break;
      case "submit":
        if (!await eligible()) throw new ApplicationError(403, "APP_SCOPE_FORBIDDEN", "This account is not enrolled as a pilot author.");
        if (row.pending || payload.reviewed !== true) throw invalid();
        {
          const snapshot = await this.buildSnapshot(row, next.revision);
          if (payload.preview_hash !== sha256(canonical(snapshot))) throw conflict();
          await this.store.addSnapshot(snapshot);
        }
        next.pending = next.revision;
        next.reviewReason = undefined;
        break;
      case "withdraw":
        next.pending = undefined;
        next.published = undefined;
        next.approvedVersions = [];
        break;
      default: throw invalid();
    }
    await this.store.save(next, row.revision);
    return { id: row.id, revision: next.revision, pending: next.pending ?? null, published: next.published ?? null };
  }

  private async requireOwned(owner: LightTickOwner, id: string, lock = false) {
    const row = await this.store.get(id, lock);
    if (!row || row.appId !== owner.appId || row.userId !== owner.userId) throw notFound();
    return row;
  }

  private async createDraft(owner: LightTickOwner, kind: CaseKind, sourceId: string): Promise<CaseRow> {
    let sourceVersion: number;
    let title: string;
    if (kind === "course") {
      const route = await this.repository.learningRoutes.getLearningRoute(owner, sourceId);
      const published = route && await this.repository.learningRoutes.getLearningRouteVersion(owner, sourceId, route.publishedVersion);
      if (!published) throw notFound();
      sourceVersion = published.version;
      title = published.brief.title;
    } else {
      const plan = await this.repository.getPlan(owner, sourceId);
      const goal = plan && await this.repository.getGoal(owner, plan.goalId);
      if (!plan || !goal || plan.status !== "active") throw notFound();
      sourceVersion = plan.version;
      title = goal.title;
    }
    return { ...owner, id: randomId("case"), revision: 1, kind, sourceId, sourceVersion,
      details: { title, description: "", level: "", attribution: "", method: "", share_method: false,
        recommend: false, visibility: "link", include_lessons: false } };
  }

  private async buildSnapshot(row: CaseRow, version: number): Promise<CaseSnapshot> {
    const { title, description, level, attribution, visibility, method, share_method, recommend } = row.details;
    return { id: row.id, version, title, description, level, attribution, visibility,
      ...(share_method && method ? { method } : {}), recommend,
      content: row.kind === "course" ? await this.course(row) : await this.plan(row) };
  }

  private async course(row: CaseRow) {
    const version = await this.repository.learningRoutes.getLearningRouteVersion(row, row.sourceId, row.sourceVersion);
    if (!version) throw notFound();
    const links = row.details.include_lessons ? await this.repository.learningRoutes.listRouteLessonLinks(row, row.sourceId) : [];
    const copies = await Promise.all(version.document.lessons.map(async ({ number, topic, minutes }) => {
      const link = links.find(item => item.number === number && item.routeVersion <= row.sourceVersion);
      const published = link && await this.repository.getLessonPublication(row, link.lessonId, link.firstContentVersion);
      // The reviewer sees the exact rendered copy. Private URLs and embedded images are excluded.
      const body = published && shareText(published.content);
      return { number, title: shareText(topic), minutes, ...(body ? { body } : {}) };
    }));
    return { kind: "course" as const, lesson_minutes: version.brief.minutes,
      available_lessons: copies.filter(item => item.body).length,
      stages: version.document.stages.map(stage => ({ title: shareText(stage.title), goal: shareText(stage.goal) })), lessons: copies };
  }

  private async plan(row: CaseRow): Promise<PlanCase> {
    const stored = await this.repository.getPlan(row, row.sourceId);
    if (!stored || stored.status !== "active" || stored.version !== row.sourceVersion) throw conflict();
    const start = stored.periodStart.slice(0, 10), end = stored.periodEnd.slice(0, 10);
    const timezone = (await this.repository.getProfile(row))?.timezone ?? "UTC";
    const actions = (await this.repository.listTasks(row)).filter(task => task.planId === stored.id && task.status !== "cancelled" && !task.lessonSource);
    const included = await Promise.all(actions.map(async task => {
      const actual = task.scheduledFor && (task.scheduledFor.includes("T") ? businessDateAt(new Date(task.scheduledFor), timezone) : task.scheduledFor);
      const day_offset = dateOnly(actual) ? offset(actual, start) : -1;
      const steps = (await this.repository.listTaskSteps(row, task.id)).map(item => shareText(item.title)).filter(Boolean);
      return { title: shareText(task.title), day_offset, minutes: task.estimatedMinutes ?? 0, steps, criterion: shareText(task.completionCriteria ?? "") };
    }));
    const days = offset(end, start) + 1;
    const safe = included.filter(task => task.title && task.day_offset >= 0 && task.day_offset < Math.min(days, 31) && task.minutes > 0).slice(0, 60);
    if (!safe.length || !Number.isInteger(days) || days < 1) throw invalid();
    const sessionId = stored.proposal.planning_session_id;
    const session = typeof sessionId === "string" ? await this.repository.getPlanningSession(row, sessionId) : undefined;
    const source = stored.proposal.framework as ReturnType<typeof validatePlanningFramework> | undefined;
    const framework = source && Array.isArray(source.stages) ? {
      rationale: shareText(source.rationale),
      stages: source.stages.map(stage => ({ title: shareText(stage.title), outcome_criteria: shareText(stage.outcome_criteria),
        start_offset: stage.starts_on ? offset(stage.starts_on, start) : null, end_offset: stage.ends_on ? offset(stage.ends_on, start) : null })),
      monthly_focus: (source.monthly_focus ?? []).map(item => ({ day_offset: offset(item.starts_on, start), focus: shareText(item.focus) })),
    } : undefined;
    const routine = session?.routine && session.routineSchedule ? {
      rule: session.routine,
      templates: session.routineSchedule.templates.map(item => ({
        ...item, title: shareText(item.title), steps: item.steps.map(shareText).filter(Boolean),
        completion_criteria: shareText(item.completion_criteria),
      })),
    } : undefined;
    return { kind: "plan", days: Math.min(days, 31), horizon_days: session?.horizon ? offset(session.horizon.ends_on, start) + 1 : days,
      excluded_actions: included.length - safe.length, actions: safe, ...(routine ? { routine } : {}), ...(framework ? { framework } : {}) };
  }

  private async adopt(owner: LightTickOwner, key: string, id: string, input: Record<string, unknown>) {
    if (!Number.isInteger(input.version)) throw invalid();
    const version = await this.current(id, Number(input.version), true);
    if (version.content.kind === "course") {
      if (Object.keys(input).some(key => key !== "version")) throw invalid();
      await new LearningRouteService(new NativeLearningService(this.repository, true)).access(owner);
      if (!version.content.lessons.some(item => item.body)) throw invalid();
      const row = await this.store.enroll({ ...owner, id: randomId("enrollment"), caseId: id, caseVersion: version.version,
        title: version.title, revision: 1, lessons: {} });
      return { enrollment_id: row.id };
    }
    const start = input.starts_on;
    const today = businessDateAt(this.clock(), (await this.repository.getProfile(owner))?.timezone ?? "UTC");
    if (!dateOnly(start) || start < today) throw invalid();
    const goal_id = input.goal_id === undefined ? undefined : text(input.goal_id, 128, true);
    const weekdays = input.weekdays;
    if (!Array.isArray(weekdays) || !weekdays.length || weekdays.length > 7 || new Set(weekdays).size !== weekdays.length ||
        weekdays.some(day => !Number.isInteger(day) || day < 1 || day > 7)) throw invalid();
    const movedDates = new Set<string>();
    const lastDay = addDays(start, version.content.days - 1);
    const tasks = version.content.actions.map((task, index) => {
      let date = addDays(start, task.day_offset);
      const intended = date;
      while (date <= lastDay && !weekdays.includes(new Date(date + "T00:00:00Z").getUTCDay() || 7)) {
        date = addDays(date, 1);
      }
      if (date > lastDay)
        throw new ApplicationError(422, "REQ_FIELD_INVALID", "Choose a start date and weekdays that fit all actions in the shared cycle.");
      if (intended !== date) movedDates.add(intended);
      return { id: "case-action-" + index, title: task.title, scheduled_for: date, estimated_minutes: task.minutes,
        completion_criteria: task.criterion, guidance: task.steps.join("\n").slice(0, 1000) };
    });
    const draft = await new ManualPlanningService(this.repository, this.clock).create(owner, "case-adopt:" + key, {
      goal_id, title: version.title, completion_criteria: "", period_start: start, period_end: lastDay, tasks,
    }, { case_id: id, case_version: version.version });
    return { draft, moved_dates: movedDates.size };
  }

  private async saveProgress(owner: LightTickOwner, id: string, input: Record<string, unknown>) {
    const row = await this.store.enrollment(owner, id);
    if (!row) throw notFound();
    if (row.revision !== input.base_revision) throw conflict();
    const authority = await this.repository.getLearningAuthority(owner);
    if (!authority?.readingEnabled || !authority.privateEnabled)
      throw new ApplicationError(403, "APP_SCOPE_FORBIDDEN", "Private learning consent is required.");
    const source = await this.store.get(row.caseId, true);
    const version = source?.published && source.approvedVersions?.includes(row.caseVersion)
      ? await this.store.snapshot(row.caseId, row.caseVersion) : undefined;
    if (!version || version.content.kind !== "course") throw notFound();
    if (!Number.isInteger(input.lesson) || !version.content.lessons.some(item => item.number === input.lesson && item.body) ||
      typeof input.completed !== "boolean") throw invalid();
    const next = { ...row, revision: row.revision + 1, lessons: { ...row.lessons,
      [String(input.lesson)]: { notes: text(input.notes, 10000), answers: text(input.answers, 10000), completed: input.completed } } };
    await this.store.saveEnrollment(next);
    return enrollmentView(next);
  }
}
