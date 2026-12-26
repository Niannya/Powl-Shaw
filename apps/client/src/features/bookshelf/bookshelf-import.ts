import type { ImportFailureReport } from "@/ports/client-port";

// Count attempts, including failed files. The caller clears importingNote in finally.
export async function* filesWithImportProgress(
  files: readonly File[],
  setImportingNote: (note: string) => void,
) {
  for (const [index, file] of files.entries()) {
    setImportingNote(
      files.length === 1 ? "正在导入书籍…" : `正在导入第 ${index + 1} / ${files.length} 本…`,
    );
    // Give the UI a turn before file decoding, even after a synchronous validation failure.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    yield file;
  }
}

function importFailureCode(reason: string) {
  const code = reason.match(/\b(?:import_[a-z0-9_]+|native_required)\b/i)?.[0].toLowerCase();
  if (code) return code;
  if (/\b(?:NotAllowedError|EACCES|EPERM|permission denied|access denied)\b/i.test(reason))
    return "import_permission_denied";
  if (/\b(?:invalid zip|corrupt(?:ed)? (?:zip|archive)|crc(?:32)? mismatch)\b/i.test(reason))
    return "import_corrupt_archive";
  return "unknown";
}

export function importFailureMessage(reason: string) {
  switch (importFailureCode(reason)) {
    case "import_drm_protected":
      return "文件已加密（DRM），无法导入";
    case "import_permission_denied":
      return "没有读取权限，请授权后重试";
    case "import_empty_file":
    case "import_no_book":
      return "文件没有可读内容";
    case "import_file_too_large":
      return "文件过大，单个文件不能超过 512 MiB";
    case "import_unsupported_format":
      return "不支持此文件格式";
    case "import_directory_unsupported":
      return "无法导入文件夹，请选择书籍文件";
    case "import_corrupt_archive":
    case "import_corrupted_archive":
    case "import_archive_corrupt":
    case "import_corrupt_zip":
    case "import_invalid_archive":
    case "import_invalid_zip":
      return "压缩包已损坏，请重新下载";
    case "import_duplicate":
      return "书架中已有这本书";
    case "import_file_not_found":
      return "找不到文件，请重新选择";
    case "native_required":
      return "请在 PowlShaw 客户端导入";
    default:
      return "导入失败，请检查文件和剩余空间";
  }
}

export function importFailureNotice({ importedCount, failures }: ImportFailureReport) {
  if (!failures.length) return importedCount ? `已导入 ${importedCount} 本书` : "";
  const summary = importedCount
    ? `已导入 ${importedCount} 本书，另有 ${failures.length} 个文件未导入`
    : `${failures.length} 个文件未导入`;
  return [
    summary,
    ...failures.map(({ name, reason }) => `${name} · ${importFailureMessage(reason)}`),
  ].join("\n");
}
