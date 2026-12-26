import { describe, expect, it } from "vitest";
import { auditPii, countPii, maskPii } from "../tools/legacy-migration/src/pii.ts";

describe("PII audit context", () => {
  it("counts contextual QQ, phone and email findings without collecting raw values", () => {
    const report = auditPii([
      {
        id: "review-1",
        kind: "review",
        text: "联系QQ：123456789，邮箱 A.B+tag@example.com，电话 13800138000。",
      },
    ]);

    expect(report.highRiskFindings).toBe(3);
    expect(report.findings.map(({ kind }) => kind)).toEqual(["qq", "phone", "email"]);
    expect(report.findings.map(({ masked }) => masked)).toEqual([
      "qq:***6789",
      "phone:***8000",
      "email:A***@example.com",
    ]);
    expect(JSON.stringify(report)).not.toContain("123456789");
    expect(JSON.stringify(report)).not.toContain("13800138000");
    expect(JSON.stringify(report)).not.toContain("A.B+tag@example.com");
  });

  it("reports collection-sheet bare digits as low-risk context instead of high risk", () => {
    const report = auditPii([
      { id: "sheet-1", kind: "comment", text: "读者昵称：小明\n评分：9\n字数：12345678" },
    ]);

    expect(report.highRiskFindings).toBe(0);
    expect(report.lowRiskNumericContextFindings).toBeGreaterThan(0);
    expect(report.informationalAuditFindings).toBeGreaterThan(0);
    expect(report.sources).toEqual([
      expect.objectContaining({
        id: "sheet-1",
        kind: "comment",
        highRiskFindings: 0,
        lowRiskNumericContextFindings: report.lowRiskNumericContextFindings,
        informationalAuditFindings: report.informationalAuditFindings,
      }),
    ]);
    expect(JSON.stringify(report)).not.toContain("12345678");
  });

  it("keeps imported-content failures separate from informational all-source audit noise", () => {
    const text = "联系QQ 123456789，另有 9、12345678、2026 等裸数字";
    const imported = auditPii([{ id: "review-1", kind: "review", text }]);
    const sourceAudit = auditPii([{ id: "sheet-1", kind: "collection", text }]);

    expect(imported.highRiskFindings).toBe(1);
    expect(imported.lowRiskNumericContextFindings).toBeGreaterThan(0);
    expect(sourceAudit.highRiskFindings).toBe(1);
    expect(sourceAudit.informationalAuditFindings).toBeGreaterThan(0);
    expect(sourceAudit.sources[0]?.highRiskFindings).toBe(1);
  });

  it("preserves the existing count and redaction API", () => {
    expect(countPii("联系QQ 123456789，电话 13800138000，邮箱 a@example.com")).toEqual({
      qq: 1,
      phone: 1,
      email: 1,
    });
    expect(maskPii("联系QQ 123456789，电话 13800138000，邮箱 a@example.com")).toBe(
      "联系〔已隐去〕，电话 〔已隐去〕，邮箱 〔已隐去〕",
    );
  });

  it("does not flag random five-digit review scores as QQ", () => {
    const report = auditPii([{ id: "review-2", kind: "review", text: "这篇我给 9.5 分。" }]);

    expect(report.highRiskFindings).toBe(0);
    expect(report.findings).toEqual([]);
  });

  it("does not treat student or document numbers as QQ contact details", () => {
    const report = auditPii([
      { id: "work-1", kind: "work", text: "学号 20220001，编号 12345，版本号 2026.01。" },
    ]);

    expect(report.highRiskFindings).toBe(0);
    expect(report.findings).toEqual([]);
  });
});
