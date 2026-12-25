import { useState } from "react";
import { ArictiaButton, BrandMark, Icon, WarmDialog } from "@/components/primitives";
import type { SearchHit } from "@/ports/types";

export function NativeAuthModal({
  open,
  onClose,
  onLogin,
  onRegister,
}: Readonly<{
  open: boolean;
  onClose: () => void;
  onLogin: (input: { identifier: string; password: string }) => Promise<void>;
  onRegister: (input: {
    inviteCode: string;
    username: string;
    password: string;
    displayName: string;
  }) => Promise<void>;
}>) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <WarmDialog
      open={open}
      onClose={onClose}
      title={mode === "login" ? "登录破晓账号" : "邀请码注册破晓账号"}
      subtitle="100% 客户端原生验证，直签设备令牌，零网页跳转"
    >
      <div className="mb-4 grid grid-cols-2 gap-1 rounded-[10px] bg-[var(--bg-whisper)] p-1">
        <button
          type="button"
          onClick={() => {
            setMode("login");
            setError(null);
          }}
          className={`ps-ui-label rounded-[8px] border-0 py-1.5 text-[13px] cursor-pointer ${
            mode === "login"
              ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
              : "bg-transparent text-[var(--ink-muted)]"
          }`}
        >
          账号登录
        </button>
        <button
          type="button"
          onClick={() => {
            setMode("register");
            setError(null);
          }}
          className={`ps-ui-label rounded-[8px] border-0 py-1.5 text-[13px] cursor-pointer ${
            mode === "register"
              ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
              : "bg-transparent text-[var(--ink-muted)]"
          }`}
        >
          邀请码注册
        </button>
      </div>

      {error ? (
        <div className="ps-ui-label mb-3 rounded-[10px] border border-[color-mix(in_oklab,var(--accent-vermilion)_38%,transparent)] bg-[var(--surface-diff-del)] px-3 py-2 text-[12.5px] text-[var(--accent-vermilion-ink)]">
          {error}
        </div>
      ) : null}

      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          setBusy(true);
          try {
            if (mode === "login") {
              await onLogin({ identifier: identifier.trim(), password });
            } else {
              await onRegister({
                inviteCode: inviteCode.trim(),
                username: identifier.trim(),
                password,
                displayName: displayName.trim() || identifier.trim(),
              });
            }
            setPassword("");
            onClose();
          } catch (err) {
            setError(err instanceof Error ? err.message : "操作失败，请稍后重试");
          } finally {
            setBusy(false);
          }
        }}
      >
        {mode === "register" ? (
          <input
            type="text"
            required
            value={inviteCode}
            onChange={(e) => setInviteCode(e.target.value)}
            placeholder="破晓邀请码"
            className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2.5 text-[14px]"
          />
        ) : null}
        <input
          type="text"
          required
          autoComplete="username"
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
          placeholder={mode === "login" ? "用户名或邮箱" : "设置用户名"}
          className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2.5 text-[14px]"
        />
        {mode === "register" ? (
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="显示昵称（选填）"
            className="rounded-[10px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3 py-2.5 text-[14px]"
          />
        ) : null}
        <input
          type="password"
          required
          autoComplete={mode === "login" ? "current-password" : "new-password"}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="密码"
          className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2.5 text-[14px]"
        />
        <div className="mt-2 flex justify-end">
          <ArictiaButton type="submit" disabled={busy}>
            {busy ? "提交中…" : mode === "login" ? "登录破晓" : "完成注册"}
          </ArictiaButton>
        </div>
      </form>
    </WarmDialog>
  );
}

export function GlobalSearchDialog({
  open,
  onClose,
  onSearch,
  onOpenHit,
}: Readonly<{
  open: boolean;
  onClose: () => void;
  onSearch: (query: string) => Promise<readonly SearchHit[]>;
  onOpenHit: (hit: SearchHit) => void;
}>) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<readonly SearchHit[]>([]);
  const [busy, setBusy] = useState(false);

  return (
    <WarmDialog
      open={open}
      onClose={onClose}
      title="跨书全文检索"
      subtitle="基于本机 SQLite FTS5 全文索引，毫秒定位任意藏书段落"
      widthClass="w-[min(560px,calc(100vw-24px))]"
    >
      <form
        className="mb-3 flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!query.trim()) return;
          setBusy(true);
          try {
            setHits(await onSearch(query.trim()));
          } finally {
            setBusy(false);
          }
        }}
      >
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索全部电子书正文关键词…"
          className="min-w-0 flex-1 rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[14px]"
          autoFocus
        />
        <button
          type="submit"
          className="ps-ui-label shrink-0 rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-4 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
        >
          {busy ? "检索中" : "搜索"}
        </button>
      </form>

      {hits.length === 0 ? (
        <p className="ps-ui-label py-10 text-center text-[13px] text-[var(--ink-muted)]">
          {query.trim() ? "没有找到匹配内容" : "输入人物名、短语或句子进行全库 FTS5 检索"}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {hits.map((hit, i) => (
            <button
              key={`${hit.bookId}-${hit.chapterIndex}-${hit.paragraphIndex}-${i}`}
              type="button"
              onClick={() => {
                onOpenHit(hit);
                onClose();
              }}
              className="flex flex-col gap-1 rounded-[11px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3 text-left cursor-pointer hover:border-[var(--accent-vermilion)]"
            >
              <div className="flex items-center justify-between text-[12px]">
                <span className="ps-display-title text-[var(--ink-primary)]">
                  《{hit.bookTitle}》
                </span>
                <span className="ps-ui-label text-[var(--accent-vermilion-ink)]">
                  {hit.chapterTitle}
                </span>
              </div>
              <p className="ps-prose m-0 text-[13px] leading-relaxed text-[var(--ink-secondary)]">
                {hit.snippet}
              </p>
            </button>
          ))}
        </div>
      )}
    </WarmDialog>
  );
}

export function PrivacyLockCurtain({
  locked,
  privacyMaskOnly,
  onVerifyPin,
  onUnlocked,
}: Readonly<{
  locked: boolean;
  privacyMaskOnly: boolean;
  onVerifyPin: (pin: string) => Promise<boolean>;
  onUnlocked: () => void;
}>) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState(false);

  if (!locked && !privacyMaskOnly) return null;

  return (
    <div className="fixed inset-0 z-[90] flex flex-col items-center justify-center bg-[var(--bg-page)] px-6 text-center text-[var(--ink-primary)]">
      <BrandMark size={48} className="mb-4" />
      <h1 className="ps-display-title m-0 text-[22px]">破晓 · 素纸隐私保护</h1>
      {locked ? (
        <form
          className="mt-6 flex w-full max-w-[280px] flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await onVerifyPin(pin);
            if (ok) {
              setPin("");
              setError(false);
              onUnlocked();
            } else {
              setError(true);
            }
          }}
        >
          <input
            type="password"
            inputMode="numeric"
            value={pin}
            onChange={(e) => {
              setPin(e.target.value);
              setError(false);
            }}
            placeholder="输入应用锁 PIN"
            className="rounded-[12px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] px-4 py-3 text-center text-[16px] tracking-[0.25em]"
            autoFocus
          />
          {error ? (
            <span className="ps-ui-label text-[12px] text-[var(--accent-vermilion-ink)]">
              PIN 不正确，请重试
            </span>
          ) : null}
          <button
            type="submit"
            className="ps-ui-label inline-flex items-center justify-center gap-1.5 rounded-[12px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] py-2.5 text-[14px] text-[var(--bg-sheet)] cursor-pointer"
          >
            <Icon name="unlock" size={16} />
            解锁书架
          </button>
        </form>
      ) : (
        <p className="ps-ui-label mt-2 text-[13px] text-[var(--ink-muted)]">
          返回应用后自动恢复阅读画面
        </p>
      )}
    </div>
  );
}
