import type { ImportFailureReport } from "@/ports/client-port";

function failureMessage(reason: string) {
  switch (reason) {
    case "import_empty_file":
      return "文件没有可读内容";
    case "import_file_too_large":
      return "单个文件不能超过 512 MiB";
    case "import_unsupported_format":
      return "文件损坏或格式不受支持";
    case "import_permission_denied":
      return "请重新授权读取文件";
    case "native_required":
      return "请在破晓客户端导入这类书籍";
    default:
      return "导入失败，请检查文件和可用空间后重试";
  }
}

export function importFailureNotice({ importedCount, failures }: ImportFailureReport) {
  const summary = importedCount
    ? `已导入 ${importedCount} 本，另有 ${failures.length} 个文件未导入`
    : `${failures.length} 个文件未导入`;
  return [
    summary,
    ...failures.map(({ name, reason }) => `${name} · ${failureMessage(reason)}`),
  ].join("\n");
}
