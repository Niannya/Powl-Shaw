import { describe, expect, it } from "vitest";
import {
  FORBIDDEN_CSP,
  FORBIDDEN_TITLE,
  createForbiddenResponse,
  forbiddenHtml,
} from "../apps/web/src/server/http/forbidden-response";

describe("first-byte forbidden document", () => {
  it("answers a real 403 with a script-free brand shell", () => {
    const response = createForbiddenResponse();
    const html = forbiddenHtml();
    expect(response.status).toBe(403);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(html).toContain(FORBIDDEN_TITLE);
    expect(html).toContain('href="/"');
    expect(html.toLowerCase()).not.toContain("<script");
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
  });

  it("locks the document down with its own CSP instead of a nonce policy", () => {
    const response = createForbiddenResponse();
    const policy = response.headers.get("content-security-policy") ?? "";
    expect(policy).toBe(FORBIDDEN_CSP);
    expect(policy).toContain("default-src 'none'");
    expect(policy).not.toContain("script-src");
    expect(policy).not.toContain("nonce-");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  });
});
