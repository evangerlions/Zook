import { unauthorized } from "../../shared/errors.ts";
import type { HttpRequest } from "../../shared/types.ts";
import { getHeader } from "../../shared/utils.ts";
import { TokenService } from "../../modules/auth/token.service.ts";

/**
 * AuthGuard enforces the single Bearer authentication path.
 */
export class AuthGuard {
  constructor(private readonly tokenService: TokenService) {}

  canActivate(request: HttpRequest, now = new Date()) {
    const authorization = getHeader(request.headers, "authorization");
    if (!authorization?.startsWith("Bearer ")) {
      unauthorized("AUTH_BEARER_REQUIRED", "Authorization header must use Bearer tokens.");
    }

    // Older ai_novel clients clear their persisted session on AUTH_INVALID_TOKEN
    // when a profile read races with a refresh. Still reject expired access.
    const profileRead = request.method === "GET" && request.path === "/api/v1/users/me";
    const auth = this.tokenService.verifyAccessToken(
      authorization.slice(7), now, profileRead ? "ai_novel" : undefined,
    );
    request.auth = auth;
    return auth;
  }
}
