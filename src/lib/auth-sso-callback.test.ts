// @vitest-environment node
//
// The HKUST SSO redirect URI must stay `<host>/api/auth/oauth2/callback/hkust`,
// the address on HKUST's Entra app registration. better-auth 1.7 moved
// genericOAuth providers to `/callback/:id`; lib/sso-callback-path.ts keeps the
// registered one. These drive the installed better-auth, so an upgrade that
// stops honouring `callbackPath` or renames the callback endpoint fails here
// instead of on the first production sign-in.

import { afterEach, describe, expect, it, vi } from "vitest";

import { toCallbackRequest } from "./sso-callback-path";

// better-auth 1.7 stores OAuth state and checks sign-in on the database.
vi.mock("pg", async () => (await import("@/test/pglite-auth-pool")).pgModule());

// Each auth load boots an in-memory database; allow for a busy test runner.
vi.setConfig({ testTimeout: 30_000 });

const ORIGIN = "http://localhost:3000";
const REGISTERED = `${ORIGIN}/api/auth/oauth2/callback/hkust`;

async function loadRoute() {
  vi.stubEnv("HKUST_XYQ_CLIENT_ID", "00000000-0000-0000-0000-000000000000");
  vi.resetModules();
  return import("@/app/api/auth/[...all]/route");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("HKUST SSO redirect URI", () => {
  it("asks Entra to return to the registered /oauth2/callback/hkust address", async () => {
    const { POST } = await loadRoute();
    const res = await POST(
      new Request(`${ORIGIN}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ provider: "hkust", callbackURL: "/dashboard", disableRedirect: true }),
      }),
    );

    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    const authorize = new URL(url);
    expect(authorize.origin + authorize.pathname).toBe(
      "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
    );
    expect(authorize.searchParams.get("redirect_uri")).toBe(REGISTERED);
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("handles a return to the registered address with the real callback endpoint", async () => {
    const { GET } = await loadRoute();
    // An Entra refusal with no OAuth state, as an attacker could send it. A
    // 404 here would mean the registered address no longer reaches
    // better-auth's callback; reaching it, the state check answers first and
    // the provider's text is not reflected.
    const res = await GET(
      new Request(`${REGISTERED}?error=access_denied&error_description=AADSTS65004`, {
        headers: { origin: ORIGIN },
      }),
    );

    expect(res.status).toBe(302);
    const location = res.headers.get("location") ?? "";
    expect(location).toMatch(/\/api\/auth\/error\?/);
    expect(location).toContain("error=state_not_found");
    expect(decodeURIComponent(location)).not.toContain("AADSTS65004");
  });
});

describe("HKUST SSO round trip", () => {
  it("returns through the registered address and exchanges the code with the same redirect_uri", async () => {
    const { GET, POST } = await loadRoute();
    const start = await POST(
      new Request(`${ORIGIN}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ provider: "hkust", callbackURL: "/dashboard", disableRedirect: true }),
      }),
    );
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state") ?? "";
    const cookies = start.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");

    // Stand in for Entra's token endpoint: record what XiYouQuest sends, refuse it.
    let tokenBody = "";
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = input instanceof Request ? input.url : String(input);
      if (target.startsWith("https://login.microsoftonline.com/")) {
        tokenBody = input instanceof Request ? await input.text() : String(init?.body ?? "");
        return new Response(JSON.stringify({ error: "invalid_grant" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      return realFetch(input, init);
    });

    try {
      const res = await GET(
        new Request(`${REGISTERED}?code=test-code&state=${encodeURIComponent(state)}`, {
          headers: { origin: ORIGIN, cookie: cookies },
        }),
      );
      expect(res.status).toBe(302);
      expect(res.headers.get("location") ?? "").toMatch(/\/api\/auth\/error\?/);
    } finally {
      vi.unstubAllGlobals();
    }

    // The state was accepted (the exchange was attempted) and the token
    // request repeats the registered redirect_uri, as Entra requires.
    expect(new URLSearchParams(tokenBody).get("redirect_uri")).toBe(REGISTERED);
    expect(new URLSearchParams(tokenBody).get("code")).toBe("test-code");
  });
});

describe("toCallbackRequest", () => {
  it("maps only the registered callback path and keeps the query", () => {
    const mapped = toCallbackRequest(new Request(`${REGISTERED}?code=c&state=s`));
    expect(mapped.url).toBe(`${ORIGIN}/api/auth/callback/hkust?code=c&state=s`);
  });

  it("leaves every other auth path alone", () => {
    for (const path of [
      "/api/auth/callback/hkust",
      "/api/auth/sign-in/social",
      "/api/auth/oauth2/callback/",
      "/api/auth/oauth2/callback/hkust/extra",
    ]) {
      const request = new Request(`${ORIGIN}${path}`);
      expect(toCallbackRequest(request)).toBe(request);
    }
  });

  it("keeps a form_post body", async () => {
    const mapped = toCallbackRequest(
      new Request(REGISTERED, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "code=c&state=s",
      }),
    );
    expect(mapped.method).toBe("POST");
    expect(await mapped.text()).toBe("code=c&state=s");
  });
});
