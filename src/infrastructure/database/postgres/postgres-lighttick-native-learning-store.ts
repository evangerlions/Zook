import type { CourseOutcomesRecord } from "../../../modules/lighttick/learning/course-outcomes.ts";
import type {
  ConceptStateRecord,
  CourseConceptRecord,
  LessonItemRecord,
  ReviewQueueRecord,
} from "../../../modules/lighttick/learning/concept-ledger.types.ts";
import type {
  LightTickOperationRow,
  LightTickOwner,
} from "../../../modules/lighttick/lighttick.types.ts";
import type {
  LearningAuthority,
  LearningCollection,
  NativeLesson,
  LessonPublication,
  LessonDesignRecord,
  LessonIssueReportRecord,
  NativePrivateState,
  CompletedLessonEntry,
  LearningHistoryEntry,
  NativeLearningRepository,
  LearningModule,
  LearningModuleTemplate,
  UserSubscription,
  StorageUsage,
  StorageConfig,
  UserStorageConfig,
} from "../../../modules/lighttick/learning/native-learning.types.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { mapRow } from "./postgres-lighttick-row-mappers.ts";
/** design 是 JSONB：键序不稳定，比较前先做稳定序列化。 */
function stable(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  if (value && typeof value === "object")
    return "{" + Object.keys(value as Record<string, unknown>).sort()
      .map(key => JSON.stringify(key) + ":" + stable((value as Record<string, unknown>)[key])).join(",") + "}";
  return JSON.stringify(value);
}
type Query = (
  sql: string,
  values?: unknown[],
) => Promise<{
  rows: Record<string, unknown>[];
}>;
export class PostgresNativeLearningStore implements NativeLearningRepository {
  constructor(private readonly query: Query) {}
  private async one<T>(sql: string, args: unknown[]): Promise<T | undefined> {
    const r = await this.query(sql, args);
    return r.rows[0] ? mapRow<T>(r.rows[0]) : undefined;
  }
  private async put(sql: string, args: unknown[]) {
    const r = await this.query(sql + " RETURNING revision", args);
    if (!r.rows.length)
      throw new ApplicationError(
        409,
        "LIGHTTICK_VERSION_CONFLICT",
        "Learning revision changed; preserve input.",
      );
  }
  async getNativeLearningCounts(o: LightTickOwner) {
    const result: Record<string, number> = {};
    for (const [name, table] of Object.entries({
      collections: "learning_collections",
      lessons: "native_lessons",
      publications: "lesson_publications",
      states: "native_learning_private",
      history: "native_learning_history",
    })) {
      const r = await this.query(
        "SELECT count(*)::int AS count FROM zook_lighttick_" +
          table +
          " WHERE app_id=$1 AND user_id=$2",
        [o.appId, o.userId],
      );
      result[name] = Number(r.rows[0].count);
    }
    return result;
  }
  async clearNativeLearningStaging(o: LightTickOwner) {
    for (const table of [
      "native_learning_history",
      "native_learning_private",
      "lesson_publications",
      "native_lessons",
      "learning_collections",
    ])
      await this.query(
        "DELETE FROM zook_lighttick_" +
          table +
          " WHERE app_id=$1 AND user_id=$2",
        [o.appId, o.userId],
      );
    await this.query(
      "DELETE FROM zook_lighttick_operations WHERE app_id=$1 AND user_id=$2 AND device_id='learning-migration'",
      [o.appId, o.userId],
    );
  }
  async listLearningReceipts(o: LightTickOwner, id: string) {
    const r = await this.query(
      "SELECT * FROM zook_lighttick_operations WHERE app_id=$1 AND user_id=$2 AND entity_type='learning_private' AND entity_id=$3 AND operation_id LIKE 'learning-compat:%' ORDER BY created_at,operation_id LIMIT 1000",
      [o.appId, o.userId, id],
    );
    return r.rows.map((row) => mapRow<LightTickOperationRow>(row));
  }
  async getLearningAuthority(o: LightTickOwner) {
    return this.one<LearningAuthority>(
      "SELECT * FROM zook_lighttick_learning_authorities WHERE app_id=$1 AND user_id=$2 AND module='learning'",
      [o.appId, o.userId],
    );
  }
  async saveLearningAuthority(r: LearningAuthority, base: number) {
    await this.put(
      `INSERT INTO zook_lighttick_learning_authorities(app_id,user_id,module,phase,epoch,revision,manifest_hash,source_binding,updated_at,reading_enabled,private_enabled,consent_revision) SELECT $1,$2,'learning',$3,$4,$5,$6,$7,$8,$10,$11,COALESCE($12::integer,0) WHERE $9=0 OR EXISTS(SELECT 1 FROM zook_lighttick_learning_authorities WHERE app_id=$1 AND user_id=$2 AND module='learning' AND revision=$9) ON CONFLICT(app_id,user_id,module) DO UPDATE SET phase=$3,epoch=$4,revision=$5,manifest_hash=$6,source_binding=$7,updated_at=$8,reading_enabled=$10,private_enabled=$11,consent_revision=COALESCE($12::integer,zook_lighttick_learning_authorities.consent_revision) WHERE zook_lighttick_learning_authorities.revision=$9`,
      [
        r.appId,
        r.userId,
        r.phase,
        r.epoch,
        r.revision,
        r.manifestHash,
        r.sourceBinding,
        r.updatedAt,
        base,
        r.readingEnabled,
        r.privateEnabled,
        r.consentRevision ?? null,
      ],
    );
  }
  async listLearningCollections(
    o: LightTickOwner,
    after: string,
    limit: number,
    moduleId?: string,
  ) {
    const r = await this.query(
      'SELECT * FROM zook_lighttick_learning_collections WHERE app_id=$1 AND user_id=$2 AND id COLLATE "C">$3 AND ($5::text IS NULL OR module_id=$5) ORDER BY id COLLATE "C" LIMIT $4',
      [o.appId, o.userId, after, limit, moduleId ?? null],
    );
    return r.rows.map((row) => mapRow<LearningCollection>(row));
  }
  async getLearningCollection(o: LightTickOwner, id: string) {
    return this.one<LearningCollection>(
      "SELECT * FROM zook_lighttick_learning_collections WHERE app_id=$1 AND user_id=$2 AND id=$3",
      [o.appId, o.userId, id],
    );
  }
  async saveLearningCollection(r: LearningCollection, base: number) {
    await this.put(
      `INSERT INTO zook_lighttick_learning_collections(app_id,user_id,id,module_id,title,description,revision,archived,updated_at) SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9 WHERE $10=0 OR EXISTS(SELECT 1 FROM zook_lighttick_learning_collections WHERE app_id=$1 AND user_id=$2 AND id=$3 AND revision=$10) ON CONFLICT(app_id,user_id,id) DO UPDATE SET module_id=$4,title=$5,description=$6,revision=$7,archived=$8,updated_at=$9 WHERE zook_lighttick_learning_collections.revision=$10`,
      [
        r.appId,
        r.userId,
        r.id,
        r.moduleId,
        r.title,
        r.description,
        r.revision,
        r.archived,
        r.updatedAt,
        base,
      ],
    );
  }
  async listNativeLessons(
    o: LightTickOwner,
    after: string,
    limit: number,
    collectionId?: string,
    moduleId?: string,
  ) {
    const r = await this.query(
      'SELECT * FROM zook_lighttick_native_lessons WHERE app_id=$1 AND user_id=$2 AND id COLLATE "C">$3 AND ($5::text IS NULL OR collection_id=$5) AND ($6::text IS NULL OR module_id=$6) ORDER BY id COLLATE "C" LIMIT $4',
      [o.appId, o.userId, after, limit, collectionId ?? null, moduleId ?? null],
    );
    return r.rows.map((row) => mapRow<NativeLesson>(row));
  }
  async getNativeLesson(o: LightTickOwner, id: string) {
    return this.one<NativeLesson>(
      "SELECT * FROM zook_lighttick_native_lessons WHERE app_id=$1 AND user_id=$2 AND id=$3",
      [o.appId, o.userId, id],
    );
  }
  async saveNativeLesson(r: NativeLesson, base: number) {
    try {
      await this.put(
        `INSERT INTO zook_lighttick_native_lessons(app_id,user_id,id,collection_id,module_id,number,title,revision,published_version,archived,updated_at,source_completed,source_completed_version) SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$13,$14 WHERE $12=0 OR EXISTS(SELECT 1 FROM zook_lighttick_native_lessons WHERE app_id=$1 AND user_id=$2 AND id=$3 AND revision=$12) ON CONFLICT(app_id,user_id,id) DO UPDATE SET collection_id=$4,module_id=$5,number=$6,title=$7,revision=$8,published_version=$9,archived=$10,updated_at=$11,source_completed=$13,source_completed_version=$14 WHERE zook_lighttick_native_lessons.revision=$12`,
        [
          r.appId,
          r.userId,
          r.id,
          r.collectionId,
          r.moduleId,
          r.number,
          r.title,
          r.revision,
          r.publishedVersion,
          r.archived,
          r.updatedAt,
          base,
          r.sourceCompleted ?? false,
          r.sourceCompletedVersion??(r.sourceCompleted?r.publishedVersion:null),
        ],
      );
    } catch (error) {
      if (
        (
          error as {
            code?: string;
          }
        ).code === "23505"
      )
        throw new ApplicationError(
          409,
          "LIGHTTICK_VERSION_CONFLICT",
          "Lesson ordinal belongs to another identity.",
        );
      throw error;
    }
  }
  async getLessonPublication(o: LightTickOwner, id: string, v: string) {
    return this.one<LessonPublication>(
      "SELECT * FROM zook_lighttick_lesson_publications WHERE app_id=$1 AND user_id=$2 AND lesson_id=$3 AND content_version=$4",
      [o.appId, o.userId, id, v],
    );
  }
  async insertLessonPublication(r: LessonPublication) {
    await this.query(
      'INSERT INTO zook_lighttick_lesson_publications (app_id,user_id,lesson_id,content_version,content,"references",source_url,created_at,tutor_topic) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING',
      [
        r.appId,
        r.userId,
        r.lessonId,
        r.contentVersion,
        r.content,
        r.references,
        r.sourceUrl,
        r.createdAt,
        r.tutorTopic ?? null,
      ],
    );
    const old = await this.getLessonPublication(
      r,
      r.lessonId,
      r.contentVersion,
    );
    if (
      !old ||
      old.content !== r.content ||
      old.references !== r.references ||
      old.sourceUrl !== r.sourceUrl ||
      (old.tutorTopic ?? null) !== (r.tutorTopic ?? null)
    )
      throw new ApplicationError(
        409,
        "LIGHTTICK_VERSION_CONFLICT",
        "Published content is immutable.",
      );
  }
  async getLessonDesign(o: LightTickOwner, id: string, v: string) {
    return this.one<LessonDesignRecord>(
      "SELECT * FROM zook_lighttick_lesson_design WHERE app_id=$1 AND user_id=$2 AND lesson_id=$3 AND content_version=$4",
      [o.appId, o.userId, id, v],
    );
  }
  async insertLessonDesign(r: LessonDesignRecord) {
    await this.query(
      "INSERT INTO zook_lighttick_lesson_design (app_id,user_id,lesson_id,content_version,design,created_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
      [r.appId, r.userId, r.lessonId, r.contentVersion, JSON.stringify(r.design), r.createdAt],
    );
    const old = await this.getLessonDesign(r, r.lessonId, r.contentVersion);
    if (!old || stable(old.design) !== stable(r.design))
      throw new ApplicationError(
        409,
        "LIGHTTICK_VERSION_CONFLICT",
        "Published lesson design is immutable.",
      );
  }
  async insertLessonIssueReport(r: LessonIssueReportRecord) {
    await this.query(
      "INSERT INTO zook_lighttick_lesson_issue_reports (app_id,user_id,report_id,lesson_id,content_version,location,kind,message,quote,status,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING",
      [r.appId, r.userId, r.reportId, r.lessonId, r.contentVersion, r.location, r.kind, r.message, r.quote, r.status, r.createdAt],
    );
    // report_id 由去重键派生：重复提交落同一主键，这里回读既有记录，创建时间不被覆盖。
    return (await this.one<LessonIssueReportRecord>(
      "SELECT * FROM zook_lighttick_lesson_issue_reports WHERE app_id=$1 AND user_id=$2 AND report_id=$3",
      [r.appId, r.userId, r.reportId],
    ))!;
  }
  async listLessonIssueReports(o: LightTickOwner, lessonId: string, contentVersion: string) {
    return this.query(
      "SELECT * FROM zook_lighttick_lesson_issue_reports WHERE app_id=$1 AND user_id=$2 AND lesson_id=$3 AND content_version=$4 ORDER BY created_at DESC, report_id COLLATE \"C\"",
      [o.appId, o.userId, lessonId, contentVersion],
    ).then(r => r.rows.map(row => mapRow<LessonIssueReportRecord>(row)));
  }
  async getLessonIssueReport(o: LightTickOwner, reportId: string) {
    return this.one<LessonIssueReportRecord>(
      "SELECT * FROM zook_lighttick_lesson_issue_reports WHERE app_id=$1 AND user_id=$2 AND report_id=$3",
      [o.appId, o.userId, reportId],
    );
  }
  async updateLessonIssueReportStatus(o: LightTickOwner, reportId: string, status: "open" | "resolved") {
    await this.query(
      "UPDATE zook_lighttick_lesson_issue_reports SET status=$4 WHERE app_id=$1 AND user_id=$2 AND report_id=$3",
      [o.appId, o.userId, reportId, status],
    );
  }
  async countLessonIssueReporters(appId: "lighttick", lessonId: string) {
    const r = await this.query(
      "SELECT count(DISTINCT user_id)::int AS count FROM zook_lighttick_lesson_issue_reports WHERE app_id=$1 AND lesson_id=$2",
      [appId, lessonId],
    );
    return Number(r.rows[0].count);
  }
  async getCourseOutcomes(o: LightTickOwner, routeId: string) {
    return this.one<CourseOutcomesRecord>(
      "SELECT * FROM zook_lighttick_course_outcomes WHERE app_id=$1 AND user_id=$2 AND route_id=$3",
      [o.appId, o.userId, routeId],
    );
  }
  async saveCourseOutcomes(row: CourseOutcomesRecord) {
    const saved = await this.one<CourseOutcomesRecord>(
      `INSERT INTO zook_lighttick_course_outcomes
         (app_id,user_id,route_id,revision,audience,prerequisites,outcomes,answers,status,created_at,updated_at,confirmed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (app_id,user_id,route_id) DO UPDATE SET
         revision=EXCLUDED.revision, audience=EXCLUDED.audience, prerequisites=EXCLUDED.prerequisites,
         outcomes=EXCLUDED.outcomes, answers=EXCLUDED.answers, status=EXCLUDED.status,
         updated_at=EXCLUDED.updated_at, confirmed_at=EXCLUDED.confirmed_at
       RETURNING *`,
      [row.appId, row.userId, row.routeId, row.revision, row.audience, row.prerequisites,
        JSON.stringify(row.outcomes), JSON.stringify(row.answers), row.status,
        row.createdAt, row.updatedAt, row.confirmedAt],
    );
    if (!saved) throw new ApplicationError(409, "LIGHTTICK_VERSION_CONFLICT", "Course outcomes were not saved.");
    return saved;
  }
  async insertCourseConcept(row: CourseConceptRecord) {
    await this.query(
      "INSERT INTO zook_lighttick_course_concept (app_id,user_id,route_id,concept_id,version,name,definition,first_lesson,objective_ids,source_lesson_id,content_version,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING",
      [row.appId, row.userId, row.routeId, row.conceptId, row.version, row.name, row.definition,
        row.firstLesson, JSON.stringify(row.objectiveIds), row.sourceLessonId, row.contentVersion, row.createdAt],
    );
  }
  async getCourseConcepts(o: LightTickOwner, routeId: string) {
    return this.query(
      "SELECT * FROM zook_lighttick_course_concept WHERE app_id=$1 AND user_id=$2 AND route_id=$3 ORDER BY first_lesson, concept_id COLLATE \"C\"",
      [o.appId, o.userId, routeId],
    ).then(r => r.rows.map(row => mapRow<CourseConceptRecord>(row)));
  }
  async insertLessonItems(rows: LessonItemRecord[]) {
    for (const r of rows) {
      await this.query(
        "INSERT INTO zook_lighttick_lesson_item (app_id,user_id,lesson_id,content_version,item_id,kind,objective_id,minutes,payload,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING",
        [r.appId, r.userId, r.lessonId, r.contentVersion, r.itemId, r.kind, r.objectiveId,
          r.minutes, JSON.stringify(r.payload), r.createdAt],
      );
    }
  }
  async listLessonItems(o: LightTickOwner, lessonId: string, contentVersion: string) {
    return this.query(
      "SELECT * FROM zook_lighttick_lesson_item WHERE app_id=$1 AND user_id=$2 AND lesson_id=$3 AND content_version=$4 ORDER BY item_id COLLATE \"C\"",
      [o.appId, o.userId, lessonId, contentVersion],
    ).then(r => r.rows.map(row => mapRow<LessonItemRecord>(row)));
  }
  async getConceptState(o: LightTickOwner, routeId: string, conceptId: string) {
    return this.one<ConceptStateRecord>(
      "SELECT * FROM zook_lighttick_concept_state WHERE app_id=$1 AND user_id=$2 AND route_id=$3 AND concept_id=$4",
      [o.appId, o.userId, routeId, conceptId],
    );
  }
  async saveConceptState(row: ConceptStateRecord) {
    await this.query(
      `INSERT INTO zook_lighttick_concept_state
         (app_id,user_id,route_id,concept_id,level,independence,last_result,last_practiced_at,exposure_count,next_review_at,interval_step,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (app_id,user_id,route_id,concept_id) DO UPDATE SET
         level=EXCLUDED.level, independence=EXCLUDED.independence, last_result=EXCLUDED.last_result,
         last_practiced_at=EXCLUDED.last_practiced_at, exposure_count=EXCLUDED.exposure_count,
         next_review_at=EXCLUDED.next_review_at, interval_step=EXCLUDED.interval_step, updated_at=EXCLUDED.updated_at`,
      [row.appId, row.userId, row.routeId, row.conceptId, row.level, row.independence, row.lastResult,
        row.lastPracticedAt, row.exposureCount, row.nextReviewAt, row.intervalStep, row.updatedAt],
    );
  }
  async getConceptStates(o: LightTickOwner, routeId: string) {
    return this.query(
      "SELECT * FROM zook_lighttick_concept_state WHERE app_id=$1 AND user_id=$2 AND route_id=$3",
      [o.appId, o.userId, routeId],
    ).then(r => r.rows.map(row => mapRow<ConceptStateRecord>(row)));
  }
  async saveReviewQueue(row: ReviewQueueRecord) {
    await this.query(
      `INSERT INTO zook_lighttick_review_queue
         (app_id,user_id,route_id,concept_id,due_on,source_lesson,source_content_version,reason,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (app_id,user_id,route_id,concept_id) DO UPDATE SET
         due_on=EXCLUDED.due_on, source_lesson=EXCLUDED.source_lesson,
         source_content_version=EXCLUDED.source_content_version, reason=EXCLUDED.reason, updated_at=EXCLUDED.updated_at`,
      [row.appId, row.userId, row.routeId, row.conceptId, row.dueOn, row.sourceLesson,
        row.sourceContentVersion, row.reason, row.updatedAt],
    );
  }
  async listReviewQueue(o: LightTickOwner, routeId: string) {
    return this.query(
      "SELECT * FROM zook_lighttick_review_queue WHERE app_id=$1 AND user_id=$2 AND route_id=$3 ORDER BY due_on, concept_id COLLATE \"C\"",
      [o.appId, o.userId, routeId],
    ).then(r => r.rows.map(row => mapRow<ReviewQueueRecord>(row)));
  }
  async getNativePrivateState(o: LightTickOwner, id: string, v: string) {
    return this.one<NativePrivateState>(
      "SELECT * FROM zook_lighttick_native_learning_private WHERE app_id=$1 AND user_id=$2 AND lesson_id=$3 AND content_version=$4",
      [o.appId, o.userId, id, v],
    );
  }
  async listCompletedLessons(o: LightTickOwner, startsOn: string, endsOn: string, limit: number) {
    const r = await this.query(
      "SELECT lesson_id,content_version,completed_at FROM zook_lighttick_native_learning_private WHERE app_id=$1 AND user_id=$2 AND completed=TRUE AND completed_at IS NOT NULL AND completed_at::date>=$3::date AND completed_at::date<=$4::date ORDER BY completed_at DESC, lesson_id COLLATE \"C\" LIMIT $5",
      [o.appId, o.userId, startsOn, endsOn, limit],
    );
    return r.rows.map((row) => mapRow<CompletedLessonEntry>(row));
  }
  async saveNativePrivateState(r: NativePrivateState, base: number) {
    await this.put(
      `INSERT INTO zook_lighttick_native_learning_private SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15 WHERE $16=0 OR EXISTS(SELECT 1 FROM zook_lighttick_native_learning_private WHERE app_id=$1 AND user_id=$2 AND lesson_id=$3 AND content_version=$4 AND revision=$16) ON CONFLICT(app_id,user_id,lesson_id,content_version) DO UPDATE SET revision=$5,notes_revision=$6,position_revision=$7,completion_revision=$8,notes=$9,answers=$10::jsonb,position=$11,completed=$12,completed_at=$13,updated_at=$14,draft_version=$15 WHERE zook_lighttick_native_learning_private.revision=$16`,
      [
        r.appId,
        r.userId,
        r.lessonId,
        r.contentVersion,
        r.revision,
        r.notesRevision,
        r.positionRevision,
        r.completionRevision,
        r.notes,
        JSON.stringify(r.answers),
        r.position,
        r.completed,
        r.completedAt,
        r.updatedAt,
        r.draftVersion ?? r.contentVersion,
        base,
      ],
    );
  }
  async appendLearningHistory(r: LearningHistoryEntry) {
    await this.query(
      "INSERT INTO zook_lighttick_native_learning_history VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)",
      [
        r.appId,
        r.userId,
        r.id,
        r.lessonId,
        r.contentVersion,
        r.component,
        r.revision,
        JSON.stringify(r.state),
        r.createdAt,
      ],
    );
  }
  async listLearningHistory(
    o: LightTickOwner,
    id: string,
    v: string,
    before: string,
    limit: number,
  ) {
    const r = await this.query(
      "SELECT * FROM zook_lighttick_native_learning_history WHERE app_id=$1 AND user_id=$2 AND lesson_id=$3 AND content_version=$4 AND ($5='' OR revision<NULLIF($5,'')::int) ORDER BY revision DESC LIMIT $6",
      [o.appId, o.userId, id, v, before, limit],
    );
    return r.rows.map((row) => mapRow<LearningHistoryEntry>(row));
  }
  async listLearningModules(o: LightTickOwner) {
    const r = await this.query(
      "SELECT * FROM zook_lighttick_learning_modules WHERE app_id=$1 AND user_id=$2 ORDER BY id COLLATE \"C\"",
      [o.appId, o.userId],
    );
    return r.rows.map((row) => mapRow<LearningModule>(row));
  }
  async getLearningModule(o: LightTickOwner, id: string) {
    return this.one<LearningModule>(
      "SELECT * FROM zook_lighttick_learning_modules WHERE app_id=$1 AND user_id=$2 AND id=$3",
      [o.appId, o.userId, id],
    );
  }
  async saveLearningModule(r: LearningModule, base: number) {
    await this.put(
      `INSERT INTO zook_lighttick_learning_modules(
        app_id,user_id,id,title,description,enabled,source_type,source_url,source_path,
        owner_id,is_public,subscriber_count,last_synced_at,sync_status,storage_used,source_config,storage_config,
        revision,created_at,updated_at
      ) SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20
      WHERE $21=0 OR EXISTS(
        SELECT 1 FROM zook_lighttick_learning_modules
        WHERE app_id=$1 AND user_id=$2 AND id=$3 AND revision=$21
      )
      ON CONFLICT(app_id,user_id,id) DO UPDATE SET
        title=$4,description=$5,enabled=$6,source_type=$7,source_url=$8,source_path=$9,
        owner_id=$10,is_public=$11,subscriber_count=$12,last_synced_at=$13,sync_status=$14,storage_used=$15,source_config=$16,storage_config=$17,
        revision=$18,updated_at=$20
      WHERE zook_lighttick_learning_modules.revision=$21`,
      [
        r.appId,
        r.userId,
        r.id,
        r.title,
        r.description,
        r.enabled,
        r.sourceType,
        r.sourceUrl,
        r.sourcePath,
        r.ownerId || null,
        r.isPublic || false,
        r.subscriberCount || 0,
        r.lastSyncedAt || null,
        r.syncStatus || "idle",
        r.storageUsed || 0,
        r.sourceConfig ? JSON.stringify(r.sourceConfig) : null,
        r.storageConfig ? JSON.stringify(r.storageConfig) : null,
        r.revision,
        r.createdAt,
        r.updatedAt,
        base,
      ],
    );
  }
  async listLearningModuleTemplates() {
    const r = await this.query(
      "SELECT * FROM zook_lighttick_learning_module_templates ORDER BY display_order, id",
      [],
    );
    return r.rows.map((row) => mapRow<LearningModuleTemplate>(row));
  }

  // 新增：用户订阅管理
  async getUserSubscription(o: LightTickOwner) {
    return this.one<UserSubscription>(
      "SELECT * FROM zook_lighttick_user_subscriptions WHERE app_id=$1 AND user_id=$2",
      [o.appId, o.userId],
    );
  }

  async saveUserSubscription(r: UserSubscription) {
    await this.query(
      `INSERT INTO zook_lighttick_user_subscriptions(
        app_id, user_id, plan_id, status,
        current_period_start, current_period_end, cancel_at_period_end,
        payment_method_type, payment_method_last4,
        created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      ON CONFLICT(app_id, user_id) DO UPDATE SET
        plan_id=$3, status=$4,
        current_period_start=$5, current_period_end=$6, cancel_at_period_end=$7,
        payment_method_type=$8, payment_method_last4=$9,
        updated_at=$11`,
      [
        "lighttick",
        r.userId,
        r.planId,
        r.status,
        r.currentPeriodStart,
        r.currentPeriodEnd,
        r.cancelAtPeriodEnd,
        r.paymentMethod?.type || null,
        r.paymentMethod?.last4 || null,
        r.createdAt,
        r.updatedAt,
      ],
    );
  }

  // 新增：存储使用统计
  async getStorageUsage(o: LightTickOwner): Promise<StorageUsage> {
    const totalR = await this.query(
      "SELECT COALESCE(SUM(storage_used), 0)::bigint AS total_used FROM zook_lighttick_learning_modules WHERE app_id=$1 AND user_id=$2",
      [o.appId, o.userId],
    );

    const modulesR = await this.query(
      "SELECT COUNT(*)::int AS count, COALESCE(SUM(storage_used), 0)::bigint AS size FROM zook_lighttick_learning_modules WHERE app_id=$1 AND user_id=$2",
      [o.appId, o.userId],
    );

    const lessonsR = await this.query(
      "SELECT COUNT(*)::int AS count, 0::bigint AS size FROM zook_lighttick_native_lessons WHERE app_id=$1 AND user_id=$2",
      [o.appId, o.userId],
    );

    const docsR = await this.query(
      "SELECT COUNT(*)::int AS count, COALESCE(SUM(size), 0)::bigint AS size FROM zook_lighttick_content_documents WHERE app_id=$1 AND user_id=$2",
      [o.appId, o.userId],
    );

    const topModulesR = await this.query(
      "SELECT id, title, storage_used AS size FROM zook_lighttick_learning_modules WHERE app_id=$1 AND user_id=$2 ORDER BY storage_used DESC LIMIT 5",
      [o.appId, o.userId],
    );

    const totalUsed = Number(totalR.rows[0]?.total_used || 0);
    // 默认免费套餐 500MB
    const totalLimit = 500 * 1024 * 1024;

    return {
      userId: o.userId,
      totalUsed,
      totalLimit,
      percentage: Math.round((totalUsed / totalLimit) * 100),
      breakdown: {
        modules: {
          count: Number(modulesR.rows[0]?.count || 0),
          size: Number(modulesR.rows[0]?.size || 0),
        },
        lessons: {
          count: Number(lessonsR.rows[0]?.count || 0),
          size: Number(lessonsR.rows[0]?.size || 0),
        },
        attachments: {
          count: Number(docsR.rows[0]?.count || 0),
          size: Number(docsR.rows[0]?.size || 0),
        },
        versions: { count: 0, size: 0 },
      },
      topModules: topModulesR.rows.map((row) => ({
        moduleId: String(row.id),
        title: String(row.title),
        size: Number(row.size),
      })),
      updatedAt: new Date().toISOString(),
    };
  }

  // 新增：存储配置管理
  async getUserStorage(o: LightTickOwner, id: string) {
    return this.one<UserStorageConfig>(
      "SELECT config FROM zook_lighttick_user_storage WHERE id=$1 AND app_id=$2 AND user_id=$3",
      [id, o.appId, o.userId],
    );
  }

  async listUserStorage(o: LightTickOwner): Promise<UserStorageConfig[]> {
    const r = await this.query(
      "SELECT config FROM zook_lighttick_user_storage WHERE app_id=$1 AND user_id=$2 ORDER BY is_default DESC, created_at DESC",
      [o.appId, o.userId],
    );
    return r.rows.map((row) => mapRow<UserStorageConfig>(row));
  }

  async saveUserStorage(r: UserStorageConfig) {
    await this.query(
      `INSERT INTO zook_lighttick_user_storage(
        app_id, user_id, storage_type, config, is_default, status
      ) VALUES ('lighttick', $1, $2, $3, $4, 'active')
      ON CONFLICT(app_id, user_id, storage_type) DO UPDATE SET
        config=$3, is_default=$4, updated_at=NOW()`,
      [
        r.userId,
        r.type,
        JSON.stringify(r),
        r.isDefault || false,
      ],
    );
  }

  async deleteUserStorage(o: LightTickOwner, id: string) {
    await this.query(
      "DELETE FROM zook_lighttick_user_storage WHERE id=$1 AND app_id=$2 AND user_id=$3",
      [id, o.appId, o.userId],
    );
  }
}
