import type { HouseholdFinanceStore, HouseholdWorkspace } from "../modules/lighttick/household-finance/household-finance.types.ts";
import type { LightTickOwner } from "../modules/lighttick/lighttick.types.ts";
import { ApplicationError } from "../shared/errors.ts";

const ownerKey = (owner: LightTickOwner) => JSON.stringify([owner.appId, owner.userId]);

export class InMemoryLightTickHouseholdFinanceStore implements HouseholdFinanceStore {
  private rows = new Map<string, HouseholdWorkspace>();

  async get(owner: LightTickOwner) {
    return structuredClone(this.rows.get(ownerKey(owner)));
  }

  async save(owner: LightTickOwner, workspace: HouseholdWorkspace, previousRevision: number) {
    const key = ownerKey(owner);
    if ((this.rows.get(key)?.revision ?? 0) !== previousRevision)
      throw new ApplicationError(409, "LIGHTTICK_VERSION_CONFLICT", "家庭理财资料已更新。");
    this.rows.set(key, structuredClone(workspace));
  }

  snapshot() {
    return structuredClone([...this.rows]);
  }

  restore(rows: ReturnType<InMemoryLightTickHouseholdFinanceStore["snapshot"]>) {
    this.rows = new Map(rows);
  }

  deleteOwner(owner: LightTickOwner) {
    this.rows.delete(ownerKey(owner));
  }
}
