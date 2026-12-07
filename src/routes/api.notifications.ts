import { createFileRoute } from "@tanstack/react-router";
import { getAuthenticatedUserId } from "@/server/session-auth";
import { supabaseRest } from "@/server/supabase-rest";

type NotificationRow = {
  id: string; user_id: string; actor_id: string | null; kind: string;
  post_id: string | null; message: string | null; read: boolean; created_at: string;
};
type StateRow = { notification_id: string; read: boolean; deleted: boolean };

const json = (body: unknown, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});

export const Route = createFileRoute("/api/notifications")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const userId = await getAuthenticatedUserId(request).catch(() => null);
        if (!userId) return json({ ok: false, error: "Sign in to view notifications." }, 401);
        try {
          const [notifications, state] = await Promise.all([
            supabaseRest<NotificationRow[]>(`xora_notifications?user_id=eq.${encodeURIComponent(userId)}&select=*&order=created_at.desc`),
            supabaseRest<StateRow[]>(`xora_notification_state?user_id=eq.${encodeURIComponent(userId)}&select=notification_id,read,deleted`),
          ]);
          const stateMap = Object.fromEntries((state || []).map((item) => [item.notification_id, item]));
          const visible = (notifications || []).filter((item) => !stateMap[item.id]?.deleted);
          return json({ ok: true, notifications: visible, state: stateMap });
        } catch (error) {
          console.error("[Notifications API] Read failed:", error instanceof Error ? error.message : "unknown");
          return json({ ok: false, error: "Could not load notifications." }, 503);
        }
      },
      PATCH: async ({ request }) => {
        const userId = await getAuthenticatedUserId(request).catch(() => null);
        if (!userId) return json({ ok: false, error: "Sign in to update notifications." }, 401);
        const body = await request.json().catch(() => ({})) as { ids?: unknown };
        const ids = Array.isArray(body.ids)
          ? [...new Set(body.ids.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 200))]
          : [];
        if (!ids.length) return json({ ok: true, markedRead: 0 });
        try {
          const rows = ids.map((notification_id) => ({
            user_id: userId, notification_id, read: true, deleted: false, updated_at: new Date().toISOString(),
          }));
          await supabaseRest("xora_notification_state?on_conflict=user_id,notification_id", {
            method: "POST",
            headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
            body: JSON.stringify(rows),
          });
          await supabaseRest(`xora_notifications?user_id=eq.${encodeURIComponent(userId)}&id=in.(${ids.map(encodeURIComponent).join(",")})`, {
            method: "PATCH", body: JSON.stringify({ read: true }),
          });
          return json({ ok: true, markedRead: ids.length });
        } catch (error) {
          console.error("[Notifications API] Mark read failed:", error instanceof Error ? error.message : "unknown");
          return json({ ok: false, error: "Could not mark notifications as read." }, 503);
        }
      },
      DELETE: async ({ request }) => {
        const userId = await getAuthenticatedUserId(request).catch(() => null);
        if (!userId) return json({ ok: false, error: "Sign in to delete notifications." }, 401);
        const body = await request.json().catch(() => null) as { id?: unknown } | null;
        const id = typeof body?.id === "string" ? body.id.trim() : "";
        if (!id || id.length > 200) return json({ ok: false, error: "Invalid notification ID." }, 400);
        try {
          await supabaseRest("xora_notification_state?on_conflict=user_id,notification_id", {
            method: "POST",
            headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
            body: JSON.stringify({
              user_id: userId, notification_id: id, read: true, deleted: true, updated_at: new Date().toISOString(),
            }),
          });
          return json({ ok: true });
        } catch (error) {
          console.error("[Notifications API] Delete failed:", error instanceof Error ? error.message : "unknown");
          return json({ ok: false, error: "Could not delete this notification." }, 503);
        }
      },
    },
  },
});
