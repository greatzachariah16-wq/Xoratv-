import { createFileRoute } from "@tanstack/react-router";
import { getAuthenticatedUserId } from "@/server/session-auth";
import { verifyAdminSession } from "@/server/admin-auth";
import { supabaseRest } from "@/server/supabase-rest";
import { queryRtdb } from "@/server/xseries-service-account";

type Ticket = {
  id: string; user_id: string | null; email: string | null; display_name: string | null; username: string | null;
  category: "technical" | "account" | "billing" | "report" | "privacy" | "feedback" | "other";
  subject: string; message: string; status: "open" | "pending" | "resolved" | "closed";
  priority: "normal" | "high"; created_at: number; updated_at: number;
  replies: Array<{ id: string; sender: "admin" | "user"; sender_name: string; message: string; created_at: number }>;
  context?: Record<string, unknown>;
};

const json = (body: unknown, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});
const clean = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const categories = new Set(["technical", "account", "billing", "report", "privacy", "feedback", "other"]);
const statuses = new Set(["open", "pending", "resolved", "closed"]);
const columns = "id,user_id,email,display_name,username,category,subject,message,status,priority,created_at,updated_at,replies,context";

export const Route = createFileRoute("/api/support")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const isAdmin = verifyAdminSession(request).valid;
          const userId = isAdmin ? null : await getAuthenticatedUserId(request).catch(() => null);
          if (!isAdmin && !userId) return json({ ok: false, error: "Sign in to view support requests." }, 401);
          const filter = isAdmin ? "select=*&order=created_at.desc" :
            `user_id=eq.${encodeURIComponent(userId!)}&select=*&order=created_at.desc`;
          const tickets = await supabaseRest<Ticket[]>(`xora_support_tickets?${filter}`);
          return json({ ok: true, tickets: tickets || [] });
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
        if (!categories.has(category) || subject.length < 3 || message.length < 15)
          return json({ ok: false, error: "Please check the support topic, subject and message." }, 400);
        try {
          const now = new Date().toISOString();
          const id = `XORA-${now.slice(0,10).replace(/-/g,"")}-${crypto.randomUUID().replace(/-/g,"").slice(0,8).toUpperCase()}`;
          const ticket = {
            id, user_id: userId, email: clean(body.email, 254) || null,
            display_name: clean(body.display_name, 100) || null, username: clean(body.username, 50) || null,
            category, subject, message, status: "open",
            priority: category === "report" || category === "privacy" ? "high" : "normal",
            created_at: now, updated_at: now, replies: [],
            context: body.context && typeof body.context === "object" ? body.context : {},
          };
          const created = await supabaseRest<Ticket[]>("xora_support_tickets?select=*", {
            method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(ticket),
          });
          if (!created?.[0]) throw new Error("Supabase did not return the created ticket.");
          return json({ ok: true, ticket: created[0] });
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
        if (!ticketId || (body.action !== "reply" && body.action !== "status"))
          return json({ ok: false, error: "Invalid support update." }, 400);
        try {
          const found = await supabaseRest<Ticket[]>(`xora_support_tickets?id=eq.${encodeURIComponent(ticketId)}&select=*&limit=1`);
          const ticket = found?.[0];
          if (!ticket) return json({ ok: false, error: "Support ticket not found." }, 404);
          const now = new Date().toISOString();
          if (body.action === "status") {
            const status = clean(body.status, 20);
            if (!statuses.has(status)) return json({ ok: false, error: "Invalid ticket status." }, 400);
            await supabaseRest(`xora_support_tickets?id=eq.${encodeURIComponent(ticketId)}`, {
              method: "PATCH", body: JSON.stringify({ status, updated_at: now }),
            });
            return json({ ok: true });
          }
          const message = clean(body.message, 4000);
          if (message.length < 2) return json({ ok: false, error: "Enter a response message." }, 400);
          const reply = {
            id: `reply_${crypto.randomUUID().replace(/-/g,"")}`,
            sender: "admin" as const, sender_name: "Xora Support Team", message, created_at: Date.now(),
          };
          const replies = [...(ticket.replies || []), reply];
          const status = body.resolve === true ? "resolved" : "pending";
          await supabaseRest(`xora_support_tickets?id=eq.${encodeURIComponent(ticketId)}`, {
            method: "PATCH", body: JSON.stringify({ replies, status, updated_at: now }),
          });
          if (ticket.user_id) {
            const notification = {
              id: `notif_sup_${crypto.randomUUID().replace(/-/g,"")}`,
              user_id: ticket.user_id, actor_id: "xora_support_admin", kind: "support_reply",
              post_id: null, read: false, created_at: now,
              message: `Xora Support replied to "${ticket.subject}": ${message.slice(0,90)}`,
            };
            await queryRtdb("notifications/" + encodeURIComponent(ticket.user_id) + "/" + notification.id, {
              method: "PUT", headers: { "Content-Type": "application/json" },
              body: JSON.stringify(notification),
            });
          }
          return json({ ok: true, reply });
        } catch (error) {
          console.error("[Support API] Update failed:", error instanceof Error ? error.message : "unknown");
          return json({ ok: false, error: "Could not update this support ticket." }, 503);
        }
      },
    },
  },
});
