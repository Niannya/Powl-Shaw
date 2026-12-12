"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArictiaButton } from "@/components/primitives/ArictiaButton";
import { Avatar } from "@/components/primitives/Avatar";
import { PROFILE_COPY as copy } from "@/config/profile-copy";
import {
  ACCOUNT_AVATAR_ACCEPT,
  ACCOUNT_AVATAR_MAX_BYTES,
  PROFILE_SLUG,
  fieldClass,
  lineClass,
  type ProfileSettings,
} from "@/lib/ui/account-profile";

export function AccountProfileEditor({ initial }: { initial: ProfileSettings }) {
  const router = useRouter();
  const [settings, setSettings] = useState(initial);
  const { profile, version, bio, defaultMarkPublic, askbox, pens } = settings;
  const [storedSlug, setStoredSlug] = useState(initial.profile.slug);
  const [checked, setChecked] = useState<{ slug: string; available: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const validSlug = PROFILE_SLUG.test(profile.slug);
  const available =
    profile.slug === storedSlug ? true : checked?.slug === profile.slug ? checked.available : null;
  useEffect(() => {
    if (!PROFILE_SLUG.test(profile.slug) || profile.slug === storedSlug) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetch(`/api/profile?slug=${encodeURIComponent(profile.slug)}`, {
        signal: controller.signal,
        cache: "no-store",
      })
        .then(async (resp) => {
          if (resp.ok) {
            const result: { available: boolean } = await resp.json();
            if (!controller.signal.aborted)
              setChecked({ slug: profile.slug, available: result.available });
          }
        })
        .catch(() => {});
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [profile.slug, storedSlug]);

  const replace = <K extends keyof typeof profile>(key: K, value: string) =>
    setSettings((prev) => ({ ...prev, profile: { ...prev.profile, [key]: value } }));
  async function save(avatar?: File | null) {
    if (busy) return;
    if (
      avatar &&
      (!ACCOUNT_AVATAR_ACCEPT.split(",").includes(avatar.type) ||
        avatar.size > ACCOUNT_AVATAR_MAX_BYTES)
    ) {
      setNotice(copy.invalidImage);
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      let res: Response;
      if (avatar === undefined) {
        res = await fetch("/api/profile", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            expectedVersion: version,
            nickname: profile.nickname,
            signature: profile.signature,
            slug: profile.slug,
            bio,
            defaultMarkPublic,
            askbox,
            hiddenPenSlugs: pens.filter((p) => !p.shown).map((p) => p.slug),
          }),
        });
      } else if (avatar === null) {
        res = await fetch(`/api/profile/avatar?expectedVersion=${version}`, { method: "DELETE" });
      } else {
        const form = new FormData();
        form.set("avatar", avatar);
        form.set("expectedVersion", String(version));
        res = await fetch("/api/profile/avatar", { method: "POST", body: form });
      }
      const data: { profile: typeof profile; version: number; error?: string } = await res.json();
      if (!res.ok) {
        setNotice(
          data.error === "slug_collision"
            ? copy.unavailable
            : res.status === 409
              ? copy.conflict
              : res.status === 413 || data.error?.startsWith("avatar_")
                ? copy.invalidImage
                : copy.error,
        );
        return;
      }
      setStoredSlug(data.profile.slug);
      setSettings((prev) => ({
        ...prev,
        version: data.version,
        profile:
          avatar === undefined
            ? data.profile
            : { ...prev.profile, avatarUrl: data.profile.avatarUrl },
      }));
      setNotice(copy.saved);
      router.refresh();
    } catch {
      setNotice(copy.error);
    } finally {
      setBusy(false);
    }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save();
  };
  const valid =
    profile.nickname.trim() &&
    Array.from(profile.nickname.trim()).length <= 24 &&
    Array.from(profile.signature).length <= 60 &&
    Array.from(bio).length <= 800 &&
    validSlug &&
    available !== false;
  const section = "border-t border-[var(--border-hair)] py-6 space-y-3";
  const hint = "text-sm font-medium text-[var(--ink-muted)]";
  const title = "font-[family-name:var(--font-display-serif)] text-xl text-[var(--ink-primary)]";
  return (
    <form
      className="mx-auto w-full max-w-[56rem] border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-5 py-7 sm:p-10"
      onSubmit={submit}
    >
      <header className="mb-7 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-[family-name:var(--font-display-serif)] text-3xl">{copy.edit}</h1>
        <Link className="ps-spine-action" href={`/authors/${storedSlug}`}>
          {copy.home}
        </Link>
      </header>
      <fieldset disabled={busy} className="grid min-w-0 gap-8 sm:grid-cols-[11rem_minmax(0,1fr)]">
        <section className="flex flex-col items-start gap-3">
          <h2 className={title}>{copy.avatar}</h2>
          <div className="flex flex-wrap items-end gap-3">
            {([96, 32, 24] as const).map((size) => (
              <Avatar
                key={size}
                nickname={profile.nickname}
                avatarUrl={profile.avatarUrl}
                size={size}
              />
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="ps-spine-action" onClick={() => file.current?.click()}>
              {copy.replace}
            </button>
            {profile.avatarUrl ? (
              <button type="button" className="ps-spine-action" onClick={() => void save(null)}>
                {copy.remove}
              </button>
            ) : null}
            <input
              type="file"
              hidden
              aria-label={copy.avatar}
              ref={file}
              accept={ACCOUNT_AVATAR_ACCEPT}
              onChange={(e) => {
                const chosen = e.currentTarget.files?.[0];
                if (chosen) void save(chosen);
                e.currentTarget.value = "";
              }}
            />
          </div>
          <p className={hint}>{copy.avatarHint}</p>
        </section>
        <div className="min-w-0 space-y-5">
          <label className="block">
            {copy.nickname}
            <input
              className={fieldClass}
              required
              value={profile.nickname}
              onChange={(e) => replace("nickname", e.target.value)}
            />
            <span className={hint}>
              {copy.nicknameHelp}　{Array.from(profile.nickname).length}/24
            </span>
          </label>
          <label className="block">
            {copy.slug}
            <span className="flex items-center gap-1">
              <span className={hint}>/authors/</span>
              <input
                className={fieldClass}
                required
                autoCapitalize="none"
                spellCheck={false}
                value={profile.slug}
                maxLength={32}
                onChange={(e) => replace("slug", e.target.value)}
              />
            </span>
            <span className={hint} aria-live="polite">
              {!validSlug
                ? copy.slugHelp
                : available === null
                  ? copy.checking
                  : available
                    ? copy.available
                    : copy.unavailable}
            </span>
          </label>
          <label className="block">
            {copy.signature}
            <input
              className={fieldClass}
              value={profile.signature}
              onChange={(e) => replace("signature", e.target.value)}
            />
            <span className={hint}>{Array.from(profile.signature).length}/60</span>
          </label>
          <label className="block">
            {copy.bio}
            <textarea
              className={fieldClass}
              rows={5}
              value={bio}
              onChange={(e) => setSettings({ ...settings, bio: e.target.value })}
            />
            <span className={hint}>{Array.from(bio).length}/800</span>
          </label>
          <section className={section}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className={title}>{copy.display}</h2>
              <Link className="ps-spine-action" href="/desk/pen-names">
                {copy.penTitle}
              </Link>
            </div>
            <p className={hint}>{pens.length ? copy.hiddenHint : copy.emptyPens}</p>
            <div className="flex flex-wrap gap-x-6">
              {pens.map((pen) => (
                <label key={pen.slug} className={lineClass}>
                  <input
                    type="checkbox"
                    checked={pen.shown}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        pens: pens.map((p) =>
                          p.slug === pen.slug ? { ...p, shown: e.target.checked } : p,
                        ),
                      })
                    }
                  />
                  {pen.name}
                </label>
              ))}
            </div>
          </section>
          {pens.length ? (
            <section className={section}>
              <h2 className={title}>{copy.ask}</h2>
              <div className="flex flex-wrap gap-x-6">
                <label className={lineClass}>
                  <input
                    type="checkbox"
                    checked={askbox.enabled}
                    onChange={(e) =>
                      setSettings({ ...settings, askbox: { ...askbox, enabled: e.target.checked } })
                    }
                  />
                  {copy.enabled}
                </label>
                <label className={lineClass}>
                  <input
                    type="checkbox"
                    disabled={!askbox.enabled}
                    checked={askbox.allowAnonymous}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        askbox: { ...askbox, allowAnonymous: e.target.checked },
                      })
                    }
                  />
                  {copy.anonymous}
                </label>
              </div>
              <label>
                {copy.recipient}
                <select
                  className={fieldClass}
                  value={askbox.penSlug ?? ""}
                  onChange={(e) =>
                    setSettings({ ...settings, askbox: { ...askbox, penSlug: e.target.value } })
                  }
                >
                  {pens.map((p) => (
                    <option key={p.slug} value={p.slug}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </section>
          ) : null}
          <section className={section}>
            <h2 className={title}>{copy.wall}</h2>
            <label className={lineClass}>
              <input
                type="checkbox"
                checked={defaultMarkPublic}
                onChange={(e) => setSettings({ ...settings, defaultMarkPublic: e.target.checked })}
              />
              {copy.publicMark}
            </label>
          </section>
        </div>
      </fieldset>
      <footer className="flex flex-wrap items-center justify-end gap-5 border-t border-[var(--border-hair)] pt-5">
        <p role="status">{busy ? copy.busy : notice}</p>
        <ArictiaButton disabled={busy || !valid} type="submit">
          {copy.save}
        </ArictiaButton>
      </footer>
    </form>
  );
}
