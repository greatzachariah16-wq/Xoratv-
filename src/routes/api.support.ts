import { createFileRoute } from "@tanstack/react-router";
import { getAuthenticatedUserId } from "@/server/session-auth";
import { verifyAdminSession } from "@/server/admin-auth";
import { checkFirebaseAdminStatus, queryRtdb, writeFirebaseAdmin } from "@/server/xseries-service-account";

type Ticket = {
  id: string; rtdbKey: string; user_id: string; email: string | null;
  display_name: string | null; username: string | null;
  category: "technical" | "account" | "billing" | "report" | "privacy" | "feedback" | "other";
  subject: string; message: string; status: "open" | "pending" | "resolved" | "closed";
  priority: "normal" | "high"; created_at: number; updated_at: number;
  replies?: Array<{ id: string; sender: "admin" | "user"; sender_name: string; message: string; created_at: number }>;
};

const CATEGORIES = new Set(["technical", "account", "billing", "report", "privacy", "feedback", "other"]);
const json = (body: unknown, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});
const safeKey = (value: string) => value.replace(/[.#$[\]/]/g, "_");
const clean = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";

async function requireFirebase() {
  const status = checkFirebaseAdminStatus();
  if (!status.hasServiceAccount) throw new Error("Firebase service account is not configured for support storage.");
}

async function updateTicketAndMirror(ticket: Ticket, patch: Record<string, unknown>) {
  const key = ticket.rtdbKey;
  const uid = safeKey(ticket.user_id);
  const paths: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(patch)) {
    paths[`supportTickets/${key}/${field}`] = value;
    paths[`userSupportTickets/${uid}/${key}/${field}`] = value;
  }
  await writeFirebaseAdmin("", paths, "PATCH");
}

export const Route = createFileRoute("/api/support")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await requireFirebase();
          if (verifyAdminSession(request).valid) {
            const raw = await queryRtdb("supportTickets") as Record<string, Ticket> | null;
            const tickets = Object.entries(raw || {}).map(([key, value]) => ({
              ...value, rtdbKey: key,
              replies: Array.isArray(value.replies) ? value.replies : Object.values(value.replies || {}),
            })).sort((a, b) => b.created_at - a.created_at);
            return json({ ok: true, tickets });
          }
          const userId = await getAuthenticatedUserId(request).catch(() => null);
          if (!userId) return json({ ok: false, error: "Sign in to view your support requests." }, 401);
          const raw = await queryRtdb(`userSupportTickets/${safeKey(userId)}`) as Record<string, Ticket> | null;
          const tickets = Object.entries(raw || {}).map(([key, value]) => ({
            ...value, rtdbKey: value.rtdbKey || key,
            replies: Array.isArray(value.replies) ? value.replies : Object.values(value.replies || {}),
          })).sort((a, b) => b.created_at - a.created_at);
          return json({ ok: true, tickets });
        } catch (error) {
          console.error("[Support API] Read failed:", error instanceof Error ? error.message : "unknown");
          return json({ ok: false, error: "Support inbox is temporarily unavailable." }, 503);
        }
      },
      POST: async ({ request }) => {
        const userId = await getAuthenticatedUserId(request).catch(() => null);
        if (!userId) return json({ ok: false, error: "Sign in before sending a support request." }, 401);
        const body = await request.json().catch(() => null) as Record<string, unknown> | null;
        if (!body) return json({ ok: false, error: "Invalid request body." }, 400);
        const category = clean(body.category, 24);
        const subject = clean(body.subject, 120);
        const message = clean(body.message, 4000);
        if (!CATEGORIES.has(category) || subject.length < 3 || message.length < 15)
          return json({ ok: false, error: "Please check the support topic, subject and message." }, 400);
        try {
          await requireFirebase();
          const now = Date.now();
          const random = crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase();
          const key = `ticket_${crypto.randomUUID().replace(/-/g, "")}`;
          const ticket: Ticket = {
            id: `XORA-${new Date(now).toISOString().slice(0, 10).replace(/-/g, "")}-${random}`,
            rtdbKey: key, user_id: userId,
            email: clean(body.email, 254) || null,
            display_name: clean(body.display_name, 100) || null,
            username: clean(body.username, 50) || null,
            category: category as Ticket["category"], subject, message,
            status: "open", priority: category === "report" || category === "privacy" ? "high" : "normal",
            created_at: now, updated_at: now, replies: [],
          };
          await writeFirebaseAdmin("", {
            [`supportTickets/${key}`]: ticket,
            [`userSupportTickets/${safeKey(userId)}/${key}`]: ticket,
          }, "PATCH");
          return json({ ok: true, ticket });
        } catch (error) {
          console.error("[Support API] Create failed:", error instanceof Error ? error.message : "unknown");
          return json({ ok: false, error: "We could not save your request. Please try again." }, 503);
        }
      },
      PATCH: async ({ request }) => {
        if (!verifyAdminSession(request).valid) return json({ ok: false, error: "Admin access required." }, 401);
        const body = await request.json().catch(() => null) as Record<string, unknown> | null;
        if (!body) return json({ ok: false, error: "Invalid request body." }, 400);
        const ticketId = clean(body.ticketId, 80);
        const action = body.action;
        if (!ticketId || (action !== "reply" && action !== "status"))
          return json({ ok: false, error: "Invalid support update." }, 400);
        try {
          await requireFirebase();
          const raw = await queryRtdb("supportTickets") as Record<string, Ticket> | null;
          const found = Object.entries(raw || {}).find(([, ticket]) => ticket.id === ticketId);
          if (!found) return json({ ok: false, error: "Support ticket not found." }, 404);
          const [key, ticketValue] = found;
          const ticket = { ...ticketValue, rtdbKey: key };
          const now = Date.now();
          if (action === "status") {
            const status = body.status;
            if (!["open", "pending", "resolved", "closed"].includes(String(status)))
              return json({ ok: false, error: "Invalid ticket status." }, 400);
            await updateTicketAndMirror(ticket, { status, updated_at: now });
            return json({ ok: true });
          }
          const message = clean(body.message, 4000);
          if (message.length < 2) return json({ ok: false, error: "Enter a response message." }, 400);
          const reply = {
            id: `reply_${crypto.randomUUID().replace(/-/g, "")}`,
            sender: "admin" as const, sender_name: "Xora Support Team", message, created_at: now,
          };
          const replies = [...(ticket.replies || []), reply];
          const status = body.resolve === true ? "resolved" : "pending";
          const notifId = `notif_sup_${crypto.randomUUID().replace(/-/g, "")}`;
          const notification = {
            id: notifId, user_id: ticket.user_id, actor_id: "xora_support_admin",
            kind: "support_reply", post_id: null, read: false,
            created_at: new Date(now).toISOString(),
            message: `Xora Support replied to "${ticket.subject}": ${message.slice(0, 90)}`,
          };
          const uid = safeKey(ticket.user_id);
          const patch: Record<string, unknown> = {
            [`supportTickets/${key}/replies`]: replies,
            [`supportTickets/${key}/status`]: status,
            [`supportTickets/${key}/updated_at`]: now,
            [`userSupportTickets/${uid}/${key}/replies`]: replies,
            [`userSupportTickets/${uid}/${key}/status`]: status,
            [`userSupportTickets/${uid}/${key}/updated_at`]: now,
            [`notifications/${uid}/${notifId}`]: notification,
          };
          await writeFirebaseAdmin("", patch, "PATCH");
          return json({ ok: true, reply });
        } catch (error) {
          console.error("[Support API] Update failed:", error instanceof Error ? error.message : "unknown");
          return json({ ok: false, error: "Could not update this support ticket." }, 503);
        }
      },
    },
  },
});
