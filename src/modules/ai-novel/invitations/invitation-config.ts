import { CREDIT_MICROS, LOCAL_CREDIT_QUOTAS } from "../credits/ai-novel-credits-model.ts";
import { badRequest } from "../../../shared/errors.ts";

export interface InvitationMilestone { tasks: number; points: number }
export interface InvitationConfig {
  enabled: boolean;
  redeemCooldownSeconds: number;
  eligibleFrom?: string;
  newUserPoints: number;
  inviterRedeemPoints: number;
  inviterChapterPoints: number;
  milestones: InvitationMilestone[];
}

const defaults: InvitationConfig = {
  enabled: false,
  redeemCooldownSeconds: 5,
  newUserPoints: 200,
  inviterRedeemPoints: 200,
  inviterChapterPoints: 400,
  milestones: [[5, 500], [10, 1000], [20, 3000], [30, 5000], [50, 15000], [100, 50000]].map(([tasks, points]) => ({ tasks, points })),
};

function invalid(): never {
  return badRequest("INVITATION_CONFIG_INVALID", "Invitation rules are invalid.");
}

function positive(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) invalid();
  return value;
}

export function rewardPoints(value: unknown): number {
  const points = positive(value);
  if ((BigInt(points) + BigInt(LOCAL_CREDIT_QUOTAS.pro)) * CREDIT_MICROS > BigInt(Number.MAX_SAFE_INTEGER)) invalid();
  return points;
}

export function parseInvitationConfig(rawJson?: string): InvitationConfig {
  const root = rawJson ? JSON.parse(rawJson) : {};
  const raw = root?.invitations;
  if (raw === undefined) return defaults;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) invalid();
  const enabled = raw.enabled ?? false;
  const eligibleFrom = raw.eligibleFrom;
  if (typeof enabled !== "boolean" || (eligibleFrom !== undefined &&
      (typeof eligibleFrom !== "string" || !Number.isFinite(Date.parse(eligibleFrom)))) ||
      (enabled && !eligibleFrom)) invalid();
  const configured = raw.milestones ?? defaults.milestones;
  if (!Array.isArray(configured) || (enabled && !configured.length)) invalid();
  const milestones: InvitationMilestone[] = configured.map(item => {
    if (!item || typeof item !== "object") invalid();
    return { tasks: positive(item.tasks), points: rewardPoints(item.points) };
  }).sort((left, right) => left.tasks - right.tasks);
  if (new Set(milestones.map(item => item.tasks)).size !== milestones.length) invalid();
  return {
    enabled, eligibleFrom, milestones,
    redeemCooldownSeconds: positive(raw.redeemCooldownSeconds ?? defaults.redeemCooldownSeconds),
    newUserPoints: rewardPoints(raw.newUserPoints ?? defaults.newUserPoints),
    inviterRedeemPoints: rewardPoints(raw.inviterRedeemPoints ?? defaults.inviterRedeemPoints),
    inviterChapterPoints: rewardPoints(raw.inviterChapterPoints ?? defaults.inviterChapterPoints),
  };
}
