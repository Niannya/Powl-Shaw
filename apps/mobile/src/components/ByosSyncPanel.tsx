/*
 * Refactoring UI Step 1-3 Constraint Brief (ByosSyncPanel):
 * - Content Ranking: Primary = Active cloud provider card (Google Drive / OneDrive) & Sync button | Secondary = Local backup export/import (`.json / .md / .zip`) | Tertiary = Honest env-key configuration note when Client ID is absent
 * - Copy (`design.md §2`): `云同步与备份`, `仅删除本地文件`, `彻底删除`, zero misleading fake-connected states
 * - Zero new dependencies; strictly respects `personal/` boundary (never uploads account co-reading books!)
 */
import { useState } from "react";
import { ArictiaButton, Icon, Stamp } from "@/components/primitives";

export type ByosProviderId = "gdrive" | "onedrive";

export interface ByosStatusViewModel {
  readonly connectedProvider: ByosProviderId | null;
  readonly accountLabel?: string;
  readonly lastSyncAt?: string;
  readonly pendingOpsCount: number;
  readonly conflictCount: number;
  readonly gdriveConfigured: boolean;
  readonly onedriveConfigured: boolean;
}

export function ByosSyncPanel({
  status,
  syncing = false,
  onConnect,
  onDisconnect,
  onSyncNow,
  onOpenConflicts,
  onExportJson,
  onExportMarkdown,
  onExportZip,
  onImportBackup,
  onClose,
}: Readonly<{
  status: ByosStatusViewModel;
  syncing?: boolean;
  onConnect: (provider: ByosProviderId) => void;
  onDisconnect: () => void;
  onSyncNow: () => void;
  onOpenConflicts: () => void;
  onExportJson: () => void;
  onExportMarkdown: () => void;
  onExportZip: () => void;
  onImportBackup: () => void;
  onClose: () => void;
}>) {
  const [notice, setNotice] = useState<string | null>(null);

  const handleConnect = (provider: ByosProviderId) => {
    const configured = provider === "gdrive" ? status.gdriveConfigured : status.onedriveConfigured;
    if (!configured) {
      const envKey = provider === "gdrive" ? "VITE_GDRIVE_CLIENT_ID" : "VITE_ONEDRIVE_CLIENT_ID";
      setNotice(`尚未配置 ${envKey}，当前可直接使用下方本地备份导入/导出。`);
      return;
    }
    setNotice(null);
    onConnect(provider);
  };

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[760px] flex-col bg-[var(--bg-page)] px-[18px] pt-2 pb-10 sm:px-7">
      <header className="flex h-[48px] items-center justify-between border-b border-[var(--border-hair)]">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-[44px] items-center gap-1 border-0 bg-transparent px-0 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
        >
          <Icon name="arrow-left" size={16} />
          <span>返回我的</span>
        </button>
        <h1 className="ps-display-title m-0 text-[18px] font-normal text-[var(--ink-primary)]">
          云同步与备份
        </h1>
        <span className="w-[44px]" aria-hidden="true" />
      </header>

      <p className="ps-ui-micro mt-4 mb-0 text-[var(--ink-secondary)]">
        个人导入书籍与笔记仅同步至你自备的个人云盘（Google Drive /
        OneDrive），绝不上传至破晓服务器。
      </p>

      {notice ? (
        <div
          role="status"
          className="mt-3 bg-[var(--bg-whisper)] px-3 py-2.5 ps-ui-micro text-[var(--ink-primary)]"
          style={{ borderLeft: "2px solid var(--zone-salon-accent)" }}
        >
          {notice}
        </div>
      ) : null}

      {/* Conflict Entry Banner */}
      {status.conflictCount > 0 ? (
        <button
          type="button"
          onClick={onOpenConflicts}
          className="mt-4 flex min-h-[48px] w-full items-center justify-between gap-2 bg-[var(--bg-whisper)] px-3.5 py-2 text-left cursor-pointer"
          style={{ borderLeft: "2px solid var(--accent-vermilion)" }}
        >
          <span className="ps-ui-micro text-[var(--ink-primary)]">
            发现 {status.conflictCount} 条待合并的多端笔记冲突
          </span>
          <span className="inline-flex items-center gap-1 ps-ui-micro text-[var(--accent-vermilion-ink)]">
            <span>去处理</span>
            <Icon name="chevron-right" size={14} />
          </span>
        </button>
      ) : null}

      {/* Personal Cloud Provider Section */}
      <section className="mt-6">
        <div className="h-[2px] w-full bg-[var(--ink-primary)]" />
        <h2 className="mt-3 mb-3 ps-ui-micro text-[var(--ink-muted)]">
          个人云盘（BYOS 不可变日志段）
        </h2>

        <div className="flex flex-col divide-y divide-[var(--row-rule-l3)] border border-[var(--border-hair)] bg-[var(--bg-sheet)]">
          {(
            [
              {
                id: "gdrive" as const,
                title: "Google Drive",
                scope: "仅访问应用专用目录（drive.file）",
                configured: status.gdriveConfigured,
              },
              {
                id: "onedrive" as const,
                title: "OneDrive",
                scope: "仅访问应用文件夹（AppFolder）",
                configured: status.onedriveConfigured,
              },
            ] as const
          ).map((provider) => {
            const connected = status.connectedProvider === provider.id;
            return (
              <div
                key={provider.id}
                className="flex flex-wrap items-center justify-between gap-3 p-4"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-[family-name:var(--font-display-serif)] text-[16px] text-[var(--ink-primary)]">
                      {provider.title}
                    </span>
                    {connected ? (
                      <Stamp variant="solid" tone="salon">
                        已连接
                      </Stamp>
                    ) : !provider.configured ? (
                      <Stamp variant="dashed" tone="ink">
                        待配置密钥
                      </Stamp>
                    ) : null}
                  </div>
                  <p className="ps-ui-micro mt-1 mb-0 text-[var(--ink-muted)]">
                    {connected && status.accountLabel ? status.accountLabel : provider.scope}
                  </p>
                </div>

                {connected ? (
                  <div className="flex items-center gap-2">
                    <ArictiaButton tone="zone" onClick={onSyncNow} disabled={syncing}>
                      {syncing ? "同步中…" : "立即同步"}
                    </ArictiaButton>
                    <button
                      type="button"
                      onClick={onDisconnect}
                      className="min-h-[44px] border border-[var(--border-control)] bg-transparent px-3 ps-ui-micro text-[var(--ink-secondary)] cursor-pointer"
                    >
                      断开
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleConnect(provider.id)}
                    className="min-h-[44px] border border-[var(--border-control)] bg-transparent px-3.5 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
                  >
                    连接
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-2 flex items-center justify-between ps-ui-micro ps-tabular text-[var(--ink-muted)]">
          <span>待上传操作：{status.pendingOpsCount} 条</span>
          <span>最近同步：{status.lastSyncAt ?? "尚未同步"}</span>
        </div>
      </section>

      {/* Local Backup Export / Import (always available offline!) */}
      <section className="mt-8 border-t border-[var(--ink-primary)] pt-3">
        <h2 className="m-0 mb-3 ps-ui-micro text-[var(--ink-muted)]">本地备份（完全离线可用）</h2>
        <div className="flex flex-col divide-y divide-[var(--row-rule-l3)]">
          {[
            {
              label: "导出 JSON 全量记录",
              note: "书目元信息、进度、划线、备忘与 D93 按书偏好",
              action: onExportJson,
            },
            {
              label: "导出 Markdown 笔记手账",
              note: "按书分组的可读纯文本笔记档案",
              action: onExportMarkdown,
            },
            {
              label: "导出 ZIP 完整打包",
              note: "合并 JSON 与 Markdown 便携归档",
              action: onExportZip,
            },
            {
              label: "从本地备份恢复",
              note: "导入 .json 或 .zip，自动校验并提示冲突",
              action: onImportBackup,
            },
          ].map((row) => (
            <button
              key={row.label}
              type="button"
              onClick={row.action}
              className="flex min-h-[56px] w-full items-center justify-between gap-3 border-0 bg-transparent px-0 text-left cursor-pointer"
            >
              <div className="min-w-0">
                <div className="ps-ui-micro text-[var(--ink-primary)]">{row.label}</div>
                <div className="mt-0.5 ps-ui-micro text-[var(--ink-muted)]">{row.note}</div>
              </div>
              <Icon name="chevron-right" size={14} className="text-[var(--ink-muted)]" />
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
