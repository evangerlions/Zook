import { isAlipayOrderCreation } from "./ainovel-alipay-routes.ts";
import { syncAction } from "./ainovel-sync.ts";
import { INDEPENDENT_READING_ROOT } from "./lighttick-independent-reading-routes.ts";
import { isAdminInvitationRequest } from "./admin-ai-novel-invitation-routes.ts";
import { isAiNovelInvitationRequest } from "./ai-novel-invitation-routes.ts";
import type { HttpRequest } from "../shared/types.ts";
import { isAdminAiNovelCreditRequest } from "./admin-ai-novel-credit-routes.ts";
import { isAdminAiNovelSearchTestRequest } from "./admin-ai-novel-search-routes.ts";
import { isAdminAiNovelUsageRequest } from "./admin-ai-novel-usage-routes.ts";
import { isAiNovelCreditBalanceRequest } from "./ai-novel-credits-routes.ts";
import { isAiNovelInferenceRequest } from "./ai-novel-routes.ts";
import { isAiNovelWebSearchRequest } from "./ai-novel-web-search-routes.ts";
import { isLightTickLocalGenerationPrepareRequest } from "./lighttick-local-generation-routes.ts";
import { isLightTickReadingDiscoveryRequest, isLightTickReadingTranslationRequest } from "./lighttick-reading-routes.ts";

/** These handlers rely on their existing database operations to own transaction boundaries. */
export function usesScopedRequestTransactions(request: Pick<HttpRequest, "method" | "path">): boolean {
  if (isAlipayOrderCreation(request) || syncAction(request)) return true;
  return request.path.startsWith(INDEPENDENT_READING_ROOT + "/")
    || /^\/api\/v1\/lighttick\/(?:backups|focus)(?:\/|$)/.test(request.path)
    || isAiNovelInferenceRequest(request)
    || isAiNovelInvitationRequest(request)
    || isAiNovelWebSearchRequest(request)
    || isAiNovelCreditBalanceRequest(request)
    || isAdminInvitationRequest(request)
    || isAdminAiNovelCreditRequest(request)
    || isAdminAiNovelUsageRequest(request)
    || isAdminAiNovelSearchTestRequest(request)
    || isLightTickLocalGenerationPrepareRequest(request)
    || isLightTickReadingDiscoveryRequest(request)
    || isLightTickReadingTranslationRequest(request);
}
