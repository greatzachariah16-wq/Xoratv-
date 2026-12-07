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
          const raw = await queryRtdb(`notifications/${safeKey(userId)}`) as Record<string, Record<string, unknown>> | null;
          const notifications = Object.values(raw || {});
          return json({ ok: true, notifications });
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
        const raw = await queryRtdb(`notifications/${safeKey(userId)}`) as Record<string, Record<string, unknown>> | null;
        const patch: Record<string, unknown> = {};
        for (const id of Object.keys(raw || {})) patch[`notifications/${safeKey(userId)}/${safeKey(id)}/read`] = true;
        try {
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
          await writeFirebaseAdmin(`notifications/${safeKey(userId)}/${safeKey(id)}`, null, "DELETE");
          return json({ ok: true });
        } catch (error) {
          console.error("[Notifications API] Delete failed:", error instanceof Error ? error.message : "unknown");
          return json({ ok: false, error: "Could not delete this notification." }, 503);
        }
      },
    },
  },
});
