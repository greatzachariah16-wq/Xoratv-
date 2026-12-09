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
type Env = Record<string, unknown> & {
  "Worker "?: { get(): Promise<string | null> };
};
const AUDIT_LOGS: SecurityAuditEvent[] = [];
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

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
function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function base64UrlDecode(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
async function signingKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function issueAdminToken(secret: string, now: number): Promise<{ token: string; session: AdminSession }> {
  const session: AdminSession = {
    sessionId: crypto.randomUUID(), role: "admin", createdAt: now, lastActiveAt: now, expiresAt: now + SESSION_TTL_MS,
  };
  const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify(session)));
  const signature = await crypto.subtle.sign("HMAC", await signingKey(secret), new TextEncoder().encode(payload));
  return { token: payload + "." + base64UrlEncode(new Uint8Array(signature)), session };
}
async function validateToken(token: string | null, secret: string | null): Promise<AdminSession | null> {
  if (!token || !secret) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  try {
    const valid = await crypto.subtle.verify("HMAC", await signingKey(secret), base64UrlDecode(parts[1]), new TextEncoder().encode(parts[0]));
    if (!valid) return null;
    const session = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0]))) as AdminSession;
    if (session.role !== "admin" || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()) return null;
    return session;
  } catch { return null; }
}
async function readAdminSecret(env: Env): Promise<string | null> {
  const binding = env["Worker "];
  if (!binding || typeof binding !== "object" || typeof (binding as { get?: unknown }).get !== "function") return null;
  try {
    const value = await (binding as { get(): Promise<string | null> }).get();
    return typeof value === "string" && value.length > 0 ? value : null;
  } catch (error) {
    console.error("[admin-auth] Secrets Store binding retrieval failed", {
      name: error instanceof Error ? error.name : "UnknownError",
    });
    return null;
  }
}
export function verifyAdminSession(request: Request): { valid: boolean; session?: AdminSession; error?: string } {
  // The Cloudflare entrypoint adds this marker only after validating the signed token.
  if (request.headers.get("x-xora-admin-verified") !== "1") return { valid: false, error: "Administrator session required." };
  return { valid: true, session: { sessionId: "verified", role: "admin", createdAt: 0, lastActiveAt: Date.now(), expiresAt: 0 } };
}
export async function validateAdminToken(request: Request, env: Env): Promise<boolean> {
  return Boolean(await verifyAdminSession(request, env).then(result => result.session));
}
export async function handleAdminRoute(request: Request, url: URL, env: Env = {}): Promise<Response | null> {
  const path = url.pathname;
  if (request.method === "OPTIONS" && path.startsWith("/api/admin")) {
    return new Response(null, { status: 204, headers: { "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization" } });
  }
  if (path === "/api/admin/auth/login" && request.method === "POST") {
    try {
      const body = await request.json() as { password?: string };
      const password = typeof body.password === "string" ? body.password : "";
      if (!password) return json({ ok: false, error: "Enter your administrator password." }, 400);
      const storedSecret = await readAdminSecret(env);
      if (!storedSecret) return json({ ok: false, error: "Administrator password binding is unavailable. Contact the system administrator." }, 503);
      // Compare fixed-length SHA-256 digests to avoid a direct early-exit string comparison.
      const encoder = new TextEncoder();
      const comparisonMessage = encoder.encode("xoratv-admin-password-check");
      const [enteredDigest, storedDigest] = await Promise.all([
        crypto.subtle.sign("HMAC", await signingKey(password), comparisonMessage),
        crypto.subtle.sign("HMAC", await signingKey(storedSecret), comparisonMessage),
      ]);
      const enteredBytes = new Uint8Array(enteredDigest);
      const storedBytes = new Uint8Array(storedDigest);
      let difference = enteredBytes.length ^ storedBytes.length;
      for (let i = 0; i < Math.max(enteredBytes.length, storedBytes.length); i++) {
        difference |= (enteredBytes[i] ?? 0) ^ (storedBytes[i] ?? 0);
      }
      const matches = difference === 0;
      if (!matches) {
        audit(request, "LOGIN_FAILED", "Administrator password verification failed.");
        return json({ ok: false, error: "Incorrect administrator password." }, 401);
      }
      const now = Date.now();
      const issued = await issueAdminToken(storedSecret, now);
      audit(request, "LOGIN_SUCCESS", "Administrator authenticated using the Cloudflare Secrets Store password.");
      return json({ ok: true, accessToken: issued.token, session: issued.session });
    } catch (error) {
      console.error("[admin-auth] Login handler failed", { name: error instanceof Error ? error.name : "UnknownError" });
      return json({ ok: false, error: "The authentication service encountered an unexpected error." }, 500);
    }
  }
  if (path === "/api/admin/session" && request.method === "GET") {
    const result = await verifyAdminSession(request, env);
    if (!result.valid || !result.session) return json({ authenticated: false, role: null }, 401);
    return json({ authenticated: true, role: "admin", session: result.session });
  }
  if (path === "/api/admin/logout" && request.method === "POST") {
    audit(request, "LOGOUT", "Administrator signed out.");
    return json({ ok: true });
  }
  if (path === "/api/admin/audit-logs" && request.method === "GET") {
    if (!(await validateAdminToken(request, env))) return json({ ok: false, error: "Unauthorized." }, 401);
    return json({ ok: true, logs: AUDIT_LOGS });
  }
  return null;
}
