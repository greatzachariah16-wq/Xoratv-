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
const ACTIVE_SESSIONS = new Map<string, AdminSession>();
const AUDIT_LOGS: SecurityAuditEvent[] = [];
const SESSION_TTL = 2 * 60 * 60 * 1000;
const IDLE_TTL = 30 * 60 * 1000;

function clientIp(request: Request): string {
  return (request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim();
}
function audit(request: Request, eventType: SecurityAuditEvent["eventType"], details: string) {
  AUDIT_LOGS.unshift({
    id: crypto.randomUUID(), timestamp: new Date().toISOString(), eventType,
    ip: clientIp(request).replace(/\.\d+$/, ".xxx"),
    userAgent: request.headers.get("user-agent")?.slice(0, 100), details,
  });
  if (AUDIT_LOGS.length > 200) AUDIT_LOGS.length = 200;
}
function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
function tokenFrom(request: Request): string | null {
  const value = request.headers.get("authorization") || "";
  return value.startsWith("Bearer ") ? value.slice(7).trim() : null;
}

export function verifyAdminSession(request: Request): { valid: boolean; session?: AdminSession; error?: string } {
  const token = tokenFrom(request);
  if (!token) return { valid: false, error: "Administrator session required." };
  const session = ACTIVE_SESSIONS.get(token);
  if (!session) return { valid: false, error: "Session expired. Please sign in again." };
  const now = Date.now();
  if (now > session.expiresAt || now - session.lastActiveAt > IDLE_TTL) {
    ACTIVE_SESSIONS.delete(token);
    return { valid: false, error: "Session expired. Please sign in again." };
  }
  const refreshed = { ...session, lastActiveAt: now };
  ACTIVE_SESSIONS.set(token, refreshed);
  return { valid: true, session: refreshed };
}

export async function handleAdminRoute(request: Request, url: URL, env: Env = {}): Promise<Response | null> {
  const path = url.pathname;
  if (request.method === "OPTIONS" && path.startsWith("/api/admin")) {
    return new Response(null, { status: 204, headers: { "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization" } });
  }

  if (path === "/api/admin/auth/login" && request.method === "POST") {
    try {
      const body = await request.json() as { email?: string; password?: string };
      const email = typeof body.email === "string" ? body.email.trim() : "";
      const password = typeof body.password === "string" ? body.password : "";
      if (!email || !password) return json({ ok: false, error: "Enter your email and password." }, 400);

      const supabaseUrl = String(env.SUPABASE_URL || env.VITE_SUPABASE_URL || "").replace(/\/$/, "");
      const anonKey = String(env.SUPABASE_ANON_KEY || env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY || "");
      if (!supabaseUrl || !anonKey) return json({ ok: false, error: "Supabase Auth is not configured for this Cloudflare Worker." }, 503);

      const signIn = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: anonKey },
        body: JSON.stringify({ email, password }),
      });
      const authData = await signIn.json() as { access_token?: string; error_description?: string; msg?: string };
      if (!signIn.ok || !authData.access_token) {
        audit(request, "LOGIN_FAILED", "Supabase rejected an administrator sign-in attempt.");
        return json({ ok: false, error: "Invalid email or password." }, 401);
      }

      const userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
        headers: { apikey: anonKey, Authorization: `Bearer ${authData.access_token}` },
      });
      const user = await userResponse.json() as { id?: string; email?: string; app_metadata?: Record<string, unknown> };
      if (!userResponse.ok || user.app_metadata?.role !== "admin") {
        audit(request, "LOGIN_FAILED", "Authenticated Supabase user is not authorised for administrator access.");
        return json({ ok: false, error: "This account is valid but does not have administrator access." }, 403);
      }

      const sessionId = crypto.randomUUID();
      const sessionToken = crypto.randomUUID() + crypto.randomUUID().replace(/-/g, "");
      const now = Date.now();
      const session: AdminSession = { sessionId, role: "admin", createdAt: now, lastActiveAt: now, expiresAt: now + SESSION_TTL };
      ACTIVE_SESSIONS.set(sessionToken, session);
      audit(request, "LOGIN_SUCCESS", "Administrator signed in through Supabase Auth.");
      return json({ ok: true, sessionToken, session, email: user.email });
    } catch {
      return json({ ok: false, error: "Authentication service unavailable. Please try again." }, 502);
    }
  }

  if (path === "/api/admin/session" && request.method === "GET") {
    const auth = verifyAdminSession(request);
    return json(auth.valid ? { authenticated: true, role: "admin", session: auth.session } : { authenticated: false, role: null });
  }

  if (path === "/api/admin/logout" && request.method === "POST") {
    const token = tokenFrom(request);
    if (token) ACTIVE_SESSIONS.delete(token);
    audit(request, "LOGOUT", "Administrator signed out.");
    return json({ ok: true });
  }

  if (path === "/api/admin/audit-logs" && request.method === "GET") {
    const auth = verifyAdminSession(request);
    if (!auth.valid) return json({ ok: false, error: "Unauthorized." }, 401);
    return json({ ok: true, logs: AUDIT_LOGS });
  }

  if (path.startsWith("/api/admin/") && !["/api/admin/auth/login"].includes(path)) {
    // Other admin endpoints are handled by their existing controllers and use verifyAdminSession.
    return null;
  }
  return null;
}
