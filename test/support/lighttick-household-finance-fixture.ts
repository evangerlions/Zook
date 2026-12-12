import assert from "node:assert/strict";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import type { HouseholdFinanceService } from "../../src/modules/lighttick/household-finance/household-finance.service.ts";
import type { HttpResponse } from "../../src/shared/types.ts";
import { createApplication, type CreateApplicationOptions } from "./create-test-application.ts";

export const HOUSEHOLD_PATH = "household-finance";
export const ALICE = "user_alice";
export const BOB = "user_bob";
export const JANUARY_START = "2026-01-02";

export function ok<T>(response: HttpResponse<T>): T {
  assert.equal(response.statusCode, 200, JSON.stringify(response.body));
  return response.body.data;
}

export async function householdFixture(options: CreateApplicationOptions = {}) {
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  for (const userId of [ALICE, BOB]) {
    seed.appUsers.push({
      id: `household-test-${userId}`,
      appId: "lighttick",
      userId,
      status: "ACTIVE",
      accountRegion: "UNKNOWN",
      joinedAt: "2026-01-01T00:00:00.000Z",
    });
  }
  const runtime = await createApplication({
    lighttickEnabled: true,
    queueBackend: "memory",
    seed,
    ...options,
  });
  const tokens = new Map([ALICE, BOB].map(userId => [
    userId,
    runtime.services.tokenService.issueAccessToken(userId, "lighttick"),
  ]));

  function request<T = unknown>(userId: string, resource: string, input: {
    method?: string;
    body?: unknown;
    key?: string;
    query?: Record<string, string>;
    token?: string;
  } = {}) {
    return runtime.app.handle({
      path: `/api/v1/lighttick/${resource}`,
      method: input.method ?? "GET",
      headers: {
        "x-app-id": "lighttick",
        authorization: `Bearer ${input.token ?? tokens.get(userId)}`,
        "idempotency-key": input.key,
      },
      body: input.body,
      query: input.query,
    }) as Promise<HttpResponse<T>>;
  }

  return {
    runtime,
    request,
    renewToken: (userId: string) => tokens.set(userId, runtime.services.tokenService.issueAccessToken(userId, "lighttick")),
    read: (userId = ALICE, query: Record<string, string> = { date: JANUARY_START }) => request<
      Awaited<ReturnType<HouseholdFinanceService["read"]>>
    >(userId, HOUSEHOLD_PATH, { query }),
    exportData: (userId = ALICE) => request<Awaited<ReturnType<HouseholdFinanceService["export"]>>>(userId, `${HOUSEHOLD_PATH}/export`),
    setScope: (runtimeScope: "core" | "full") => runtime.services.appConfigService.setValue(
      "lighttick",
      "admin.delivery_config",
      JSON.stringify({ enabled: true, settings: { runtimeScope } }),
    ),
    command: (userId: string, base_revision: number, kind: string, data: Record<string, unknown>, key?: string) => request<
      Awaited<ReturnType<HouseholdFinanceService["command"]>>
    >(
      userId,
      `${HOUSEHOLD_PATH}/commands`,
      { method: "POST", key, body: { base_revision, kind, data } },
    ),
    deleteMember: async (userId: string) => {
      const proof = await runtime.services.authService.issueReauthenticationProof("lighttick", userId, "Password1234");
      return request(userId, "me/account", {
        method: "DELETE",
        body: { confirmation: "DELETE", reauthentication_token: proof.token },
      });
    },
  };
}
