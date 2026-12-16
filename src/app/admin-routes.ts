import { tryHandleAdminInvitationRoutes } from "./admin-ai-novel-invitation-routes.ts";
import { tryHandleAdminAiNovelSearchRoutes } from "./admin-ai-novel-search-routes.ts";
import { tryHandleAdminAiNovelCreditRoutes } from "./admin-ai-novel-credit-routes.ts";
import { tryHandleFrogSleepAdminRoutes } from "./frogsleep-admin-routes.ts";
import type { HttpRequest, HttpResponse } from "../shared/types.ts";
import type { BackendRouteContext } from "./backend-route-context.ts";
import { tryHandleAdminAppSettingsRoutes } from "./admin-app-settings-routes.ts";
import { tryHandleAdminAiNovelModelSelectionRoutes } from "./admin-ai-novel-model-selection-routes.ts";
import { tryHandleAdminAiNovelModelPointPricingRoutes } from "./admin-ai-novel-model-point-pricing-routes.ts";
import { tryHandleAdminAiNovelConversationRoutes } from "./admin-ai-novel-conversation-routes.ts";
import { tryHandleAdminAuthGetuiRoutes } from "./admin-auth-getui-routes.ts";
import { tryHandleAdminCoreRoutes } from "./admin-core-routes.ts";
import { tryHandleAdminEmailSmsRoutes } from "./admin-email-sms-routes.ts";
import { tryHandleAdminLlmRoutes } from "./admin-llm-routes.ts";
import { tryHandleAdminRemoteLogRoutes } from "./admin-remote-log-routes.ts";
import { tryHandleAdminReleaseUpdateRoutes } from "./admin-release-update-routes.ts";
import { tryHandleAdminSecurityRoutes } from "./admin-security-routes.ts";
import { tryHandleAdminTestAccountRoutes } from "./admin-test-account-routes.ts";
import { tryHandleAdminBillingRoutes } from "./admin-billing-routes.ts";
import { tryHandleAdminAiNovelUsageRoutes } from "./admin-ai-novel-usage-routes.ts";
import { tryHandleBodyLogCheckinAdminRoutes } from "./bodylog-admin-checkin-routes.ts";

const adminRouteHandlers = [
  tryHandleAdminAiNovelSearchRoutes,
  tryHandleFrogSleepAdminRoutes,
  tryHandleAdminCoreRoutes,
  tryHandleAdminEmailSmsRoutes,
  tryHandleAdminAuthGetuiRoutes,
  tryHandleAdminSecurityRoutes,
  tryHandleAdminTestAccountRoutes,
  tryHandleAdminLlmRoutes,
  tryHandleAdminAiNovelModelSelectionRoutes,
  tryHandleAdminAiNovelModelPointPricingRoutes,
  tryHandleAdminAiNovelConversationRoutes,
  tryHandleAdminAppSettingsRoutes,
  tryHandleAdminRemoteLogRoutes,
  tryHandleAdminReleaseUpdateRoutes,
  tryHandleAdminBillingRoutes,
  tryHandleAdminAiNovelUsageRoutes,
  tryHandleAdminInvitationRoutes,
  tryHandleAdminAiNovelCreditRoutes,
  tryHandleBodyLogCheckinAdminRoutes,
];

export async function tryHandleAdminRoutes(
  this: BackendRouteContext,
  request: HttpRequest,
): Promise<HttpResponse<unknown> | undefined> {
  for (const handler of adminRouteHandlers) {
    const response = await handler.call(this, request);
    if (response) {
      return response;
    }
  }
  return undefined;
}
