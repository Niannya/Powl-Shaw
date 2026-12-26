import { Icon, MoonWindowAvatar, PaperCard, Stamp } from "@/components/primitives";
import type { ProfileDashboardViewProps } from "./ProfileDashboardView";

type Props = Pick<
  ProfileDashboardViewProps,
  "session" | "isDark" | "onToggleDark" | "inbox" | "onOpenLogin"
> & {
  onInbox: () => void;
  onAccount: () => void;
};

export function ProfileIdentityCard({
  session,
  isDark,
  onToggleDark,
  inbox,
  onOpenLogin,
  onInbox,
  onAccount,
}: Props) {
  const unread = inbox.filter((item) => !item.read).length;
  return (
    <div>
      <header className="mb-4 grid min-h-[56px] grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1 border-b border-[var(--border-hair)]">
        <h1 className="ps-display-title min-w-0 truncate text-[22px] leading-none">我的</h1>
        <button
          className="profile-icon"
          aria-label={isDark ? "切换到日间" : "切换到夜间"}
          onClick={onToggleDark}
        >
          <Icon name={isDark ? "sun" : "moon"} size={19} />
        </button>
        <button
          className="profile-icon relative"
          aria-label={unread ? `站内消息，${unread} 条未读` : "站内消息"}
          onClick={onInbox}
        >
          <Icon name="bell" size={19} />
          {unread > 0 && (
            <span className="profile-badge" aria-hidden>
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </button>
      </header>
      <PaperCard className="profile-identity-card">
        {session?.authenticated ? (
          <button
            className="profile-identity"
            onClick={onAccount}
            aria-label={`管理账号，${session.displayName}`}
          >
            <MoonWindowAvatar src={session.avatarUrl} name={session.displayName} size={52} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span className="ps-display-title truncate text-[18px]">{session.displayName}</span>
                <Stamp tone="vermilion">破晓成员</Stamp>
              </span>
              <span className="profile-hint mt-1 block truncate">
                {session.bio || session.primaryPenName || session.username}
              </span>
            </span>
            <Icon name="chevron-right" size={17} className="shrink-0" />
          </button>
        ) : (
          <button
            onClick={onOpenLogin}
            className="profile-identity"
            aria-label="登录或注册破晓账号"
          >
            <MoonWindowAvatar name="破" size={46} />
            <span className="min-w-0 flex-1">
              <span className="ps-display-title block text-[17px]">本机私人书架</span>
              <span className="profile-hint mt-1 block text-balance">
                登录后使用共读、书友圈与展厅
              </span>
            </span>
            <span className="profile-signin">登录 / 注册</span>
          </button>
        )}
      </PaperCard>
    </div>
  );
}
