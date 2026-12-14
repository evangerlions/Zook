import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import {
  LightTickAgreementCommandSchema,
  LightTickAgreementCorrectionCommandSchema,
  LightTickAgreementRetractionCommandSchema,
} from '../generated/openapi/public-contracts.generated.ts';
import { ApplicationError } from '../shared/errors.ts';
import type { HttpRequest } from '../shared/types.ts';
import type { LightTickOwner } from '../modules/lighttick/lighttick.types.ts';
import type { LightTickRepository } from '../modules/lighttick/lighttick.repository.ts';
import { GoalAgreementsService } from '../modules/lighttick/goal-context/goal-agreements.service.ts';
import { continuationGoalData } from './lighttick-continuation-routes.ts';

const ajv = new Ajv2020({ strict: false, allErrors: true });
(addFormats as unknown as FormatsPlugin)(ajv);
const validateCreate = ajv.compile(LightTickAgreementCommandSchema);
const validateCorrection = ajv.compile(LightTickAgreementCorrectionCommandSchema);
const validateRetraction = ajv.compile(LightTickAgreementRetractionCommandSchema);

const windowDate = /^\d{4}-\d{2}-\d{2}$/;

export async function handleGoalAgreementRequest(repository: LightTickRepository, owner: LightTickOwner,
  request: HttpRequest, assertActive: () => Promise<void>, clock = () => new Date()) {
  const match = /^\/api\/v1\/lighttick\/goals\/([a-zA-Z0-9_-]{1,128})\/agreements(?:\/([a-zA-Z0-9_-]{8,128})\/(correction|retraction))?$/.exec(request.path);
  if (!match) return undefined;
  const service = new GoalAgreementsService(repository, clock, assertActive);
  const goalId = match[1];
  if (request.method === 'GET' && !match[2]) {
    const start = request.query?.period_start, end = request.query?.period_end;
    let window: { start: string; end: string } | undefined;
    if (start !== undefined || end !== undefined) {
      if (typeof start !== 'string' || typeof end !== 'string' || !windowDate.test(start) || !windowDate.test(end) || end < start)
        throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'Provide a valid window with period_start and period_end.');
      window = { start, end };
    }
    return await service.list(owner, goalId, window);
  }
  if (request.method === 'POST') {
    const key = request.headers['idempotency-key'] ?? request.headers['Idempotency-Key'] ?? '';
    if (process.env.LIGHTTICK_NATIVE_CONTINUATION_ENABLED === '0' && !await repository.getOperation(owner, key))
      throw new ApplicationError(503, 'LIGHTTICK_APP_DISABLED', 'New continuation writes are unavailable; saved history and accepted requests remain available.');
    const body = (request.body ?? {}) as Record<string, unknown>;
    let result: { goal: Parameters<typeof continuationGoalData>[0]; agreement: unknown };
    if (match[2] === undefined) {
      if (!validateCreate(body)) invalidCommand();
      result = await service.confirm(owner, goalId, key, body);
    } else if (match[3] === 'correction') {
      if (!validateCorrection(body)) invalidCommand();
      result = await service.correct(owner, goalId, key, { ...body, id: match[2] });
    } else {
      if (!validateRetraction(body)) invalidCommand();
      result = await service.retract(owner, goalId, key, { ...body, id: match[2] });
    }
    return { goal: continuationGoalData(result.goal), agreement: result.agreement };
  }
  throw new ApplicationError(404, 'LIGHTTICK_RESOURCE_NOT_FOUND', 'Agreement route was not found.');
}

function invalidCommand(): never {
  throw new ApplicationError(422, 'LIGHTTICK_PLAN_CONSTRAINT_FAILED', 'Review the agreement statement, source, date window, and versions.');
}
