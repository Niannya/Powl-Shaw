/**
 * 测试夹具构造器。
 *
 * 依赖（exceljs / fflate）声明在 `tools/legacy-migration/package.json`，
 * 根级 `tests/**` 直接从根 node_modules 解析不到，所以由工具包内的本模块
 * 统一构造 ZIP / XLSX 字节，测试只消费 `Uint8Array`。
 */
import ExcelJS from "exceljs";
import { strToU8, zipSync } from "fflate";

export function buildZipFixture(files: Readonly<Record<string, string>>): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const [path, content] of Object.entries(files)) {
    entries[path] = strToU8(content);
  }
  return zipSync(entries);
}

export type FixtureCell = string | number | boolean | null;

export async function buildXlsxFixture(
  rows: readonly (readonly FixtureCell[])[],
  sheetName = "Sheet1",
): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  for (const row of rows) sheet.addRow([...row]);
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}
