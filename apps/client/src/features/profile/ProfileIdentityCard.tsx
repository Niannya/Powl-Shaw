import { Icon, MoonWindowAvatar } from "@/components/primitives";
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
  const account = session?.authenticated ? session : null;
  const accountName = account?.displayName.trim() || account?.username.trim() || "破晓账号";
  return (
    <div>
      <header className="grid min-h-[56px] grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1 border-b border-[var(--border-hair)]">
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
      <button
        type="button"
        className="profile-identity"
        onClick={account ? onAccount : onOpenLogin}
        aria-label={account ? `管理账号，${accountName}` : "登录或注册破晓账号"}
      >
        {account ? (
          <MoonWindowAvatar guest={false} src={account.avatarUrl} name={accountName} size={52} />
        ) : (
          <MoonWindowAvatar guest={true} name="" size={52} />
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="ps-display-title min-w-0 truncate text-[18px] leading-tight">
              {account ? accountName : "本机书架"}
            </span>
            {account ? (
              <span className="profile-hint shrink-0">破晓成员</span>
            ) : (
              <span className="profile-signin ml-auto inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap">
                登录 / 注册
                <Icon name="chevron-right" size={16} />
              </span>
            )}
          </span>
          <span className="profile-hint mt-1 block truncate">
            {account
              ? account.bio || account.primaryPenName || account.username
              : "登录后可参与共读和讨论"}
          </span>
        </span>
        {account && <Icon name="chevron-right" size={17} className="shrink-0" />}
      </button>
    </div>
  );
}
