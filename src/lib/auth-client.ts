// Client-side Better Auth helper. Imported by React components.
// - `jwtClient` adds `authClient.token()`, which returns the ES256 JWT that
//   Supabase (PostgREST/Storage/Edge Functions) accepts via third-party auth.
// - No genericOAuthClient: since better-auth 1.7 a genericOAuth provider is a
//   first-class social provider, so "Sign in with HKUST" uses
//   `signIn.social`. The redirect_uri stays the registered
//   /api/auth/oauth2/callback/hkust (lib/sso-callback-path.ts).
// baseURL is omitted so Better Auth defaults to window.location.origin —
// correct same-origin behavior on localhost, cle-xyq-dev, and cle-xyq alike.

import { createAuthClient } from "better-auth/react";
import { jwtClient } from "better-auth/client/plugins";

export const authClient = createAuthClient({
  plugins: [jwtClient()],
});

export const { useSession, signIn, signOut } = authClient;
