import type {
  CaseCatalogStore, CaseEnrollment, CaseKind, CaseRow, CaseSnapshot,
} from "../../../modules/lighttick/cases/case-catalog.types.ts";
import type { LightTickOwner } from "../../../modules/lighttick/lighttick.types.ts";
import { ApplicationError } from "../../../shared/errors.ts";

type Query = (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

export class PostgresLightTickCaseStore implements CaseCatalogStore {
  constructor(private readonly query: Query) {}

  async get(id: string, lock = false) {
    const { rows } = await this.query(
      "SELECT payload FROM zook_lighttick_cases WHERE id=$1" + (lock ? " FOR UPDATE" : ""), [id]);
    return rows[0]?.payload as CaseRow | undefined;
  }

  async own(owner: LightTickOwner, after: string, limit: number) {
    const { rows } = await this.query(`SELECT payload FROM zook_lighttick_cases
      WHERE app_id=$1 AND user_id=$2 AND ($3='' OR id<$3) ORDER BY id DESC LIMIT $4`,
    [owner.appId, owner.userId, after, limit]);
    return rows.map(row => row.payload as CaseRow);
  }

  async list(kind: CaseKind | undefined, query: string, after: string, limit: number) {
    const { rows } = await this.query(`SELECT versions.snapshot FROM zook_lighttick_cases cases
      JOIN zook_lighttick_case_versions versions ON versions.case_id=cases.id
        AND versions.version=(cases.payload#>>'{published,version}')::integer
      WHERE cases.payload#>>'{published,visibility}'='discoverable'
        AND ($1::text IS NULL OR versions.snapshot#>>'{content,kind}'=$1)
        AND ($2='' OR strpos(lower(concat_ws(' ',versions.snapshot->>'title',versions.snapshot->>'description',versions.snapshot->>'level')),lower($2))>0)
        AND ($3='' OR cases.id<$3) ORDER BY cases.id DESC LIMIT $4`,
    [kind ?? null, query, after, limit]);
    return rows.map(row => row.snapshot as CaseSnapshot);
  }

  async pending(after: string, limit: number) {
    const { rows } = await this.query(`SELECT versions.snapshot FROM zook_lighttick_cases cases
      JOIN zook_lighttick_case_versions versions ON versions.case_id=cases.id
        AND versions.version=(cases.payload->>'pending')::integer
      WHERE ($1='' OR cases.id<$1) ORDER BY cases.id DESC LIMIT $2`, [after, limit]);
    return rows.map(row => row.snapshot as CaseSnapshot);
  }

  async published(after: string, limit: number) {
    const { rows } = await this.query(`SELECT versions.snapshot FROM zook_lighttick_cases cases
      JOIN zook_lighttick_case_versions versions ON versions.case_id=cases.id
        AND versions.version=(cases.payload#>>'{published,version}')::integer
      WHERE ($1='' OR cases.id<$1) ORDER BY cases.id DESC LIMIT $2`, [after, limit]);
    return rows.map(row => row.snapshot as CaseSnapshot);
  }

  async save(row: CaseRow, base: number) {
    const values = [row.id, row.appId, row.userId, row.revision, JSON.stringify(row)];
    const result = base === 0 ? await this.query(`INSERT INTO zook_lighttick_cases(id,app_id,user_id,revision,payload)
      VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT DO NOTHING RETURNING id`, values) :
      await this.query(`UPDATE zook_lighttick_cases SET revision=$4,payload=$5::jsonb
        WHERE id=$1 AND app_id=$2 AND user_id=$3 AND revision=$6 RETURNING id`, [...values, base]);
    if (!result.rows.length) throw new ApplicationError(409, "LIGHTTICK_VERSION_CONFLICT", "The case changed. Review the current version.");
  }

  async addSnapshot(snapshot: CaseSnapshot) {
    await this.query("INSERT INTO zook_lighttick_case_versions(case_id,version,snapshot) VALUES($1,$2,$3::jsonb)",
      [snapshot.id, snapshot.version, JSON.stringify(snapshot)]);
  }

  async snapshot(id: string, version: number) {
    const { rows } = await this.query("SELECT snapshot FROM zook_lighttick_case_versions WHERE case_id=$1 AND version=$2", [id, version]);
    return rows[0]?.snapshot as CaseSnapshot | undefined;
  }

  async enrollment(owner: LightTickOwner, id: string) {
    const { rows } = await this.query(`SELECT payload FROM zook_lighttick_case_enrollments
      WHERE app_id=$1 AND user_id=$2 AND id=$3`, [owner.appId, owner.userId, id]);
    return rows[0]?.payload as CaseEnrollment | undefined;
  }

  async enrollments(owner: LightTickOwner, after: string, limit: number) {
    const { rows } = await this.query(`SELECT payload FROM zook_lighttick_case_enrollments
      WHERE app_id=$1 AND user_id=$2 AND ($3='' OR id<$3) ORDER BY id DESC LIMIT $4`,
    [owner.appId, owner.userId, after, limit]);
    return rows.map(row => row.payload as CaseEnrollment);
  }

  async enroll(row: CaseEnrollment) {
    const { rows } = await this.query(`INSERT INTO zook_lighttick_case_enrollments(id,app_id,user_id,case_id,case_version,payload)
      VALUES($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT (app_id,user_id,case_id,case_version)
      DO UPDATE SET payload=zook_lighttick_case_enrollments.payload RETURNING payload`,
    [row.id, row.appId, row.userId, row.caseId, row.caseVersion, JSON.stringify(row)]);
    return rows[0]!.payload as CaseEnrollment;
  }

  async saveEnrollment(row: CaseEnrollment) {
    await this.query(`UPDATE zook_lighttick_case_enrollments SET payload=$4::jsonb
      WHERE app_id=$1 AND user_id=$2 AND id=$3`, [row.appId, row.userId, row.id, JSON.stringify(row)]);
  }
}
