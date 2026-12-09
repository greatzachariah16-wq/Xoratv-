import { useEffect, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, ShieldCheck, LifeBuoy, Trash2 } from "lucide-react";
import { notificationsQuery, markNotificationsAsRead, deleteNotification } from "@/lib/api";
import { useAuth } from "@/hooks/useAuth";
import { AppShell } from "@/components/xora/AppShell";
import { UserAvatar } from "@/components/xora/UserAvatar";
import { CopyButton } from "@/components/xora/ui/CopyButton";
import { EmptyState } from "@/components/xora/EmptyState";
import { RowSkeleton } from "@/components/xora/Skeletons";
import { timeAgo } from "@/lib/format";
import "@/components/chat/chatcn-xora.css";

export const Route = createFileRoute("/notifications")({
  head: () => ({
    meta: [
      { title: "Notifications — Xora" },
      { name: "description", content: "Likes, comments and support replies on Xora." },
      { property: "og:title", content: "Notifications — Xora" },
      { property: "og:description", content: "Your latest Xora activity." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: NotificationsPage,
});

const COPY: Record<string, string> = {
  like: "liked your post",
  comment: "commented on your post",
  follow: "started following you",
  support_reply: "replied to your support ticket",
  system: "sent an important update",
};

function NotificationsPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { data, isPending } = useQuery(notificationsQuery(user?.id));

  const swipeStartX = useRef<number | null>(null);
  const [expandedNotificationIds, setExpandedNotificationIds] = useState<Set<string>>(() => new Set());
  const toggleNotificationMessage = (id: string) => {
    setExpandedNotificationIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  useEffect(() => {
    if (!user?.id || !data?.length) return;
    const unreadIds = data.filter((notification) => !notification.read).map((notification) => notification.id);
    if (!unreadIds.length) return;
    let active = true;
    void markNotificationsAsRead(user.id, data.map((notification) => notification.id))
      .then(() => {
        if (active) return queryClient.invalidateQueries({ queryKey: ["notifications", user.id] });
        return undefined;
      })
      .catch((error) => console.warn("[Notifications] Could not mark all as read:", error));
    return () => { active = false; };
  }, [user?.id, data, queryClient]);

  const handleDeleteNotification = async (id: string) => {
    try {
      await deleteNotification(id, user?.id || "");
      await queryClient.invalidateQueries({ queryKey: ["notifications", user?.id] });
    } catch (error) {
      console.warn("[Notifications] Delete failed:", error);
    }
  };

  return (
    <AppShell>
      <div className="xora-alerts-heading">
        <h1 className="font-display text-2xl font-semibold tracking-tight">Alerts</h1>
        <p className="mt-1 text-sm text-muted-foreground">Likes, comments, follows and important updates.</p>
      </div>

      <div className="mt-5 space-y-3">
        {!user ? (
          <EmptyState
            icon={Bell}
            title="Sign in to see activity"
            description="Likes, comments and support replies land here once you have an account."
            action={
              <Link
                to="/auth"
                className="press inline-flex rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
              >
                Sign in
              </Link>
            }
          />
        ) : isPending ? (
          <>
            <RowSkeleton />
            <RowSkeleton />
          </>
        ) : !data?.length ? (
          <EmptyState
            icon={Bell}
            title="All quiet"
            description="When people like, comment, follow or support team responds, it shows up here."
          />
        ) : (
          data.map((item) => {
            const isSupport =
              item.kind === "support_reply" || item.actor_id === "xora_support_admin";
            const isSystem = item.kind === "system" || item.actor_id === "xora_system";
            const clickId = item.message?.match(/\b[a-f0-9]{32}\b/i)?.[0] || "";
            return (
              <div key={item.id} className="xora-alert-float-wrap xora-chat-float-wrap xora-chat-float-wrap--wide touch-pan-y"
                onPointerDown={(event) => { if (event.pointerType === "touch") swipeStartX.current = event.clientX; }}
                onPointerUp={(event) => {
                  if (swipeStartX.current === null) return;
                  const distance = swipeStartX.current - event.clientX;
                  swipeStartX.current = null;
                  if (distance > 72) void handleDeleteNotification(item.id);
                }}
                onPointerCancel={() => { swipeStartX.current = null; }}>
              <div
                className={`xora-alert-row xora-chat-float-surface flex items-start gap-3 rounded-2xl p-3.5 transition-colors ${
                  isSupport ? "xora-alert-row--support" : ""
                }`}
              >
                {isSupport || isSystem ? (
                  <div className="grid size-10 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground font-bold shadow-[0_3px_10px_rgba(42,31,26,0.08)]">
                    {isSupport ? <ShieldCheck className="size-5" /> : <Bell className="size-5" />}
                  </div>
                ) : (
                  <UserAvatar
                    path={item.actor?.avatar_url}
                    name={item.actor?.display_name}
                    size={40}
                  />
                )}
                <div className="min-w-0 flex-1 text-sm">
                  <p className="leading-snug">
                    <span className="font-semibold text-foreground">
                      {isSupport
                        ? "Xora Support Team"
                        : isSystem
                          ? "XoraTV"
                          : item.actor?.display_name || item.actor?.username || "Someone"}
                    </span>{" "}
                    <span className="text-muted-foreground">
                      {COPY[item.kind] ?? "sent you an alert"}
                    </span>
                  </p>
                  {item.message ? (
                    <button
                      type="button"
                      onClick={() => toggleNotificationMessage(item.id)}
                      aria-expanded={expandedNotificationIds.has(item.id)}
                      className="mt-1 block w-full rounded-xl border border-border/40 bg-background/60 p-2.5 text-left text-xs font-medium text-foreground/90 shadow-[inset_0_1px_2px_rgba(42,31,26,0.035)] transition hover:bg-background"
                    >
                      {expandedNotificationIds.has(item.id) ? (
                        <span className="whitespace-pre-wrap break-words">{item.message}</span>
                      ) : (
                        <span className="text-muted-foreground">Tap to read message</span>
                      )}
                    </button>
                  ) : null}
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {timeAgo(item.created_at)}
                  </span>
                </div>
                {clickId ? (
                  <CopyButton value={clickId} label="Copy click ID" className="min-h-9 shrink-0 rounded-full px-3 text-[10px]" />
                ) : isSupport ? (
                  <Link
                    to="/support"
                    className="press shrink-0 rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground shadow-sm flex items-center gap-1"
                  >
                    <LifeBuoy className="size-3" /> View Ticket
                  </Link>
                ) : item.post_id ? (
                  <Link
                    to="/video/$postId"
                    params={{ postId: item.post_id }}
                    className="press shrink-0 rounded-full bg-secondary px-3 py-1.5 text-xs font-semibold"
                  >
                    View
                  </Link>
                ) : null}
                <button
                  type="button"
                  aria-label="Delete notification"
                  title="Delete notification or swipe left"
                  onClick={() => void handleDeleteNotification(item.id)}
                  className="ml-1 grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="size-4" />
                </button>
              </div>
              </div>
            );
          })
        )}
      </div>
    </AppShell>
  );
}
