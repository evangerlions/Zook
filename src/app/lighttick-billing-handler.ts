import type { LightTickRuntime } from "../modules/lighttick/lighttick-runtime.ts";
import type { LightTickOwner } from "../modules/lighttick/lighttick.types.ts";
import type { BackendRouteContext } from "./backend-route-context.ts";
import type { HttpRequest } from "../shared/types.ts";
import { ApplicationError } from "../shared/errors.ts";
import { bodyOf, response } from "./lighttick-v1-http.ts";
import { planFor, type BillingPlan } from "../modules/lighttick/billing/plans.ts";

const PREFIX = "/api/v1/lighttick/billing/";

function planData(plan: BillingPlan) {
  return {
    id: plan.id,
    name: plan.name,
    price_monthly: plan.priceMonthly,
    price_yearly: plan.priceYearly,
    storage: {
      total_bytes: plan.storage.totalBytes,
      max_file_bytes: plan.storage.maxFileBytes,
      max_files: plan.storage.maxFiles,
      max_versions: plan.storage.maxVersions,
      max_modules: plan.storage.maxModules,
      github_storage: plan.storage.githubStorage,
      cloud_storage: plan.storage.cloudStorage,
      url_import: plan.storage.urlImport,
      marketplace: plan.storage.marketplace,
    },
    features: plan.features,
  };
}

type StorageUsage = Awaited<
  ReturnType<NonNullable<LightTickRuntime["repository"]["getStorageUsage"]>>
>;

function emptyUsage(): StorageUsage {
  return {
    userId: "",
    totalUsed: 0,
    totalLimit: 0,
    percentage: 0,
    breakdown: {
      modules: { count: 0, size: 0 },
      lessons: { count: 0, size: 0 },
      attachments: { count: 0, size: 0 },
      versions: { count: 0, size: 0 },
    },
    topModules: [],
    updatedAt: new Date().toISOString(),
  };
}

async function readUsage(runtime: LightTickRuntime, owner: LightTickOwner): Promise<StorageUsage> {
  return (await runtime.repository.getStorageUsage?.(owner)) ?? emptyUsage();
}

function storageData(usage: StorageUsage, plan: BillingPlan) {
  const limit = plan.storage.totalBytes;
  const percentage = limit > 0 ? Math.min(100, Math.round((usage.totalUsed / limit) * 100)) : 0;
  return {
    used_bytes: usage.totalUsed,
    limit_bytes: limit,
    percentage,
    breakdown: {
      modules: { count: usage.breakdown.modules.count, size_bytes: usage.breakdown.modules.size },
      lessons: { count: usage.breakdown.lessons.count, size_bytes: usage.breakdown.lessons.size },
      attachments: { count: usage.breakdown.attachments.count, size_bytes: usage.breakdown.attachments.size },
      versions: { count: usage.breakdown.versions.count, size_bytes: usage.breakdown.versions.size },
    },
    top_modules: usage.topModules.map((item) => ({
      module_id: item.moduleId,
      title: item.title,
      size_bytes: item.size,
    })),
  };
}

export async function handleBillingRequest(
  context: BackendRouteContext,
  runtime: LightTickRuntime,
  owner: LightTickOwner,
  request: HttpRequest,
) {
  if (!request.path.startsWith(PREFIX)) return undefined;
  const path = request.path;

  if (request.method === "GET" && path === `${PREFIX}subscription`) {
    const subscription = await runtime.repository.getUserSubscription?.(owner);
    const usage = await readUsage(runtime, owner);
    const plan = planFor(subscription?.planId);
    return response(context, request, {
      plan: planData(plan),
      storage: storageData(usage, plan),
      usage: {
        api_calls_used: 0,
        api_calls_limit: plan.apiCallsLimit,
        reset_at: new Date(Date.now() + 3600000).toISOString(),
        sync_frequency: plan.syncFrequency,
        marketplace_downloads_used: 0,
        marketplace_downloads_limit: plan.marketplaceDownloadsLimit,
      },
      billing: subscription
        ? {
            status: subscription.status,
            current_period_start: subscription.currentPeriodStart,
            current_period_end: subscription.currentPeriodEnd,
            next_billing_date: subscription.currentPeriodEnd,
            cancel_at_period_end: subscription.cancelAtPeriodEnd,
          }
        : null,
    });
  }

  if (request.method === "GET" && path === `${PREFIX}storage-usage`) {
    const subscription = await runtime.repository.getUserSubscription?.(owner);
    const usage = await readUsage(runtime, owner);
    return response(context, request, storageData(usage, planFor(subscription?.planId)));
  }

  if (request.method === "POST" && path === `${PREFIX}check-quota`) {
    const body = bodyOf(request);
    const operation = typeof body.operation === "string" ? body.operation.trim() : "";
    if (!operation) throw new ApplicationError(400, "REQ_FIELD_REQUIRED", "operation is required.");
    const size = body.size_bytes;
    if (!Number.isInteger(size) || (size as number) < 0)
      throw new ApplicationError(400, "REQ_FIELD_REQUIRED", "size_bytes must be a non-negative integer.");
    const requested = size as number;
    const subscription = await runtime.repository.getUserSubscription?.(owner);
    const usage = await readUsage(runtime, owner);
    const plan = planFor(subscription?.planId);
    const limit = plan.storage.totalBytes;
    const maxFile = plan.storage.maxFileBytes;
    let allowed = true;
    let message = "";
    if (maxFile > 0 && requested > maxFile) {
      allowed = false;
      message = `单个文件超过上限（${maxFile} 字节）。`;
    } else if (limit > 0 && usage.totalUsed + requested > limit) {
      allowed = false;
      message = `存储空间不足（已用 ${usage.totalUsed} / ${limit} 字节）。`;
    }
    return response(context, request, {
      allowed,
      message,
      plan: plan.id,
      current_usage_bytes: usage.totalUsed,
      requested_bytes: requested,
      remaining_bytes: limit > 0 ? Math.max(0, limit - usage.totalUsed) : -1,
    });
  }

  return undefined;
}
