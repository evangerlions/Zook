import type { HouseholdFinanceStore, HouseholdWorkspace } from "../../../modules/lighttick/household-finance/household-finance.types.ts";
import type { LightTickOwner } from "../../../modules/lighttick/lighttick.types.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import type { QueryClient } from "./postgres-lighttick-owner-transaction.ts";

export class PostgresLightTickHouseholdFinanceStore implements HouseholdFinanceStore {
  constructor(readonly query: QueryClient["query"]) {}

  async get(owner: LightTickOwner) {
    const result = await this.query("SELECT payload FROM zook_lighttick_household_finance WHERE app_id=$1 AND user_id=$2",
      [owner.appId, owner.userId]);
    return result.rows[0]?.payload as HouseholdWorkspace | undefined;
  }

  async save(owner: LightTickOwner, workspace: HouseholdWorkspace, previousRevision: number) {
    const params = [owner.appId, owner.userId, workspace.revision, JSON.stringify(workspace)];
    const result = previousRevision === 0
      ? await this.query(`INSERT INTO zook_lighttick_household_finance(app_id,user_id,revision,payload)
        VALUES($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING RETURNING revision`, params)
      : await this.query(`UPDATE zook_lighttick_household_finance SET revision=$3,payload=$4::jsonb
        WHERE app_id=$1 AND user_id=$2 AND revision=$5 RETURNING revision`, [...params, previousRevision]);
    if (result.rows.length !== 1) throw new ApplicationError(409, "LIGHTTICK_VERSION_CONFLICT", "家庭理财资料已更新。");
  }
}
