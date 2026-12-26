/** 单文件转换入口：按扩展名分派到 DOCX / Office / XLSX / PDF / TXT。 */
import { ConversionError } from "../errors.js";
import type { ConvertedDocument } from "./docx.js";
import { convertDocx } from "./docx.js";
import { convertOffice } from "./office.js";
import { convertPdf } from "./pdf.js";
import { convertTxt } from "./txt.js";
import { convertXlsx, type ConvertedSheet } from "./xlsx.js";

export type SourceConversion =
  | { readonly kind: "work"; readonly document: ConvertedDocument }
  | { readonly kind: "sheet"; readonly sheet: ConvertedSheet }
  | { readonly kind: "image"; readonly extension: string };

export interface ConvertSourceInput {
  readonly sourceId: string;
  readonly fileName: string;
  readonly extension: string;
  readonly buffer: Uint8Array;
  readonly fallbackTitle: string;
}

export async function convertSource(input: ConvertSourceInput): Promise<SourceConversion> {
  const extension = input.extension.toLowerCase();
  const common = {
    sourceId: input.sourceId,
    fallbackTitle: input.fallbackTitle,
  };
  switch (extension) {
    case "docx":
      return { kind: "work", document: await convertDocx(input.buffer, common) };
    case "doc":
    case "rtf":
      return {
        kind: "work",
        document: await convertOffice(input.buffer, { ...common, fileName: input.fileName }),
      };
    case "txt":
      return { kind: "work", document: convertTxt(input.buffer, common) };
    case "pdf":
      return { kind: "work", document: await convertPdf(input.buffer, common) };
    case "xlsx":
      return {
        kind: "sheet",
        sheet: await convertXlsx(input.buffer, { ...common, fileName: input.fileName }),
      };
    case "png":
    case "jpg":
    case "jpeg":
      return { kind: "image", extension };
    default:
      throw new ConversionError("unsupported_type", `不支持的文件类型: ${input.sourceId}`);
  }
}

export { convertDocx, convertOffice, convertPdf, convertTxt, convertXlsx };
export type { ConvertedDocument, ConvertedSheet };
