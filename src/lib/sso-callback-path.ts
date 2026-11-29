// Keeps the HKUST SSO redirect URI exactly as HKUST registered it.
//
// The Entra app registration lists `<host>/api/auth/oauth2/callback/hkust`
// (registered by HKUST for cle-xyq-dev and cle-xyq). better-auth <= 1.6 served
// genericOAuth providers on that path. 1.7 folded them into the social
// providers, whose callback is `/callback/:id` — which would change the
// redirect_uri XiYouQuest sends and break sign-in until ITSO re-registered the app.
//
// Two pieces hold the old URI without touching the registration:
//  1. `withRegisteredCallbackPath` gives each genericOAuth provider a
//     `callbackPath`. better-auth's `getOAuthCallbackPath` honours it for both
//     the authorize request and the token exchange, so the redirect_uri stays
//     `${baseURL}/oauth2/callback/<id>`, still built per request from the
//     host allowlist (never a hard-coded host).
//  2. `toCallbackRequest` maps the registered path onto the core
//     `/callback/:id` endpoint in the Next.js route, so the browser's return
//     lands on the real handler (state, PKCE and cookie checks unchanged).
//
// auth-sso-callback.test.ts pins both against the installed better-auth.

import type { BetterAuthPlugin } from "better-auth";

const AUTH_PREFIX = "/api/auth";
export const REGISTERED_CALLBACK_SEGMENT = "/oauth2/callback/";
const CORE_CALLBACK_SEGMENT = "/callback/";

/** The callback path (relative to the auth base URL) HKUST registered. */
export function registeredCallbackPath(providerId: string): string {
  return `${REGISTERED_CALLBACK_SEGMENT}${providerId}`;
}

type ProviderLike = { readonly id: string };
type InitResult = { context?: { socialProviders?: readonly ProviderLike[] } } | void;

/**
 * Wraps the genericOAuth plugin so each of `providerIds` carries the
 * registered `callbackPath`. Other social providers are left untouched.
 */
export function withRegisteredCallbackPath<P extends BetterAuthPlugin>(
  plugin: P,
  providerIds: readonly string[],
): P {
  const ids = new Set(providerIds);
  const init = plugin.init;
  if (!init) throw new Error("genericOAuth no longer registers providers in init(); recheck the callback path.");
  return {
    ...plugin,
    init: async (ctx: Parameters<NonNullable<P["init"]>>[0]) => {
      const result = (await init(ctx)) as InitResult;
      const providers = result?.context?.socialProviders;
      if (!result?.context || !providers) return result;
      return {
        ...result,
        context: {
          ...result.context,
          socialProviders: providers.map((p) =>
            ids.has(p.id) ? { ...p, callbackPath: registeredCallbackPath(p.id) } : p,
          ),
        },
      };
    },
  } as P;
}

/**
 * Returns the request better-auth should handle: the registered
 * `/api/auth/oauth2/callback/<id>` becomes `/api/auth/callback/<id>` with the
 * query intact; every other request passes through unchanged.
 */
export function toCallbackRequest(request: Request): Request {
  const url = new URL(request.url);
  const legacyPrefix = `${AUTH_PREFIX}${REGISTERED_CALLBACK_SEGMENT}`;
  if (!url.pathname.startsWith(legacyPrefix)) return request;
  const providerId = url.pathname.slice(legacyPrefix.length);
  if (!providerId || providerId.includes("/")) return request;
  url.pathname = `${AUTH_PREFIX}${CORE_CALLBACK_SEGMENT}${providerId}`;
  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers: request.headers,
    redirect: request.redirect,
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body;
    init.duplex = "half";
  }
  return new Request(url, init);
}
