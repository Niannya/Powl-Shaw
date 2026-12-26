import { afterEach, describe, expect, it, vi } from "vitest";

const gate = vi.hoisted(() => ({ evaluate: vi.fn() }));

vi.mock("../apps/web/src/server/proxy/gate", () => ({
  evaluateGate: gate.evaluate,
}));

vi.mock("../packages/db/src/client", () => ({
  getDatabase: vi.fn(async () => ({ client: {} })),
}));

import { proxy } from "../apps/web/src/proxy";
import {
  evaluateRequestOrigin,
  parseAllowedOrigins,
  type OriginRequestFacts,
} from "../apps/web/src/server/http/origin";
import { secureCookies } from "../apps/web/src/server/auth/session-store";

const passDecision = {
  kind: "pass" as const,
  privateNoStore: false,
  noindex: false,
  clearCookies: false,
  actor: null,
};

type ProxyRequest = Parameters<typeof proxy>[0];

function proxyRequest(
  url: string,
  init: { method: string; headers?: Record<string, string> },
): ProxyRequest {
  const target = new URL(url);
  return {
    method: init.method,
    url,
    headers: new Headers(init.headers),
    nextUrl: target,
  } as unknown as ProxyRequest;
}

function facts(overrides: Partial<OriginRequestFacts> = {}): OriginRequestFacts {
  return {
    method: "POST",
    origin: null,
    secFetchSite: null,
    protocol: "https:",
    urlHost: "powlshaw.com",
    host: "powlshaw.com",
    forwardedHost: null,
    forwardedProto: null,
    allowedOrigins: [],
    ...overrides,
  };
}

afterEach(() => {
  gate.evaluate.mockReset();
  vi.unstubAllEnvs();
});

describe("origin guard (CSRF)", () => {
  it("leaves safe methods untouched", () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      expect(evaluateRequestOrigin(facts({ method, origin: "https://evil.example" })).allowed).toBe(
        true,
      );
    }
  });

  it("lets non-browser callers without Origin through", () => {
    expect(evaluateRequestOrigin(facts()).allowed).toBe(true);
  });

  it("accepts the request's own origin", () => {
    expect(evaluateRequestOrigin(facts({ origin: "https://powlshaw.com" })).allowed).toBe(true);
  });

  it("accepts the forwarded public origin behind a local proxy", () => {
    expect(
      evaluateRequestOrigin(
        facts({
          origin: "https://powlshaw.com",
          host: "127.0.0.1:3000",
          forwardedHost: "powlshaw.com",
          forwardedProto: "https",
        }),
      ).allowed,
    ).toBe(true);
  });

  it("rejects a foreign origin", () => {
    const decision = evaluateRequestOrigin(facts({ origin: "https://evil.example" }));
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("origin_mismatch");
  });

  it("rejects port and scheme mismatches", () => {
    expect(evaluateRequestOrigin(facts({ origin: "http://powlshaw.com" })).allowed).toBe(false);
    expect(evaluateRequestOrigin(facts({ origin: "https://powlshaw.com:8443" })).allowed).toBe(
      false,
    );
  });

  it("rejects Sec-Fetch-Site: cross-site even without Origin", () => {
    const decision = evaluateRequestOrigin(facts({ secFetchSite: "cross-site" }));
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("sec_fetch_site");
  });

  it("accepts same-origin and user-initiated fetch metadata", () => {
    expect(evaluateRequestOrigin(facts({ secFetchSite: "same-origin" })).allowed).toBe(true);
    expect(evaluateRequestOrigin(facts({ secFetchSite: "none" })).allowed).toBe(true);
  });

  it("rejects opaque Origin: null", () => {
    const decision = evaluateRequestOrigin(facts({ origin: "null" }));
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("origin_invalid");
  });

  it("honours PS_ALLOWED_ORIGINS parsing", () => {
    const allowed = parseAllowedOrigins("https://powlshaw.com, https://preview.powlshaw.com/");
    expect(allowed).toEqual(["https://powlshaw.com", "https://preview.powlshaw.com"]);
    expect(
      evaluateRequestOrigin(
        facts({ origin: "https://preview.powlshaw.com", allowedOrigins: allowed }),
      ).allowed,
    ).toBe(true);
  });

  it("rejects when neither Origin nor Host can be verified", () => {
    const decision = evaluateRequestOrigin(
      facts({
        origin: "https://powlshaw.com",
        host: null,
        urlHost: null,
        forwardedHost: null,
      }),
    );
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("origin_unverifiable");
  });

  it("blocks a cross-site POST at the proxy before the gate runs", async () => {
    const request = proxyRequest("https://powlshaw.com/api/auth/login", {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
    });
    const response = await proxy(request);
    expect(response.status).toBe(403);
    expect(response.headers.get("x-ps-origin")).toBe("origin_mismatch");
    expect(response.headers.get("cache-control")).toContain("private, no-store");
    expect(gate.evaluate).not.toHaveBeenCalled();
  });

  it("passes a same-origin POST through to the gate", async () => {
    gate.evaluate.mockResolvedValue(passDecision);
    const request = proxyRequest("https://powlshaw.com/api/auth/login", {
      method: "POST",
      headers: { origin: "https://powlshaw.com", "content-type": "application/json" },
    });
    const response = await proxy(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-ps-gate")).toBe("1");
    expect(gate.evaluate).toHaveBeenCalledTimes(1);
  });
});

describe("secureCookies", () => {
  it("never downgrades Secure in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PS_SECURE_COOKIES", "0");
    expect(secureCookies()).toBe(true);
  });

  it("still allows an explicit opt-in outside production", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("PS_SECURE_COOKIES", "0");
    expect(secureCookies()).toBe(false);
    vi.stubEnv("PS_SECURE_COOKIES", "1");
    expect(secureCookies()).toBe(true);
  });
});
