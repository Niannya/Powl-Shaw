/** 转换失败时携带可映射到 `SkipReason` 的原因。 */
import type { SkipReason } from "./types.js";

export class ConversionError extends Error {
  readonly reason: SkipReason;

  constructor(reason: SkipReason, message: string) {
    super(message);
    this.name = "ConversionError";
    this.reason = reason;
  }
}

export function isConversionError(error: unknown): error is ConversionError {
  return error instanceof ConversionError;
}
