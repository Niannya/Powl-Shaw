export interface AvatarProps {
  readonly nickname: string;
  readonly avatarUrl?: string | null | undefined;
  readonly size?: 24 | 32 | 44 | 96;
}

/** A decorative portrait adjacent to its accessible name. Keep the same box before paint. */
export function Avatar({ nickname, avatarUrl, size = 24 }: AvatarProps) {
  const valid =
    avatarUrl &&
    /^\/api\/media\/avatars\/[a-z0-9_-]{2,32}\/[a-f0-9]{64}-(96|192|512)\.webp$/u.test(avatarUrl);
  const src = valid
    ? avatarUrl.replace(/-(96|192|512)\.webp$/u, size === 96 ? "-192.webp" : "-96.webp")
    : null;
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, padding: size === 96 ? 3 : size >= 32 ? 2 : 0 }}
      className={`ps-avatar inline-flex shrink-0 self-center rounded-full bg-[var(--bg-sheet)] ${size >= 32 ? "border border-[var(--border-subtle-strong)]" : ""}`}
    >
      <span
        style={{ fontSize: Math.max(12, Math.round(size * 0.46)) }}
        className="flex h-full w-full items-center justify-center overflow-hidden rounded-full border border-[var(--border-hair)] bg-[var(--bg-whisper)] font-[family-name:var(--font-display-serif)] leading-none text-[var(--ink-secondary)] hover:border-[var(--border-control)] [a:focus-visible_&]:border-[var(--border-control)] [a:hover_&]:border-[var(--border-control)] [button:focus-visible_&]:border-[var(--border-control)]"
      >
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element -- WebP variants are already sized and immutable.
          <img
            alt=""
            src={src}
            width={size}
            height={size}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover"
          />
        ) : (
          Array.from(nickname.trim())[0]
        )}
      </span>
    </span>
  );
}
