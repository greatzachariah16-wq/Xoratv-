import { getAdminAuthHeaders } from "@/hooks/useAdminAuth";

export type SupportCategory =
  | "technical" | "account" | "billing" | "report" | "privacy" | "feedback" | "other";

export type SupportTicketReply = {
  id: string;
  sender: "admin" | "user";
  sender_name: string;
  message: string;
  created_at: number;
};

export type SupportTicket = {
  id: string;
  rtdbKey?: string;
  user_id: string | null;
  email: string | null;
  display_name: string | null;
  username: string | null;
  category: SupportCategory;
  subject: string;
  message: string;
  status: "open" | "pending" | "resolved" | "closed";
  priority: "normal" | "high";
  created_at: number;
  updated_at: number;
  replies?: SupportTicketReply[];
  context?: Record<string, unknown>;
};

async function supportRequest<T>(method: "GET" | "POST" | "PATCH", body?: unknown): Promise<T> {
  const response = await fetch("/api/support", {
    method,
    credentials: "same-origin",
    cache: "no-store",
    headers: getAdminAuthHeaders({
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json().catch(() => null) as { ok?: boolean; error?: string } & T | null;
  if (!response.ok || !result?.ok) throw new Error(result?.error || "Support service is unavailable.");
  return result;
}

export async function createSupportTicket(
  ticket: Omit<SupportTicket, "id" | "status" | "priority" | "created_at" | "updated_at" | "replies" | "rtdbKey">,
): Promise<SupportTicket> {
  const result = await supportRequest<{ ticket: SupportTicket }>("POST", ticket);
  return result.ticket;
}

export function subscribeToSupportTickets(callback: (tickets: SupportTicket[]) => void): () => void {
  let active = true;
  const load = () => supportRequest<{ tickets: SupportTicket[] }>("GET")
    .then((result) => { if (active) callback(result.tickets || []); })
    .catch((error) => console.warn("[Support] Inbox refresh failed:", error));
  void load();
  const interval = setInterval(() => { void load(); }, 10000);
  return () => { active = false; clearInterval(interval); };
}

export function subscribeToUserSupportTickets(
  _userId: string,
  callback: (tickets: SupportTicket[]) => void,
): () => void {
  let active = true;
  const load = () => supportRequest<{ tickets: SupportTicket[] }>("GET")
    .then((result) => { if (active) callback(result.tickets || []); })
    .catch((error) => console.warn("[Support] User ticket refresh failed:", error));
  void load();
  const interval = setInterval(() => { void load(); }, 10000);
  return () => { active = false; clearInterval(interval); };
}

export async function addSupportTicketReply(
  ticket: SupportTicket,
  replyText: string,
  _adminName = "Xora Support Team",
  newStatus: SupportTicket["status"] = "pending",
): Promise<SupportTicketReply> {
  const result = await supportRequest<{ reply: SupportTicketReply }>("PATCH", {
    action: "reply",
    ticketId: ticket.id,
    message: replyText,
    resolve: newStatus === "resolved" || newStatus === "closed",
  });
  return result.reply;
}

export async function updateSupportTicketStatus(
  ticketId: string,
  _rtdbKey: string | undefined,
  status: SupportTicket["status"],
): Promise<void> {
  await supportRequest("PATCH", { action: "status", ticketId, status });
}
