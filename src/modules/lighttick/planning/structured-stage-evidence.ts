import { ApplicationError } from "../../../shared/errors.ts";
import { sha256 } from "../../../shared/utils.ts";
import type { LightTickRecord } from "../lighttick-record.service.ts";
import type { LightTickRepository } from "../lighttick.repository.ts";
import type { LightTickGoalRow, LightTickOwner } from "../lighttick.types.ts";
import type { GoalRoadmapStage } from "./goal-roadmap.ts";
import type { StageOutcomeEvidenceHistory, StageOutcomeValue, StructuredStageEvidence } from "./stage-outcome-evidence-store.ts";

interface StageEvidenceLinkRequest {
  role: StructuredStageEvidence["role"];
  criterion_revision: string;
  source: { record_id: string; version: number };
}

export function canWriteStageEvidence(goal: LightTickGoalRow) {
  return ["draft", "active", "recovering"].includes(goal.status);
}

export function criterionRevision(stage: Pick<GoalRoadmapStage, "id" | "outcome_criteria">) {
  return sha256(JSON.stringify([stage.id, stage.outcome_criteria]));
}

function invalidLink(): never {
  throw new ApplicationError(400, "REQ_FIELD_INVALID", "Choose the stage criterion and an exact record version.");
}

export function parseStageEvidenceLink(input: unknown): StageEvidenceLinkRequest | undefined {
  if (input === undefined) return;
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalidLink();
  const { role, criterion_revision, source, ...extra } = input as Record<string, unknown>;
  if (Object.keys(extra).length || (role !== "baseline" && role !== "result") || typeof criterion_revision !== "string" ||
      !/^[a-f0-9]{64}$/.test(criterion_revision) || !source || typeof source !== "object" || Array.isArray(source)) return invalidLink();
  const { record_id, version, ...sourceExtra } = source as Record<string, unknown>;
  if (Object.keys(sourceExtra).length || typeof record_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(record_id) ||
      typeof version !== "number" || !Number.isSafeInteger(version) || version < 1 || version > 2147483647) return invalidLink();
  return { role, criterion_revision, source: { record_id, version } };
}

export async function resolveStageEvidenceLink(repository: LightTickRepository, owner: LightTickOwner, goal: LightTickGoalRow,
  stage: GoalRoadmapStage, link: StageEvidenceLinkRequest | undefined, prior?: StageOutcomeEvidenceHistory) {
  if (!link) return prior?.structure;
  const previous = prior?.structure;
  const revision = previous?.criterionRevision ?? criterionRevision(stage);
  if (link.criterion_revision !== revision || (previous && link.role !== previous.role) ||
      (prior && !previous && link.role === "baseline")) {
    throw new ApplicationError(409, "LIGHTTICK_VERSION_CONFLICT", "Review the criterion and evidence role before saving.");
  }
  const { record_id: recordId, version: recordVersion } = link.source;
  if (!await repository.getRecordVersion(owner, recordId, recordVersion))
    throw new ApplicationError(422, "LIGHTTICK_OUTCOME_SOURCE_INVALID", "Choose a record version available to this account.");
  if (link.role === "baseline" && !previous) {
    const rows = await repository.stageOutcomeEvidence.list(owner, goal.id, { stageId: stage.id });
    if (rows.some(row => row.isCurrent && row.structure?.role === "baseline" && row.structure.criterionRevision === revision))
      throw new ApplicationError(409, "LIGHTTICK_VERSION_CONFLICT", "This criterion already has a baseline. Correct the current baseline to replace it.");
  }
  return {
    role: link.role, criterionRevision: revision, criterionText: previous?.criterionText ?? stage.outcome_criteria,
    recordId, recordVersion,
  } satisfies StructuredStageEvidence;
}

export function stageEvidenceLinkData(structure: StructuredStageEvidence) {
  return { role: structure.role, criterion_revision: structure.criterionRevision, criterion_text: structure.criterionText,
    source: { record_id: structure.recordId, version: structure.recordVersion } };
}

export function stageEvidenceRecordChoice(record: LightTickRecord) {
  const excerpt = record.raw_text.trim().replace(/\s+/g, " ").slice(0, 120);
  return { record_id: record.id, version: record.version, record_date: record.record_date, excerpt };
}

export function describeStageEvidence(item: StageOutcomeValue): string {
  if (item.kind !== "number") return item.value.value;
  const condition = item.value.comparable_condition;
  return [`${item.value.value} ${item.value.unit}`, condition].filter(Boolean).join(" · ");
}

export async function readStructuredStageEvidence(repository: LightTickRepository, owner: LightTickOwner, goal: LightTickGoalRow,
  stage: GoalRoadmapStage, rows: StageOutcomeEvidenceHistory[]) {
  const revision = criterionRevision(stage);
  const recordVersions = new Map<string, Promise<LightTickRecord | undefined>>();
  const items = await Promise.all(rows.flatMap(row => {
    const structure = row.structure;
    if (!structure) return [];
    return [(async () => {
      const key = `${structure.recordId}:${structure.recordVersion}`;
      let lookup = recordVersions.get(key);
      if (!lookup) {
        lookup = repository.getRecordVersion(owner, structure.recordId, structure.recordVersion);
        recordVersions.set(key, lookup);
      }
      const record = await lookup;
      const link = stageEvidenceLinkData(structure);
      const source = record ? { ...stageEvidenceRecordChoice(record), available: true } : { ...link.source, available: false };
      return { ...link, source, id: row.id, version: row.version, metric: row.metric,
        kind: row.kind, summary: describeStageEvidence(row), occurred_on: row.occurredOn,
        ...(row.kind === "number" ? { numeric_value: row.value.value, unit: row.value.unit,
          ...(row.value.comparable_condition ? { comparable_condition: row.value.comparable_condition } : {}) } : {}),
        is_current: row.isCurrent, ...(row.correctedFrom ? { corrected_from: row.correctedFrom } : {}) };
    })()];
  }));
  const attached = items.filter(item => item.role === "result" && item.is_current &&
    item.criterion_revision === revision && item.source.available).length;
  const confirmed = stage.outcome?.state === "achieved";
  return {
    criterion_revision: revision, goal_ended: ["completed", "archived"].includes(goal.status), outcome_confirmed: confirmed,
    evidence_attached: attached > 0, pending_verification: !(confirmed && attached > 0), attached_result_count: attached,
    writable: canWriteStageEvidence(goal), items,
  };
}
