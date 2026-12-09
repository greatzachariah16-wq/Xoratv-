export interface SecurityAuditEvent {
  id: string;
  timestamp: string;
  eventType: "LOGIN_SUCCESS" | "LOGIN_FAILED" | "LOGOUT" | "UNAUTHORIZED_ACCESS_ATTEMPT";
  ip: string;
  userAgent?: string;
  details: string;
}
export interface AdminSession {
  sessionId: string;
  role: "admin";
  createdAt: number;
  lastActiveAt: number;
  expiresAt: number;
}
type Env = Record<string, unknown>;
const AUDIT_LOGS: SecurityAuditEvent[] = [];
// The existing Supabase Auth user is the sole XoraTV administrator.
// Supabase verifies the password; this server-side allowlist grants the admin role.
const ADMIN_EMAIL = "greatzachariah16@gmail.com";
function clientIp(request: Request): string {
  return (request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim();
}
function audit(request: Request, eventType: SecurityAuditEvent["eventType"], details: string) {
  AUDIT_LOGS.unshift({ id: crypto.randomUUID(), timestamp: new Date().toISOString(), eventType,
    ip: clientIp(request).replace(/\.\d+$/, ".xxx"), userAgent: request.headers.get("user-agent")?.slice(0, 100), details });
  if (AUDIT_LOGS.length > 200) AUDIT_LOGS.length = 200;
}
function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
function tokenFrom(request: Request): string | null {
  const value = request.headers.get("authorization") || "";
  return value.startsWith("Bearer ") ? value.slice(7).trim() : null;
}
function config(env: Env) {
  return {
    url: String(env.SUPABASE_URL || env.VITE_SUPABASE_URL || "").replace(/\/$/, ""),
    key: String(env.SUPABASE_ANON_KEY || env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY || ""),
  };
}
export function verifyAdminSession(request: Request): { valid: boolean; session?: AdminSession; error?: string } {
  // This marker is added only by the Cloudflare entrypoint after it validates the
  // Supabase access token. The entrypoint removes any client-supplied copy first.
  if (request.headers.get("x-xora-admin-verified") !== "1") return { valid: false, error: "Administrator session required." };
  return { valid: true, session: { sessionId: "supabase", role: "admin", createdAt: 0, lastActiveAt: Date.now(), expiresAt: 0 } };
}
export async function validateSupabaseAdminToken(request: Request, env: Env): Promise<boolean> {
  const token = tokenFrom(request);
  const { url, key } = config(env);
  if (!token || !url || !key) return false;
  try {
    const response = await fetch(`${url}/auth/v1/user`, { headers: { apikey: key, Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
    if (!response.ok) return false;
    const user = await response.json() as { email?: string };
    return typeof user.email === "string" && user.email.toLowerCase() === ADMIN_EMAIL;
  } catch { return false; }
}
export async function handleAdminRoute(request: Request, url: URL, env: Env = {}): Promise<Response | null> {
  const path = url.pathname;
  if (request.method === "OPTIONS" && path.startsWith("/api/admin")) {
    return new Response(null, { status: 204, headers: { "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization" } });
  }
  const { url: supabaseUrl, key } = config(env);
  if (path === "/api/admin/auth/login" && request.method === "POST") {
    try {
      const body = await request.json() as { email?: string; password?: string };
      const email = typeof body.email === "string" ? body.email.trim() : "";
      const password = typeof body.password === "string" ? body.password : "";
      if (!email || !password) return json({ ok: false, error: "Enter your email and password." }, 400);
      if (!supabaseUrl || !key) return json({ ok: false, error: "Supabase Auth is not configured for this Cloudflare Worker." }, 503);
      const signIn = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
        method: "POST", headers: { "Content-Type": "application/json", apikey: key },
        body: JSON.stringify({ email, password }), signal: AbortSignal.timeout(10000),
      });
      const authData = await signIn.json() as { access_token?: string; refresh_token?: string; expires_in?: number; user?: { id?: string; email?: string } };
      if (!signIn.ok || !authData.access_token) {
        audit(request, "LOGIN_FAILED", "Supabase rejected an administrator sign-in attempt.");
        return json({ ok: false, error: "Invalid email or password." }, 401);
      }
      const user = authData.user;
      if (typeof user?.email !== "string" || user.email.toLowerCase() !== ADMIN_EMAIL) {
        audit(request, "LOGIN_FAILED", "Authenticated Supabase user is not authorised for administrator access.");
        return json({ ok: false, error: "This account is valid but does not have administrator access." }, 403);
      }
      const now = Date.now();
      const session = { sessionId: user.id || crypto.randomUUID(), role: "admin" as const, createdAt: now, lastActiveAt: now, expiresAt: now + (authData.expires_in || 3600) * 1000 };
      audit(request, "LOGIN_SUCCESS", "Administrator signed in through Supabase Auth.");
      return json({ ok: true, accessToken: authData.access_token, refreshToken: authData.refresh_token, session, email: user.email });
    } catch {
      return json({ ok: false, error: "Authentication service unavailable. Please try again." }, 502);
    }
  }
  if (path === "/api/admin/session" && request.method === "GET") {
    const valid = await validateSupabaseAdminToken(request, env);
    if (!valid) return json({ authenticated: false, role: null }, 401);
    return json({ authenticated: true, role: "admin", session: { sessionId: "supabase", role: "admin", createdAt: 0, lastActiveAt: Date.now(), expiresAt: 0 } });
  }
  if (path === "/api/admin/logout" && request.method === "POST") {
    const token = tokenFrom(request);
    if (token && supabaseUrl && key) {
      try { await fetch(`${supabaseUrl}/auth/v1/logout`, { method: "POST", headers: { apikey: key, Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) }); } catch { /* local sign-out still proceeds */ }
    }
    audit(request, "LOGOUT", "Administrator signed out.");
    return json({ ok: true });
  }
  if (path === "/api/admin/audit-logs" && request.method === "GET") {
    if (!(await validateSupabaseAdminToken(request, env))) return json({ ok: false, error: "Unauthorized." }, 401);
    return json({ ok: true, logs: AUDIT_LOGS });
  }
  return null;
}