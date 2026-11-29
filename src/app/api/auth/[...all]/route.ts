import { toNextJsHandler } from "better-auth/next-js";

import { auth } from "@/lib/auth";
import { toCallbackRequest } from "@/lib/sso-callback-path";

const handler = toNextJsHandler(auth);

// The HKUST SSO return address (/api/auth/oauth2/callback/hkust) is mapped onto
// better-auth's /callback/:id endpoint; see lib/sso-callback-path.ts.
export const GET = (request: Request) => handler.GET(toCallbackRequest(request));
export const POST = (request: Request) => handler.POST(toCallbackRequest(request));
