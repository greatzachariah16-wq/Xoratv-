export type SupportStoreMode = "rtdb" | "d1";
export interface SupportTicketRecord {
  ticketId: string;
  userId: string | null;
  category: string;
  subject: string;
  message: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  context?: Record<string, unknown>;
  email?: string | null;
  displayName?: string | null;
  username?: string | null;
  priority?: string;
}
export interface SupportStore {
  createTicket(ticket: SupportTicketRecord): Promise<void>;
  getTicket(ticketId: string): Promise<SupportTicketRecord | null>;
}
export interface SupportStoreEnv {
  XORATV_SUPPORT_STORE?: string;
  XORATV_XSERIES_DB?: {
    prepare(sql: string): {
      bind(...values: unknown[]): { run(): Promise<unknown>; first<T>(): Promise<T | null> };
    };
  };
}

/** The RTDB adapter remains the default until the owner explicitly flips the setting. */
export function createSupportStore(env: SupportStoreEnv, legacy: SupportStore): SupportStore {
  if (env.XORATV_SUPPORT_STORE !== "d1") return legacy;
  const db = env.XORATV_XSERIES_DB;
  if (!db) throw new Error("XORATV_SUPPORT_STORE=d1 requires XORATV_XSERIES_DB.");
  return {
    async createTicket(ticket) {
      await db.prepare(\`INSERT INTO support_tickets
        (ticket_id,user_id,email,display_name,username,category,subject,message,status,priority,created_at,updated_at,context_json)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)\`).bind(
          ticket.ticketId,ticket.userId,ticket.email || null,ticket.displayName || null,ticket.username || null,
          ticket.category,ticket.subject,ticket.message,ticket.status,ticket.priority || "normal",
          ticket.createdAt,ticket.updatedAt,JSON.stringify(ticket.context || {}),
        ).run();
    },
    async getTicket(ticketId) {
      const row = await db.prepare(\`SELECT ticket_id,user_id,email,display_name,username,category,subject,message,status,created_at,updated_at,context_json
        FROM support_tickets WHERE ticket_id=? LIMIT 1\`).bind(ticketId).first<Record<string, unknown>>();
      if (!row) return null;
      let context: Record<string, unknown> = {};
      try { context = JSON.parse(String(row.context_json || "{}")); } catch { /* malformed optional context */ }
      return {
        ticketId: String(row.ticket_id), userId: row.user_id ? String(row.user_id) : null,
        category: String(row.category), subject: String(row.subject), message: String(row.message),
        status: String(row.status), createdAt: String(row.created_at), updatedAt: String(row.updated_at), context,
        email: row.email ? String(row.email) : null, displayName: row.display_name ? String(row.display_name) : null,
        username: row.username ? String(row.username) : null, priority: String(row.priority || "normal"),
      };
    },
  };
}
