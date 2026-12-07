import { createFileRoute } from "@tanstack/react-router";
import { getAuthenticatedUserId } from "@/server/session-auth";
import { checkFirebaseAdminStatus, queryRtdb, writeFirebaseAdmin } from "@/server/xseries-service-account";

const json = (body: unknown, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});
const safeKey = (value: string) => value.replace(/[.#$[\]/]/g, "_");

export const Route = createFileRoute("/api/notifications")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const userId = await getAuthenticatedUserId(request).catch(() => null);
        if (!userId) return json({ ok: false, error: "Sign in to view notifications." }, 401);
        if (!checkFirebaseAdminStatus().hasServiceAccount)
          return json({ ok: false, error: "Notification storage is not configured." }, 503);
        try {
          const uid = safeKey(userId);
          const [raw, state] = await Promise.all([
            queryRtdb(`notifications/${uid}`) as Promise<Record<string, Record<string, unknown>> | null>,
            queryRtdb(`notificationState/${uid}`) as Promise<Record<string, { read?: boolean; deleted?: boolean }> | null>,
          ]);
          const notifications = Object.values(raw || {}).filter((item) => !state?.[safeKey(String(item.id || ""))]?.deleted);
          return json({ ok: true, notifications, state: state || {} });
        } catch (error) {
          console.error("[Notifications API] Read failed:", error instanceof Error ? error.message : "unknown");
          return json({ ok: false, error: "Could not load notifications." }, 503);
        }
      },
      PATCH: async ({ request }) => {
        const userId = await getAuthenticatedUserId(request).catch(() => null);
        if (!userId) return json({ ok: false, error: "Sign in to update notifications." }, 401);
        if (!checkFirebaseAdminStatus().hasServiceAccount)
          return json({ ok: false, error: "Notification storage is not configured." }, 503);
        const body = await request.json().catch(() => ({})) as { ids?: unknown };
        const uid = safeKey(userId);
        try {
          const [raw, existingState] = await Promise.all([
            queryRtdb(`notifications/${uid}`) as Promise<Record<string, Record<string, unknown>> | null>,
            queryRtdb(`notificationState/${uid}`) as Promise<Record<string, { read?: boolean; deleted?: boolean }> | null>,
          ]);
          const patch: Record<string, unknown> = {};
          for (const [key, item] of Object.entries(raw || {})) {
            if (!existingState?.[safeKey(String(item.id || key))]?.deleted)
              patch[`notifications/${uid}/${safeKey(key)}/read`] = true;
          }
          const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string" && id.length <= 200) : [];
          for (const id of ids) {
            if (existingState?.[safeKey(id)]?.deleted) continue;
            patch[`notificationState/${uid}/${safeKey(id)}/read`] = true;
          }
          if (Object.keys(patch).length) await writeFirebaseAdmin("", patch, "PATCH");
          return json({ ok: true, markedRead: Object.keys(patch).length });
        } catch (error) {
          console.error("[Notifications API] Mark read failed:", error instanceof Error ? error.message : "unknown");
          return json({ ok: false, error: "Could not mark notifications as read." }, 503);
        }
      },
      DELETE: async ({ request }) => {
        const userId = await getAuthenticatedUserId(request).catch(() => null);
        if (!userId) return json({ ok: false, error: "Sign in to delete notifications." }, 401);
        if (!checkFirebaseAdminStatus().hasServiceAccount)
          return json({ ok: false, error: "Notification storage is not configured." }, 503);
        const body = await request.json().catch(() => null) as { id?: unknown } | null;
        const id = typeof body?.id === "string" ? body.id.trim() : "";
        if (!id || id.length > 200) return json({ ok: false, error: "Invalid notification ID." }, 400);
        try {
          const uid = safeKey(userId);
          await writeFirebaseAdmin(`notificationState/${uid}/${safeKey(id)}`, {
            deleted: true, deleted_at: new Date().toISOString(),
          }, "PUT");
          return json({ ok: true });
        } catch (error) {
          console.error("[Notifications API] Delete failed:", error instanceof Error ? error.message : "unknown");
          return json({ ok: false, error: "Could not delete this notification." }, 503);
        }
      },
    },
  },
});
