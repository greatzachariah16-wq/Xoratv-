import { getAuthenticatedUserId } from "./session-auth";
import { getCreatorGoldenGooseBalance } from "./golden-goose-earnings";
import { createSupportStore, type SupportStore } from "./stores/support-store";
import { verifyAdminSession } from "./admin-auth";
import { getLocalStore, queryRtdb } from "./xseries-service-account";

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<unknown>;
}
interface D1Database {
  prepare(sql: string): D1Statement;
  batch<T = unknown>(statements: D1Statement[]): Promise<T[]>;
}
interface GoldenGooseEnv {
  XORATV_XSERIES_DB?: D1Database;
  XORATV_SMOKE_TEST?: string;
  GG_CONTEXT_SECRET?: string;
  XORATV_SUPPORT_STORE?: string;
}

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};
function normalizeGoldenGooseTimes(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) return value.map((item) => normalizeGoldenGooseTimes(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([childKey, childValue]) => [
        childKey,
        normalizeGoldenGooseTimes(childValue, childKey),
      ]),
    );
  }
  if (typeof value === "string" && /(?:_at|At|^time$|Time)$/.test(key)) {
    return toIsoUtc(value) || value;
  }
  return value;
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(normalizeGoldenGooseTimes(body)), { status, headers: JSON_HEADERS });
function legacyGoldenGooseSupportStore(): SupportStore {
  return {
    async createTicket(ticket) {
      const record = {
        id: ticket.ticketId, rtdbKey: ticket.ticketId, user_id: ticket.userId || "",
        email: ticket.email || null, display_name: ticket.displayName || null,
        username: ticket.username || null, category: ticket.category, subject: ticket.subject,
        message: ticket.message, status: ticket.status, priority: ticket.priority || "normal",
        created_at: Date.parse(ticket.createdAt) || Date.now(),
        updated_at: Date.parse(ticket.updatedAt) || Date.now(), context: ticket.context || {},
      };
      await queryRtdb("supportTickets/" + ticket.ticketId, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(record),
      });
      if (ticket.userId) await queryRtdb("userSupportTickets/" + ticket.userId + "/" + ticket.ticketId, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(record),
      });
    },
    async getTicket(ticketId) {
      const raw = await queryRtdb("supportTickets/" + ticketId);
      if (!raw || typeof raw !== "object") return null;
      const value = raw as Record<string, unknown>;
      return {
        ticketId, userId: clean(value.user_id, 128) || null, category: clean(value.category, 80),
        subject: clean(value.subject, 200), message: clean(value.message, 2000),
        status: clean(value.status, 40) || "open",
        createdAt: new Date(Number(value.created_at || Date.now())).toISOString(),
        updatedAt: new Date(Number(value.updated_at || Date.now())).toISOString(),
        email: clean(value.email, 160) || null, displayName: clean(value.display_name, 160) || null,
        username: clean(value.username, 80) || null, priority: clean(value.priority, 20) || "normal",
      };
    },
  };
}
const clean = (value: unknown, max = 120) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

function toIsoUtc(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.includes("T") ? value : value.replace(" ", "T") + "Z";
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

// Golden Goose sends profit as the value substituted into its {profit} macro.
// Keep the provider's raw text for diagnostics, but normalize common USD display
// forms before converting to cents. An unresolved literal macro is never earnings.
function parseGoldenGooseUsdProfit(raw: string): number | null {
  const value = String(raw || "").trim();
  if (!value || /^\{[^{}]+\}$/.test(value)) return null;
  const normalized = value
    .replace(/^\s*(?:USD|US\$|\$)\s*/i, "")
    .replace(/\s*(?:USD|US\$|\$)\s*$/i, "")
    .replace(/,/g, "")
    .trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(normalized)) return null;
  const amount = Number(normalized);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

const GOLDEN_GOOSE_AWOOF_CAMPAIGN_ID = "9c90282d8eeea3f1";
const GOLDEN_GOOSE_AWOOF_HOST = "frwoezq.bid";
const GOLDEN_GOOSE_GLO_HOST = "lzygaeg.pro";
function goldenGooseHost(campaignCode: string): string {
  return campaignCode.toLowerCase() === GOLDEN_GOOSE_AWOOF_CAMPAIGN_ID
    ? GOLDEN_GOOSE_AWOOF_HOST
    : GOLDEN_GOOSE_GLO_HOST;
}

let schemaSetupPromise: Promise<void> | null = null;
async function ensureTables(db: D1Database) {
  if (!schemaSetupPromise) {
    schemaSetupPromise = (async () => {
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS gg_offers (
    offer_key TEXT PRIMARY KEY, title TEXT NOT NULL, campaign_code TEXT NOT NULL,
    destination_url TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 0, deleted_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
        )
        .run();
      await db
        .prepare("ALTER TABLE gg_offers ADD COLUMN deleted_at TEXT")
        .run()
        .catch(() => undefined);
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS gg_clicks (
    click_id TEXT PRIMARY KEY, creator_id TEXT NOT NULL, offer_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'clicked', mode TEXT NOT NULL DEFAULT 'live',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, converted_at TEXT,
    payout_minor INTEGER, currency TEXT NOT NULL DEFAULT 'USD', prize_id TEXT, campaign_id TEXT,
    is_share_seed INTEGER NOT NULL DEFAULT 0,
    link_revoked_at TEXT, creator_hidden_at TEXT
  )`,
        )
        .run();
      // Additive migrations keep previously recorded creator clicks and links intact.
      await db
        .prepare("ALTER TABLE gg_clicks ADD COLUMN prize_id TEXT")
        .run()
        .catch(() => undefined);
      await db
        .prepare("ALTER TABLE gg_clicks ADD COLUMN campaign_id TEXT")
        .run()
        .catch(() => undefined);
      await db
        .prepare("ALTER TABLE gg_clicks ADD COLUMN link_revoked_at TEXT")
        .run()
        .catch(() => undefined);
      await db
        .prepare("ALTER TABLE gg_clicks ADD COLUMN creator_hidden_at TEXT")
        .run()
        .catch(() => undefined);
      await db
        .prepare("ALTER TABLE gg_clicks ADD COLUMN is_share_seed INTEGER NOT NULL DEFAULT 0")
        .run()
        .catch(() => undefined);
      await db
        .prepare(
          "CREATE INDEX IF NOT EXISTS idx_gg_clicks_creator_created ON gg_clicks(creator_id, created_at)",
        )
        .run();
      await db
        .prepare("CREATE INDEX IF NOT EXISTS idx_gg_clicks_offer ON gg_clicks(offer_key)")
        .run();
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS gg_postback_events (
    event_key TEXT PRIMARY KEY, click_id TEXT NOT NULL, transaction_id TEXT,
    partner_status TEXT NOT NULL, reported_payout_minor INTEGER,
    currency TEXT NOT NULL DEFAULT 'USD', processing_status TEXT NOT NULL,
    received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
        )
        .run();
      await db
        .prepare(
          "CREATE INDEX IF NOT EXISTS idx_gg_postback_click ON gg_postback_events(click_id, received_at)",
        )
        .run();
      // Golden Goose reports partner profit in USD. Correct historical labels in this
      // dedicated integration ledger; values are already USD cents and are not FX-converted.
      await db
        .prepare(
          "UPDATE gg_clicks SET currency = 'USD' WHERE currency IS NULL OR currency != 'USD'",
        )
        .run();
      await db
        .prepare(
          "UPDATE gg_postback_events SET currency = 'USD' WHERE currency IS NULL OR currency != 'USD'",
        )
        .run();
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS gg_partner_postbacks (
    event_key TEXT PRIMARY KEY, partner_event_id TEXT, click_id TEXT NOT NULL,
    secondary_click_id TEXT, event_type TEXT NOT NULL, profit_text TEXT, eup_text TEXT,
    campaign_id TEXT, landing_id TEXT, operator TEXT, source TEXT, site TEXT,
    prelanding_id TEXT,
    processing_status TEXT NOT NULL DEFAULT 'received',
    received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
        )
        .run();
      await db
        .prepare("ALTER TABLE gg_partner_postbacks ADD COLUMN eup_text TEXT")
        .run()
        .catch(() => undefined);
      await db
        .prepare(
          "CREATE INDEX IF NOT EXISTS idx_gg_partner_postbacks_click ON gg_partner_postbacks(click_id, received_at)",
        )
        .run();
      await db
        .prepare(
          "CREATE TABLE IF NOT EXISTS gg_postback_inbox (request_id TEXT PRIMARY KEY, method TEXT NOT NULL, content_type TEXT, received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, raw_fields_json TEXT NOT NULL, normalized_fields_json TEXT NOT NULL, unknown_fields_json TEXT NOT NULL, diagnostic_code TEXT NOT NULL, diagnostic_message TEXT NOT NULL, processing_status TEXT NOT NULL, click_id TEXT, creator_id TEXT, prize_id TEXT, partner_event_id TEXT, event_type TEXT, raw_request_body TEXT, raw_query_string TEXT, request_path TEXT, raw_body_truncated INTEGER NOT NULL DEFAULT 0)",
        )
        .run();
      // Additive raw-receipt columns preserve the exact partner payload independently
      // from parsing, click matching, event recognition, or conversion verification.
      await db
        .prepare("ALTER TABLE gg_postback_inbox ADD COLUMN raw_request_body TEXT")
        .run()
        .catch(() => undefined);
      await db
        .prepare("ALTER TABLE gg_postback_inbox ADD COLUMN raw_query_string TEXT")
        .run()
        .catch(() => undefined);
      await db
        .prepare("ALTER TABLE gg_postback_inbox ADD COLUMN request_path TEXT")
        .run()
        .catch(() => undefined);
      await db
        .prepare(
          "ALTER TABLE gg_postback_inbox ADD COLUMN raw_body_truncated INTEGER NOT NULL DEFAULT 0",
        )
        .run()
        .catch(() => undefined);
      await db
        .prepare(
          "CREATE INDEX IF NOT EXISTS idx_gg_postback_inbox_click ON gg_postback_inbox(click_id, received_at)",
        )
        .run();
      await db
        .prepare(
          "CREATE INDEX IF NOT EXISTS idx_gg_postback_inbox_status ON gg_postback_inbox(diagnostic_code, received_at)",
        )
        .run();
      await db
        .prepare(
          `INSERT OR IGNORE INTO gg_offers
    (offer_key, title, campaign_code, destination_url, is_active)
    VALUES ('golden-goose-main', 'Golden Goose offer', '1f93070699527f40',
    'https://lzygaeg.pro/cl/1f93070699527f40?force_https=1', 1)`,
        )
        .run();
      // Awoof Win is a normal creator offer, not a test fixture.
      await db
        .prepare(
          `INSERT OR IGNORE INTO gg_offers
    (offer_key, title, campaign_code, destination_url, is_active)
    VALUES ('awoof-win', 'Awoof Win', '9c90282d8eeea3f1',
    'https://frwoezq.bid/cl/9c90282d8eeea3f1?force_https=1', 1)`,
        )
        .run();
      // Retire the old fixture without deleting historical clicks or callbacks.
      await db
        .prepare(
          "UPDATE gg_offers SET is_active=0, deleted_at=COALESCE(deleted_at, CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP WHERE offer_key='golden-goose-test-offer'",
        )
        .run();
    })().catch((error) => {
      schemaSetupPromise = null;
      throw error;
    });
  }
  await schemaSetupPromise;
}

function newClickId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function buildGoldenGooseDestination(campaignId: string, clickId: string, offerKey: string): URL {
  const destination = new URL(
    "https://" + goldenGooseHost(campaignId) + "/cl/" + encodeURIComponent(campaignId),
  );
  destination.searchParams.set("force_https", "1");
  destination.searchParams.set("p1", clickId);
  destination.searchParams.set("p2", offerKey);
  return destination;
}

function clickEntryMetadata(request: Request, entryType: "direct" | "share_page") {
  const cloudflareRequest = request as Request & { cf?: { country?: string } };
  return {
    entryType,
    userAgent: clean(request.headers.get("user-agent"), 300) || null,
    referrer: clean(request.headers.get("referer"), 300) || null,
    country: clean(cloudflareRequest.cf?.country, 8) || null,
  };
}

async function hmacSha256Hex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readCookie(request: Request, name: string): string {
  const cookie = request.headers.get("cookie") || "";
  const match = cookie.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}
function encodeVisitorPayload(value: unknown): string {
  return btoa(JSON.stringify(value)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
async function signedVisitorToken(secret: string, payload: unknown): Promise<string> {
  const encoded = encodeVisitorPayload(payload);
  return encoded + "." + await hmacSha256Hex(secret, encoded);
}
async function verifyVisitorToken(secret: string, token: string): Promise<{ ids: Array<{ id: string; at: string }> } | null> {
  const [encoded, signature] = token.split(".");
  if (!encoded || !signature || !/^[a-f0-9]{64}$/.test(signature)) return null;
  const expected = await hmacSha256Hex(secret, encoded);
  if (expected !== signature) return null;
  try {
    const raw = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
    const value = JSON.parse(raw) as { ids?: Array<{ id: string; at: string }> };
    if (!Array.isArray(value.ids)) return null;
    return { ids: value.ids.filter((x) => /^[a-f0-9]{32}$/.test(x.id) && typeof x.at === "string").slice(-5) };
  } catch { return null; }
}
async function visitorCookieHeader(request: Request, secret: string, clickId: string): Promise<string> {
  const previous = await verifyVisitorToken(secret, readCookie(request, "xora_gg"));
  const ids = [...(previous?.ids || []).filter((item) => item.id !== clickId), { id: clickId, at: new Date().toISOString() }].slice(-5);
  const token = await signedVisitorToken(secret, { ids });
  return "xora_gg=" + token + "; Max-Age=34560000; Path=/; Secure; HttpOnly; SameSite=Lax";
}
function ipPrefix(value: string): string | null {
  if (!value) return null;
  if (value.includes(".")) {
    const parts = value.split(".");
    return parts.length === 4 ? parts.slice(0, 3).join(".") + ".0/24" : null;
  }
  if (value.includes(":")) return value.split(":").slice(0, 3).join(":").replace(/:+$/, "") + "::/48";
  return null;
}
function newRecoveryCode(): string {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}
async function clickRecoveryMetadata(request: Request, env: GoldenGooseEnv) {
  const cf = (request as Request & { cf?: { asn?: number; city?: string; region?: string } }).cf;
  // Wrangler config sets XORATV_SMOKE_TEST to "0" for production; an unset or "1" value is local smoke mode.
  const smokeMode = env.XORATV_SMOKE_TEST !== "0";
  const smokeUrl = new URL(request.url);
  const ip = clean(
    request.headers.get("cf-connecting-ip") ||
      request.headers.get("x-forwarded-for")?.split(",")[0] ||
      (smokeMode ? smokeUrl.searchParams.get("__smoke_ip") : ""),
    64,
  );
  const userAgent = clean(request.headers.get("user-agent"), 300);
  const secret = env.GG_CONTEXT_SECRET || (smokeMode ? "golden-goose-smoke-context-secret" : "");
  if (smokeMode) console.log("[GoldenGoose] recovery capture smoke", { hasSecret: Boolean(secret), hasIp: Boolean(ip), hasUserAgent: Boolean(userAgent), smokeMode: env.XORATV_SMOKE_TEST });
  let ipHash: string | null = null, prefixHash: string | null = null, uaHash: string | null = null;
  if (secret && ip) {
    ipHash = (await hmacSha256Hex(secret, ip)).slice(0, 16);
    const prefix = ipPrefix(ip);
    prefixHash = prefix ? (await hmacSha256Hex(secret, prefix)).slice(0, 16) : null;
  }
  if (secret && userAgent) uaHash = (await hmacSha256Hex(secret, userAgent)).slice(0, 16);
  let visitorUserId: string | null = null;
  try { visitorUserId = await getAuthenticatedUserId(request); } catch { /* anonymous visitor */ }
  return {
    ipHash, prefixHash, uaHash, asn: cf?.asn ?? null,
    city: clean(cf?.city, 100) || null,
    region: clean(cf?.region, 100) || null,
    acceptLanguage: clean(request.headers.get("accept-language"), 200) || null,
    visitorUserId, recoveryCode: newRecoveryCode(),
  };
}
type GoldenGooseClick = {
  click_id: string;
  creator_id: string;
  offer_key: string;
  mode: string;
  prize_id: string | null;
  status: string;
  payout_minor: number | null;
};
const goldenGooseOk = () =>
  new Response("OK", {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
async function goldenGooseHash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
function exactGoldenGooseFields(
  url: URL,
  body: string,
  contentType: string,
): Record<string, string> {
  const fields: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    fields[k] = v;
  });
  if (body && contentType.includes("application/x-www-form-urlencoded"))
    new URLSearchParams(body).forEach((v, k) => {
      fields[k] = v;
    });
  else if (body && contentType.includes("application/json")) {
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        for (const [k, v] of Object.entries(parsed)) fields[k] = String(v ?? "");
    } catch {
      /* raw body retained */
    }
  }
  return fields;
}
async function receiveGoldenGoosePostback(
  request: Request,
  url: URL,
  db: D1Database,
  env: GoldenGooseEnv,
): Promise<Response> {
  const requestId = crypto.randomUUID(),
    contentType = request.headers.get("content-type") || "";
  let rawBody = "";
  try {
    if (request.method === "POST") rawBody = await request.text();
  } catch {
    /* retain receipt metadata */
  }
  const rawHeaders = Object.fromEntries(request.headers.entries());
  const truncated = rawBody.length > 262144;
  try {
    await db
      .prepare(
        "INSERT INTO gg_postback_inbox (request_id,method,content_type,raw_request_body,raw_query_string,request_path,raw_body_truncated,raw_fields_json,normalized_fields_json,unknown_fields_json,diagnostic_code,diagnostic_message,processing_status,raw_headers_json) VALUES (?,?,?,?,?,?,?,'{}','{}','[]','received','Raw request saved.','received',?)",
      )
      .bind(
        requestId,
        request.method,
        contentType || null,
        truncated ? rawBody.slice(0, 262144) : rawBody || null,
        url.search.slice(1) || null,
        url.pathname,
        truncated ? 1 : 0,
        JSON.stringify(rawHeaders),
      )
      .run();
  } catch {
    // Older D1 schemas may not yet have the additive diagnostic columns. Retry
    // once with the original receipt columns so the partner callback is retained.
    try {
      await db
        .prepare(
          "INSERT INTO gg_postback_inbox (request_id,method,content_type,raw_request_body,raw_query_string,request_path,raw_body_truncated,raw_fields_json,normalized_fields_json,unknown_fields_json,diagnostic_code,diagnostic_message,processing_status) VALUES (?,?,?,?,?,?,?,'{}','{}','[]','received','Raw request saved using compatibility columns.','received')",
        )
        .bind(
          requestId,
          request.method,
          contentType || null,
          truncated ? rawBody.slice(0, 262144) : rawBody || null,
          url.search.slice(1) || null,
          url.pathname,
          truncated ? 1 : 0,
        )
        .run();
    } catch {
      return new Response("Receipt storage failed", {
        status: 500,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
  }
  const rawFields = exactGoldenGooseFields(url, rawBody, contentType);
  const knownMacros = new Set(["p1", "profit", "event", "event_id", "profit_currency_alfa"]);
  const unknownFields = Object.keys(rawFields).filter((key) => !knownMacros.has(key));
  try {
    await db
      .prepare(
        "UPDATE gg_postback_inbox SET raw_fields_json=?,unknown_fields_json=? WHERE request_id=?",
      )
      .bind(JSON.stringify(rawFields), JSON.stringify(unknownFields), requestId)
      .run();
  } catch {
    try {
      await db
        .prepare(
          "UPDATE gg_postback_inbox SET diagnostic_code='processing_error',diagnostic_message='Raw request saved but field extraction failed.',processing_status='needs_review',response_status=200,response_text='OK' WHERE request_id=?",
        )
        .bind(requestId)
        .run();
    } catch {
      /* Ignore malformed optional JSON; the raw receipt remains available for review. */
    }
    return goldenGooseOk();
  }
  const finish = async (
    code: string,
    message: string,
    status: string,
    data: {
      p1?: string;
      event?: string;
      eventId?: string;
      click?: GoldenGooseClick | null;
      dedupeKey?: string;
      normalized?: Record<string, unknown>;
    } = {},
  ) => {
    await db
      .prepare(
        "UPDATE gg_postback_inbox SET diagnostic_code=?,diagnostic_message=?,processing_status=?,click_id=?,creator_id=?,prize_id=?,partner_event_id=?,event_type=?,dedupe_key=?,normalized_fields_json=?,response_status=200,response_text='OK' WHERE request_id=?",
      )
      .bind(
        code,
        message,
        status,
        data.p1 ?? null,
        data.click?.creator_id ?? null,
        data.click?.prize_id ?? null,
        data.eventId ?? null,
        data.event ?? null,
        data.dedupeKey ?? null,
        JSON.stringify(data.normalized || {}),
        requestId,
      )
      .run();
  };
  try {
    if (env.XORATV_SMOKE_TEST === "1" && rawFields.__simulate_processing_failure === "1")
      throw new Error("Simulated failure after raw receipt.");
    const p1 = rawFields.p1 ?? "",
      profitText = rawFields.profit ?? "",
      suppliedEvent = rawFields.event ?? "";
    const event = suppliedEvent.trim() ? suppliedEvent.trim().toLowerCase() : "redeem",
      eventId = rawFields.event_id || "";
    const unresolved = /^\{(?:p1|profit)\}$/i.test(p1) || /^\{(?:p1|profit)\}$/i.test(profitText);
    const profit = parseGoldenGooseUsdProfit(profitText);
    const click = p1
      ? await db
          .prepare(
            "SELECT click_id,creator_id,offer_key,mode,prize_id,status,payout_minor FROM gg_clicks WHERE click_id=? LIMIT 1",
          )
          .bind(p1)
          .first<GoldenGooseClick>()
      : null;
    const normalized = {
      p1: p1 || null,
      profit: profitText || null,
      event: suppliedEvent || null,
      effectiveEvent: event,
      event_id: eventId || null,
      profit_currency_alfa: rawFields.profit_currency_alfa || null,
      profitUsd: profit,
      clickMatched: Boolean(click),
      offerKey: click?.offer_key || null,
    };
    const dedupeKey = eventId
      ? "gg:" + eventId
      : "gg-no-id:" + (await goldenGooseHash([p1, event, profitText].join("\u0000")));
    try {
      await db
        .prepare("UPDATE gg_postback_inbox SET dedupe_key=? WHERE request_id=?")
        .bind(dedupeKey, requestId)
        .run();
    } catch {
      await finish(
        "duplicate",
        "This callback was already received. No additional commission was created.",
        "duplicate",
        { p1, event, eventId, click, normalized },
      );
      return goldenGooseOk();
    }
    if (unresolved) {
      await finish(
        "unresolved_macro",
        "Golden Goose sent an unresolved {p1} or {profit} macro. Check the campaign callback URL and macro substitution.",
        "needs_review",
        { p1, event, eventId, click, dedupeKey, normalized },
      );
      return goldenGooseOk();
    }
    if (!p1 || !click) {
      await finish(
        p1 ? "unmatched" : "missing_click_id",
        p1
          ? "The supplied p1 was recorded but does not match a stored XoraTV click."
          : "The callback did not include p1.",
        p1 ? "unmatched" : "needs_review",
        { p1, event, eventId, dedupeKey, normalized },
      );
      return goldenGooseOk();
    }
    if (event === "subs" || event === "hold") {
      await db
        .prepare("UPDATE gg_clicks SET status='pending' WHERE click_id=? AND status='clicked'")
        .bind(click.click_id)
        .run();
      await finish(
        "subscription_pending",
        "Golden Goose reported a lead. It is pending confirmation; no commission was credited.",
        "pending",
        { p1, event, eventId, click, dedupeKey, normalized },
      );
      return goldenGooseOk();
    }
    if (event === "unsubs") {
      if (click.status === "converted") {
        try {
          await db.prepare("UPDATE gg_clicks SET review_flag='cancel_after_sale' WHERE click_id=?").bind(click.click_id).run();
        } catch {
          // Migration 0004 may not be applied yet; use the legacy column set and preserve the sale.
          await db.prepare("UPDATE gg_clicks SET status='converted' WHERE click_id=?").bind(click.click_id).run().catch(() => undefined);
        }
        await finish("cancel_after_sale", "A cancellation arrived after a confirmed sale. The sale is preserved and flagged for review.", "converted", { p1, event, eventId, click, dedupeKey, normalized });
      } else {
        await db.prepare("UPDATE gg_clicks SET status='cancelled' WHERE click_id=?").bind(click.click_id).run();
        await finish("subscription_cancelled", "Golden Goose reported a cancellation before a sale was confirmed.", "cancelled", { p1, event, eventId, click, dedupeKey, normalized });
      }
      return goldenGooseOk();
    }
    if (!["redeem", "rebill", "approved"].includes(event)) {
      await finish(
        "unknown_event",
        "Unrecognised Golden Goose event: " + event + ". The raw value was retained for review.",
        "needs_review",
        { p1, event, eventId, click, dedupeKey, normalized },
      );
      return goldenGooseOk();
    }
    if (profit === null) {
      await finish(
        "missing_or_invalid_profit",
        "The click matched, but profit was missing or non-numeric. No commission was credited.",
        "needs_review",
        { p1, event, eventId, click, dedupeKey, normalized },
      );
      return goldenGooseOk();
    }
    const payoutMinor = Math.round(profit * 100);
    if (payoutMinor <= 0) {
      try {
        await db.prepare("UPDATE gg_clicks SET status='needs_review',review_flag='zero_profit' WHERE click_id=?").bind(click.click_id).run();
      } catch {
        // Preserve the review status using the pre-0004 column set, then acknowledge the raw callback.
        await db.prepare("UPDATE gg_clicks SET status='needs_review' WHERE click_id=?").bind(click.click_id).run().catch(() => undefined);
      }
      await finish("zero_profit", "Golden Goose reported zero profit. This event was saved for review and is not a sale.", "needs_review", { p1, event, eventId, click, dedupeKey, normalized: { ...normalized, payoutMinor, currency: "USD" } });
      return goldenGooseOk();
    }
    const accumulatedPayoutMinor = Math.max(0, Number(click.payout_minor || 0)) + payoutMinor;
    await db.batch([
      db.prepare(
        "UPDATE gg_clicks SET status='converted',converted_at=COALESCE(converted_at,CURRENT_TIMESTAMP),payout_minor=COALESCE(payout_minor,0)+?,currency='USD' WHERE click_id=?",
      ).bind(payoutMinor, click.click_id),
      db.prepare(
        "INSERT OR IGNORE INTO gg_earning_events(event_key,click_id,creator_id,payout_minor,commission_minor,source) VALUES (?,?,?,?,?,'callback')",
      ).bind(dedupeKey, click.click_id, click.creator_id, payoutMinor, Math.round(payoutMinor * 0.25)),
    ]);
    await finish(
      "conversion_recorded",
      "Golden Goose confirmed a sale. USD profit and the creator's 25% commission were recorded.",
      "converted",
      {
        p1,
        event,
        eventId,
        click,
        dedupeKey,
        normalized: {
          ...normalized,
          payoutMinor: accumulatedPayoutMinor,
          eventPayoutMinor: payoutMinor,
          creatorCommissionMinor: Math.round(accumulatedPayoutMinor * 0.25),
          currency: "USD",
        },
      },
    );
    return goldenGooseOk();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Postback processing failed.";
    try {
      await db
        .prepare(
          "UPDATE gg_postback_inbox SET diagnostic_code='processing_error',diagnostic_message=?,processing_status='needs_review',response_status=200,response_text='OK' WHERE request_id=?",
        )
        .bind(message.slice(0, 500), requestId)
        .run();
    } catch {
      /* receipt already exists */
    }
    return goldenGooseOk();
  }
}

function callbackSafeHeaders(raw: string, admin: boolean): Record<string, string> {
  let headers: Record<string, string> = {};
  try {
    headers = JSON.parse(raw || "{}");
  } catch {
    /* Ignore malformed optional JSON; the raw receipt remains available for review. */
  }
  if (admin) return headers;
  const sensitive =
    /(authorization|cookie|set-cookie|token|secret|api[-_]?key|^x-forwarded-for$|^cf-connecting-ip$|^x-real-ip$|^forwarded$)/i;
  return Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k, sensitive.test(k) ? "[redacted]" : v]),
  );
}
function callbackSafeBody(raw: string, contentType: string, admin: boolean): string {
  if (admin || !raw) return raw;
  const sensitive =
    /(token|secret|password|email|phone|msisdn|^ip$|ip[-_]?address|authorization|cookie)/i;
  if (contentType.includes("application/json")) {
    try {
      const value = JSON.parse(raw);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        for (const key of Object.keys(value)) if (sensitive.test(key)) value[key] = "[redacted]";
        return JSON.stringify(value);
      }
    } catch {
      /* Ignore malformed optional JSON; the raw receipt remains available for review. */
    }
  }
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(raw);
    for (const key of Array.from(params.keys()))
      if (sensitive.test(key)) params.set(key, "[redacted]");
    return params.toString();
  }
  return "[body hidden for creator privacy]";
}
function callbackRawFields(raw: string, admin: boolean): Record<string, string> {
  let fields: Record<string, string> = {};
  try {
    fields = JSON.parse(raw || "{}");
  } catch {
    /* Ignore malformed optional JSON; the raw receipt remains available for review. */
  }
  if (admin) return fields;
  const sensitive =
    /(authorization|cookie|token|secret|api[-_]?key|email|phone|msisdn|^ip$|ip[-_]?address)/i;
  return Object.fromEntries(
    Object.entries(fields).map(([k, v]) => [k, sensitive.test(k) ? "[redacted]" : v]),
  );
}
async function callbackDetail(
  db: D1Database,
  requestId: string,
  admin: boolean,
  creatorId?: string,
) {
  const row = await db
    .prepare(
      "SELECT i.*,c.offer_key AS click_offer_key,c.created_at AS click_created_at,c.status AS click_status,c.payout_minor AS click_payout_minor,c.currency AS click_currency,c.creator_id AS click_creator_id,c.prize_id AS click_prize_id,c.entry_type AS click_entry_type,c.user_agent AS click_user_agent,c.country AS click_country,c.referrer AS click_referrer,c.campaign_id AS click_campaign_id,o.title AS offer_title,ch.display_name AS creator_name,ch.username AS creator_username FROM gg_postback_inbox i LEFT JOIN gg_clicks c ON c.click_id=i.click_id LEFT JOIN gg_offers o ON o.offer_key=c.offer_key LEFT JOIN creator_channels ch ON ch.user_id=c.creator_id WHERE i.request_id=? LIMIT 1",
    )
    .bind(requestId)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- D1 row shape is supplied by the SQL query.
    .first<any>();
  if (!row || (!admin && (!creatorId || row.click_creator_id !== creatorId))) return null;
  let normalized: Record<string, unknown> = {};
  try {
    normalized = JSON.parse(row.normalized_fields_json || "{}");
  } catch {
    /* Ignore malformed optional JSON; the raw receipt remains available for review. */
  }
  const rawFields = callbackRawFields(row.raw_fields_json, admin);
  const queryRaw = Object.fromEntries(new URLSearchParams(row.raw_query_string || "").entries());
  const query = admin
    ? queryRaw
    : Object.fromEntries(
        Object.entries(queryRaw).map(([k, v]) => [
          k,
          /(token|secret|password|email|phone|msisdn|^ip$|ip[-_]?address)/i.test(k)
            ? "[redacted]"
            : v,
        ]),
      );
  const click = row.click_id
    ? {
        clickId: row.click_id,
        creatorId: row.click_creator_id,
        creatorName: row.creator_name || row.creator_username || row.click_creator_id,
        offerKey: row.click_offer_key,
        offer: row.offer_title || row.click_offer_key,
        createdAt: row.click_created_at,
        status: row.click_status,
        payoutMinor: row.click_payout_minor,
        currency: row.click_currency,
        creatorCommissionMinor: Math.round(Number(row.click_payout_minor || 0) * 0.25),
        entryType: row.click_entry_type,
        userAgent: admin ? row.click_user_agent : null,
        country: admin ? row.click_country : null,
        referrer: row.click_referrer,
        outboundUrl: row.click_campaign_id && row.click_prize_id ? buildGoldenGooseDestination(row.click_campaign_id, row.click_id, row.click_prize_id).toString() : null,
      }
    : null;
  const history = row.click_id
    ? await db
        .prepare(
          "SELECT request_id,received_at,event_type,processing_status,diagnostic_code,response_status,response_text FROM gg_postback_inbox WHERE click_id=? ORDER BY received_at ASC,request_id ASC",
        )
        .bind(row.click_id)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- D1 row shape is supplied by the SQL query.
        .all<any>()
    : { results: [] };
  let unknownFields: string[] = [];
  try {
    unknownFields = JSON.parse(row.unknown_fields_json || "[]");
  } catch {
    /* Ignore malformed optional JSON; the raw receipt remains available for review. */
  }
  return {
    id: row.request_id,
    requestId: row.request_id,
    time: row.received_at,
    status: row.processing_status,
    event: row.event_type,
    clickId: row.click_id,
    profit: normalized.profitUsd ?? rawFields.profit ?? null,
    offer: row.offer_title || row.click_offer_key || row.prize_id,
    method: row.method,
    contentType: row.content_type,
    requestPath: row.request_path,
    rawQueryString: row.raw_query_string,
    diagnosticCode: row.diagnostic_code,
    diagnosticMessage: row.diagnostic_message,
    query,
    headers: callbackSafeHeaders(row.raw_headers_json, admin),
    rawBody: callbackSafeBody(row.raw_request_body || "", row.content_type || "", admin),
    normalized,
    rawFields,
    unknownFields,
    response: { status: row.response_status || 200, text: row.response_text || "OK" },
    click,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- D1 row shape is supplied by the SQL query.
    timeline: history.results.map((x: any) => ({
      requestId: x.request_id,
      time: x.received_at,
      event: x.event_type,
      status: x.processing_status,
      code: x.diagnostic_code,
      responseStatus: x.response_status || 200,
      responseText: x.response_text || "OK",
    })),
    rawBodyTruncated: row.raw_body_truncated === 1,
    creatorName: row.creator_name || row.creator_username || row.click_creator_id || null,
    creatorId: row.click_creator_id || null,
  };
}

export async function handleGoldenGooseRoute(
  request: Request,
  url: URL,
  rawEnv: Record<string, unknown>,
): Promise<Response | null> {
  const path = url.pathname;
  if (
    !path.startsWith("/api/gg/") &&
    path !== "/api/webhooks/goldengoose" &&
    !path.startsWith("/gg/")
  )
    return null;
  const env = rawEnv as GoldenGooseEnv;
  const db = env.XORATV_XSERIES_DB;
  if (!db) return json({ ok: false, error: "Golden Goose tracking database is unavailable." }, 503);
  if (
    path === "/api/gg/postback" ||
    path === "/gg/postback" ||
    path === "/api/webhooks/goldengoose"
  ) {
    return receiveGoldenGoosePostback(request, url, db, env);
  }

  try {
    await ensureTables(db);

    if (
      (path === "/api/gg/creator-activity" || path === "/api/gg/admin/activity") &&
      request.method === "GET"
    ) {
      const admin = path === "/api/gg/admin/activity";
      const creatorId = admin ? undefined : await getAuthenticatedUserId(request);
      if (admin && !verifyAdminSession(request).valid)
        return json({ ok: false, error: "Admin access is required." }, 401);
      if (!admin && !creatorId)
        return json({ ok: false, error: "Sign in to view your activity." }, 401);

      const q = clean(url.searchParams.get("q"), 160);
      const kind = clean(url.searchParams.get("kind"), 16);
      const status = clean(url.searchParams.get("status"), 40);
      const range = clean(url.searchParams.get("range"), 8);
      const eventFilter = clean(url.searchParams.get("event"), 24);
      const cursor = clean(url.searchParams.get("cursor"), 160);
      const cursorParts = cursor ? cursor.split("|") : [];
      const cursorTime = cursorParts.length === 2 ? cursorParts[0] : "";
      const cursorRow = cursorParts.length === 2 ? Number(cursorParts[1]) : 0;
      const validRange = ["1h", "24h", "7d"].includes(range) ? range : "24h";
      const dateModifier = validRange === "1h" ? "-1 hour" : validRange === "7d" ? "-7 days" : "-1 day";
      const clickClauses = ["c.is_share_seed=0"];
      const callbackClauses = ["1=1"];
      if (creatorId) {
        clickClauses.push("c.creator_id=?");
        callbackClauses.push("c.creator_id=?");
      }
      if (q) {
        clickClauses.push("c.click_id LIKE ?");
        callbackClauses.push("(i.click_id LIKE ? OR i.partner_event_id LIKE ?)");
      }
      if (eventFilter && eventFilter !== "all") callbackClauses.push("i.event_type=?");
      if (status && status !== "all") {
        clickClauses.push("c.status=?");
        callbackClauses.push("i.processing_status=?");
      }
      if (range) {
        clickClauses.push("c.created_at >= datetime('now', ?)");
        callbackClauses.push("i.received_at >= datetime('now', ?)");
      }
      if (cursorTime && cursorRow > 0) {
        clickClauses.push("(c.created_at < ? OR (c.created_at = ? AND c.rowid < ?))");
        callbackClauses.push("(i.received_at < ? OR (i.received_at = ? AND i.rowid < ?))");
      }
      const addFilterBinds = (target: unknown[], callback: boolean) => {
        if (creatorId) target.push(creatorId);
        if (q) {
          target.push("%" + q + "%");
          if (callback) target.push("%" + q + "%");
        }
        if (callback && eventFilter && eventFilter !== "all") target.push(eventFilter);
        if (status && status !== "all") target.push(status);
        if (range) target.push(dateModifier);
        if (cursorTime && cursorRow > 0) target.push(cursorTime, cursorTime, cursorRow);
      };
      const clickBinds: unknown[] = [];
      const callbackBinds: unknown[] = [];
      addFilterBinds(clickBinds, false);
      addFilterBinds(callbackBinds, true);
      const clickKind = kind === "callback" ? " AND 1=0" : "";
      const callbackKind = kind === "click" ? " AND 1=0" : "";
      const unionSql = `
        SELECT * FROM (
          SELECT 'click:' || c.click_id AS id,'click' AS kind,c.created_at AS time,c.rowid AS sort_id,
            c.status AS status,c.status AS diagnostic_code,NULL AS event,c.click_id AS click_id,NULL AS partner_event_id,
            NULL AS profit,o.title AS offer,c.entry_type AS entry_type,
            COALESCE(ch.display_name,ch.username,c.creator_id) AS creator_name,c.creator_id AS creator_id,
            NULL AS request_id,c.payout_minor AS payout_minor,c.currency AS currency
          FROM gg_clicks c LEFT JOIN gg_offers o ON o.offer_key=c.offer_key
          LEFT JOIN creator_channels ch ON ch.user_id=c.creator_id
          WHERE ${clickClauses.join(" AND ")}${clickKind}
          UNION ALL
          SELECT 'callback:' || i.request_id AS id,'callback' AS kind,i.received_at AS time,i.rowid AS sort_id,
            i.processing_status AS status,i.diagnostic_code AS diagnostic_code,i.event_type AS event,i.click_id AS click_id,
            i.partner_event_id AS partner_event_id,
            COALESCE(json_extract(i.normalized_fields_json,'$.profitUsd'),json_extract(i.raw_fields_json,'$.profit')) AS profit,
            COALESCE(o.title,c.offer_key,i.prize_id) AS offer,c.entry_type AS entry_type,
            COALESCE(ch.display_name,ch.username,c.creator_id) AS creator_name,c.creator_id AS creator_id,
            i.request_id AS request_id,c.payout_minor AS payout_minor,c.currency AS currency
          FROM gg_postback_inbox i LEFT JOIN gg_clicks c ON c.click_id=i.click_id
          LEFT JOIN gg_offers o ON o.offer_key=c.offer_key
          LEFT JOIN creator_channels ch ON ch.user_id=c.creator_id
          WHERE ${callbackClauses.join(" AND ")}${callbackKind}
        ) ORDER BY time DESC,sort_id DESC LIMIT 100
      `;
      const activityRows = await db.prepare(unionSql).bind(...clickBinds,...callbackBinds).all<Record<string, unknown>>();
      const countClickBinds: unknown[] = [];
      const countCallbackBinds: unknown[] = [];
      const countBase = (target: unknown[], callback: boolean) => {
        if (creatorId) target.push(creatorId);
        if (q) {
          target.push("%" + q + "%");
          if (callback) target.push("%" + q + "%");
        }
        if (callback && eventFilter && eventFilter !== "all") target.push(eventFilter);
        if (status && status !== "all") target.push(status);
        if (range) target.push(dateModifier);
      };
      countBase(countClickBinds, false);
      countBase(countCallbackBinds, true);
      const countClickClauses = clickClauses.filter((clause) => !clause.startsWith("(c.created_at <"));
      const countCallbackClauses = callbackClauses.filter((clause) => !clause.startsWith("(i.received_at <"));
      const clickCount = await db.prepare(
        "SELECT COUNT(*) AS total FROM gg_clicks c WHERE " + countClickClauses.join(" AND "),
      ).bind(...countClickBinds).first<{ total: number }>();
      const callbackCount = await db.prepare(
        "SELECT COUNT(*) AS total,SUM(CASE WHEN i.processing_status='converted' THEN 1 ELSE 0 END) AS converted,SUM(CASE WHEN i.processing_status='pending' THEN 1 ELSE 0 END) AS pending,SUM(CASE WHEN i.processing_status='needs_review' THEN 1 ELSE 0 END) AS needs_review FROM gg_postback_inbox i LEFT JOIN gg_clicks c ON c.click_id=i.click_id WHERE " + countCallbackClauses.join(" AND "),
      ).bind(...countCallbackBinds).first<{ total: number; converted: number | null; pending: number | null; needs_review: number | null }>();
      const unmatchedBinds: unknown[] = admin ? [dateModifier] : [creatorId, dateModifier];
      const unmatched = await db.prepare(
        "SELECT COUNT(*) AS total FROM gg_postback_inbox i LEFT JOIN gg_clicks c ON c.click_id=i.click_id WHERE " + (admin ? "1=1" : "c.creator_id=?") + " AND i.processing_status='unmatched' AND i.received_at >= datetime('now', ?)",
      ).bind(...unmatchedBinds).first<{ total: number }>();
      const rows = activityRows.results.map((row) => ({
        id: String(row.id),
        kind: String(row.kind),
        time: toIsoUtc(String(row.time)) || String(row.time),
        rowId: Number(row.sort_id),
        status: String(row.status || ""),
        diagnosticCode: row.diagnostic_code ? String(row.diagnostic_code) : null,
        event: row.event ? String(row.event) : null,
        clickId: row.click_id ? String(row.click_id) : null,
        partnerEventId: row.partner_event_id ? String(row.partner_event_id) : null,
        profit: row.profit ?? null,
        offer: row.offer ? String(row.offer) : null,
        entryType: row.entry_type ? String(row.entry_type) : null,
        creatorName: admin && row.creator_name ? String(row.creator_name) : null,
        creatorId: admin && row.creator_id ? String(row.creator_id) : null,
        requestId: row.request_id ? String(row.request_id) : null,
        creatorCommissionMinor: row.payout_minor == null ? 0 : Math.round(Number(row.payout_minor) * 0.25),
        currency: row.currency ? String(row.currency) : "USD",
      }));
      const last = activityRows.results[activityRows.results.length - 1];
      const creatorTotals = admin ? await db.prepare(
        "SELECT c.creator_id,COALESCE(ch.display_name,ch.username,c.creator_id) AS creator_name,COUNT(*) AS received,SUM(CASE WHEN c.status='pending' THEN 1 ELSE 0 END) AS leads,SUM(CASE WHEN c.status='converted' THEN 1 ELSE 0 END) AS converted,COALESCE(SUM(CASE WHEN c.status='converted' AND c.currency='USD' THEN MIN(COALESCE(c.released_minor,0),ROUND(COALESCE(c.payout_minor,0)*0.25)) ELSE 0 END),0) AS released_minor,COALESCE(SUM(CASE WHEN c.status='converted' AND c.forfeited_at IS NULL THEN MAX(0,ROUND(COALESCE(c.payout_minor,0)*0.25)-COALESCE(c.released_minor,0)) ELSE 0 END),0) AS pending_minor,COALESCE(SUM(CASE WHEN c.status='converted' AND c.hold_flag=1 AND c.forfeited_at IS NULL THEN MAX(0,ROUND(COALESCE(c.payout_minor,0)*0.25)-COALESCE(c.released_minor,0)) ELSE 0 END),0) AS on_hold_minor,(SELECT COUNT(*) FROM gg_reports r WHERE r.creator_id=c.creator_id) AS reports FROM gg_clicks c LEFT JOIN creator_channels ch ON ch.user_id=c.creator_id WHERE c.is_share_seed=0 GROUP BY c.creator_id ORDER BY received DESC",
      ).all<Record<string, unknown>>() : null;
      const health = admin
        ? await db.prepare(
            "SELECT MAX(received_at) AS last_callback_at,SUM(CASE WHEN diagnostic_code='processing_error' AND received_at >= datetime('now','-24 hours') THEN 1 ELSE 0 END) AS processing_errors_24h FROM gg_postback_inbox",
          ).first<{ last_callback_at: string | null; processing_errors_24h: number | null }>()
        : null;
      return json({
        ok: true,
        rows,
        counts: {
          clicks: clickCount?.total || 0,
          callbacks: callbackCount?.total || 0,
          converted: callbackCount?.converted || 0,
          pending: callbackCount?.pending || 0,
          needs_review: callbackCount?.needs_review || 0,
          ...(admin ? { unmatched: unmatched?.total || 0 } : {}),
        },
        creatorTotals: creatorTotals?.results || undefined,
        receiverHealth: health ? {
          lastCallbackAt: toIsoUtc(health.last_callback_at ?? undefined),
          processingErrors24h: health.processing_errors_24h || 0,
        } : undefined,
        nextCursor: last ? String(last.time) + "|" + String(last.sort_id) : null,
      });
    }

    if (path === "/api/gg/visitor-context" && request.method === "GET") {
      const secret = clean(env.GG_CONTEXT_SECRET, 512);
      if (!secret) return json({ ok: false, error: "Visitor recovery is not configured." }, 503);
      const visitor = await verifyVisitorToken(secret, readCookie(request, "xora_gg"));
      if (!visitor?.ids.length) return json({ ok: true, entries: [] });
      const entries = [];
      for (const item of visitor.ids.slice(-4).reverse()) {
        const click = await db.prepare("SELECT c.click_id,c.offer_key,c.created_at,c.status,o.title AS offer_title FROM gg_clicks c LEFT JOIN gg_offers o ON o.offer_key=c.offer_key WHERE c.click_id=? AND c.is_share_seed=0 LIMIT 1")
          .bind(item.id).first<Record<string, unknown>>();
        if (!click) continue;
        const report = await db.prepare("SELECT report_id FROM gg_reports WHERE click_id=? ORDER BY created_at DESC LIMIT 1")
          .bind(item.id).first<{ report_id: string }>().catch(() => null);
        entries.push({
          ref: String(click.click_id).slice(-4),
          offer: String(click.offer_title || click.offer_key || "Promotion"),
          openedAt: toIsoUtc(String(click.created_at)) || String(click.created_at),
          state: click.status === "converted" ? "confirmed" : click.status === "pending" ? "lead" : click.status === "cancelled" ? "cancelled" : "waiting",
          reportable: Date.now() - new Date(String(click.created_at)).getTime() <= 15 * 60 * 1000,
          existingTicketId: report?.report_id || null,
          token: await signedVisitorToken(secret, { ids: [item] }),
        });
      }
      return json({ ok: true, entries });
    }

    if (path.startsWith("/api/gg/reports/") && request.method === "GET") {
      const secret = clean(env.GG_CONTEXT_SECRET, 512);
      if (!secret) return json({ ok: false, error: "Visitor recovery is not configured." }, 503);
      const ticketId = clean(decodeURIComponent(path.slice("/api/gg/reports/".length)), 40);
      const token = readCookie(request, "xora_gg_ticket");
      const [encoded, signature] = token.split(".");
      let tokenTicketId = "";
      if (encoded && signature === await hmacSha256Hex(secret, encoded)) {
        try {
          tokenTicketId = String(JSON.parse(atob(encoded.replace(/-/g, "+").replace(/_/g, "/"))).ticketId || "");
        } catch { tokenTicketId = ""; }
      }
      const creatorId = await getAuthenticatedUserId(request);
      const report = await db.prepare("SELECT creator_id FROM gg_reports WHERE report_id=? LIMIT 1")
        .bind(ticketId).first<{ creator_id: string | null }>().catch(() => null);
      if (!report || (tokenTicketId !== ticketId && (!creatorId || report.creator_id !== creatorId)))
        return json({ ok: false, error: "Ticket not found." }, 404);
      const supportStore = createSupportStore(env, legacyGoldenGooseSupportStore());
      const ticket = await supportStore.getTicket(ticketId);
      if (!ticket) return json({ ok: false, error: "Ticket not found." }, 404);
      return json({ ok: true, ticket: {
        id: ticketId, status: ticket.status, subject: ticket.subject,
        message: ticket.message, replies: [], updatedAt: ticket.updatedAt,
      } });
    }

    if (path === "/api/gg/reports" && request.method === "POST") {
      const secret = clean(env.GG_CONTEXT_SECRET, 512);
      if (!secret) return json({ ok: false, error: "Visitor recovery is not configured." }, 503);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      if (clean(body.website, 120)) return json({ ok: true, ticketId: null });
      const message = clean(body.message, 2000);
      if (message.length < 10) return json({ ok: false, error: "Please describe the issue in at least 10 characters." }, 400);
      const creatorId = await getAuthenticatedUserId(request);
      const visitor = await verifyVisitorToken(secret, readCookie(request, "xora_gg"));
      const selectedToken = typeof body.token === "string" ? await verifyVisitorToken(secret, body.token) : null;
      const requestedClickId = clean(body.clickId, 64).toLowerCase();
      const recoveryCode = clean(body.recoveryCode, 16).replace(/-/g, "").toUpperCase();
      let recoveryClickId = "";
      if (/^[0-9A-HJKMNP-TV-Z]{8}$/.test(recoveryCode)) {
        const recovered = await db.prepare("SELECT click_id FROM gg_clicks WHERE recovery_code=? LIMIT 1")
          .bind(recoveryCode).first<{ click_id: string }>().catch(() => null);
        recoveryClickId = recovered?.click_id || "";
      }
      const clickId = creatorId && /^[a-f0-9]{32}$/.test(requestedClickId)
        ? requestedClickId
        : selectedToken?.ids[0]?.id || recoveryClickId || (visitor?.ids.some((item) => item.id === requestedClickId)
          ? requestedClickId
          : visitor?.ids.slice(-1)[0]?.id || "");
      if (!clickId || !/^[a-f0-9]{32}$/.test(clickId))
        return json({ ok: false, error: "We could not match this report to a recent promotion visit. Use its recovery reference or sign in." }, 400);
      const click = await db.prepare("SELECT click_id,creator_id,offer_key,created_at,status FROM gg_clicks WHERE click_id=? AND is_share_seed=0 LIMIT 1")
        .bind(clickId).first<Record<string, unknown>>();
      if (!click || (creatorId && click.creator_id !== creatorId)) return json({ ok: false, error: "Promotion visit not found." }, 404);
      if (!creatorId && !recoveryClickId && Date.now() - new Date(String(click.created_at)).getTime() > 15 * 60 * 1000)
        return json({ ok: false, error: "The quick-report window has expired. Sign in or use the recovery reference for help." }, 409);
      const existing = await db.prepare("SELECT report_id FROM gg_reports WHERE click_id=? LIMIT 1")
        .bind(clickId).first<{ report_id: string }>().catch(() => null);
      if (existing) return json({ ok: true, ticketId: existing.report_id, existing: true });
      const reporterHash = await hmacSha256Hex(secret, request.headers.get("cf-connecting-ip") || creatorId || "anonymous");
      const rate = await db.prepare("SELECT COUNT(*) AS total FROM gg_reports WHERE reporter=? AND created_at>=datetime('now','-1 day')")
        .bind(reporterHash).first<{ total: number }>().catch(() => null);
      if (Number(rate?.total || 0) >= 3) return json({ ok: false, error: "Daily report limit reached. Please try again tomorrow." }, 429);
      const ticketId = "XORA-" + new Date().toISOString().slice(0,10).replace(/-/g,"") + "-" + newClickId().slice(0,6).toUpperCase();
      const now = new Date().toISOString();
      const offer = await db.prepare("SELECT title FROM gg_offers WHERE offer_key=? LIMIT 1").bind(String(click.offer_key)).first<{title:string}>();
      const ticket = {
        id: ticketId, rtdbKey: ticketId, user_id: creatorId || "", email: clean(body.email, 160) || null,
        display_name: null, username: null, category: "report", subject: "Subscription / earnings",
        message: "Golden Goose visit " + clickId + " · " + String(offer?.title || click.offer_key) + " · " + String(click.created_at) + "\\n" + message,
        status: "open", priority: "high", created_at: Date.now(), updated_at: Date.now(),
        context: { clickId, offer: String(offer?.title || click.offer_key), openedAt: String(click.created_at), status: String(click.status) },
      };
      const supportStore = createSupportStore(env, legacyGoldenGooseSupportStore());
      await supportStore.createTicket({
        ticketId, userId: creatorId || null, email: clean(body.email, 160) || null,
        displayName: null, username: null, category: "report", subject: "Subscription / earnings",
        message: ticket.message, status: "open", priority: "high", createdAt: now, updatedAt: now,
        context: ticket.context,
      });
      await db.prepare("INSERT INTO gg_reports(report_id,rtdb_key,click_id,reporter,creator_id,created_at) VALUES (?,?,?,?,?,?)")
        .bind(ticketId, env.XORATV_SUPPORT_STORE === "d1" ? null : ticketId, clickId, reporterHash, creatorId || null, now).run();
      const ticketToken = await signedVisitorToken(secret, { ticketId });
      return new Response(JSON.stringify({ ok: true, ticketId }), { status: 200, headers: { ...JSON_HEADERS, "Set-Cookie": "xora_gg_ticket=" + ticketToken + "; Max-Age=34560000; Path=/; Secure; HttpOnly; SameSite=Lax" } });
    }

    if (path.startsWith("/api/gg/clicks/") && request.method === "GET") {
      const clickId = clean(decodeURIComponent(path.slice("/api/gg/clicks/".length)), 64).toLowerCase();
      if (!/^[a-f0-9]{32}$/.test(clickId))
        return json({ ok: false, error: "A valid click ID is required." }, 400);
      const admin = verifyAdminSession(request).valid;
      const creatorId = admin ? undefined : await getAuthenticatedUserId(request);
      if (!admin && !creatorId)
        return json({ ok: false, error: "Sign in to view click details." }, 401);
      const click = await db.prepare(
        "SELECT c.*,o.title AS offer_title,COALESCE(ch.display_name,ch.username,c.creator_id) AS creator_name FROM gg_clicks c LEFT JOIN gg_offers o ON o.offer_key=c.offer_key LEFT JOIN creator_channels ch ON ch.user_id=c.creator_id WHERE c.click_id=? AND c.is_share_seed=0 LIMIT 1",
      ).bind(clickId).first<Record<string, unknown>>();
      if (!click || (!admin && click.creator_id !== creatorId))
        return json({ ok: false, error: "Click not found." }, 404);
      const callbackRows = await db.prepare(
        "SELECT request_id FROM gg_postback_inbox WHERE click_id=? ORDER BY received_at DESC,rowid DESC",
      ).bind(clickId).all<{request_id:string}>();
      const callbacks = [];
      for (const row of callbackRows.results) {
        const detail = await callbackDetail(db,row.request_id,admin,creatorId ?? undefined);
        if (detail) callbacks.push(detail);
      }
      const adminActions = await db.prepare("SELECT action_id,action,amount_minor,reason,note,created_at FROM gg_admin_actions WHERE click_id=? ORDER BY created_at ASC,rowid ASC")
        .bind(clickId).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
      const { user_agent, referrer, country, ...safeClick } = click;
      const entryType = String(click.entry_type || "");
      const shareSeedId = String(click.share_seed_id || "");
      const clickRequestPath = entryType === "share_page" ? "/gg/share-page/" + shareSeedId : "/gg/direct/" + shareSeedId;
      const clickRequestHeaders = {
        ...(referrer ? { referer: String(referrer) } : {}),
        ...(user_agent ? { "user-agent": String(user_agent) } : {}),
        ...(admin && country ? { "cf-ipcountry": String(country) } : {}),
      };
      const clickRequestQuery = { p1: "{p1}" };
      const clickResponseTarget = entryType === "share_page" ? "/gg/go/" + clickId : (click.campaign_id && click.prize_id ? buildGoldenGooseDestination(String(click.campaign_id), clickId, String(click.prize_id)).toString() : "");
      return json({
        ok: true,
        click: {
          ...safeClick,
          created_at: toIsoUtc(String(click.created_at)),
          converted_at: toIsoUtc((click.converted_at as string | null) ?? undefined),
          entry_type: click.entry_type || null,
          creator_name: admin ? click.creator_name : undefined,
          user_agent: admin ? user_agent : undefined,
          country: admin ? country : undefined,
          referrer: referrer || null,
          outboundUrl: click.campaign_id && click.prize_id
            ? buildGoldenGooseDestination(String(click.campaign_id), clickId, String(click.prize_id)).toString()
            : null,
          requestEvidence: {
            method: "GET", path: clickRequestPath, query: clickRequestQuery, headers: clickRequestHeaders,
            response: { status: 302, text: "302 to " + clickResponseTarget }, time: toIsoUtc(String(click.created_at)),
          },
          creatorCommissionMinor: Math.round(Number(click.payout_minor || 0) * 0.25),
        },
        callbacks,
        adminActions: adminActions.results.map((item) => ({
          actionId: item.action_id, action: item.action, amountMinor: item.amount_minor,
          reason: admin ? item.reason : undefined, note: admin ? item.note : undefined, time: toIsoUtc(String(item.created_at)),
        })),
        timeline: [
          { kind: "click", time: toIsoUtc(String(click.created_at)), status: click.status },
          ...callbacks.map((item) => ({ kind: "callback", time: item.time, status: item.status, event: item.event })),
          ...adminActions.results.map((item) => ({ kind: "admin_action", time: toIsoUtc(String(item.created_at)), status: "recorded", event: String(item.action) })),
        ].sort((a,b) => String(a.time).localeCompare(String(b.time))),
      });
    }

    if (path === "/api/gg/creator-callbacks" && request.method === "GET") {
      const creatorId = await getAuthenticatedUserId(request);
      if (!creatorId)
        return json({ ok: false, error: "Sign in to view your callback activity." }, 401);
      const status = clean(url.searchParams.get("status"), 40),
        q = clean(url.searchParams.get("q"), 160),
        range = clean(url.searchParams.get("range"), 8),
        cursor = clean(url.searchParams.get("cursor"), 80),
        eventFilter = clean(url.searchParams.get("event"), 24);
      const clauses = ["c.creator_id=?"];
      const binds: unknown[] = [creatorId];
      if (status && status !== "all") {
        clauses.push("i.processing_status=?");
        binds.push(status);
      }
      if (eventFilter && eventFilter !== "all") {
        clauses.push("i.event_type=?");
        binds.push(eventFilter);
      }
      if (q) {
        clauses.push("(i.click_id LIKE ? OR i.partner_event_id LIKE ?)");
        binds.push("%" + q + "%", "%" + q + "%");
      }
      if (["1h", "24h", "7d"].includes(range)) {
        clauses.push("i.received_at >= datetime('now', ?)");
        binds.push(range === "1h" ? "-1 hour" : range === "24h" ? "-1 day" : "-7 days");
      }
      if (cursor) {
        clauses.push("i.received_at < ?");
        binds.push(cursor);
      }
      const rows = await db
        .prepare(
          "SELECT i.request_id,i.received_at,i.processing_status,i.event_type,i.click_id,i.partner_event_id,i.raw_fields_json,i.normalized_fields_json,o.title AS offer_title,c.offer_key FROM gg_postback_inbox i INNER JOIN gg_clicks c ON c.click_id=i.click_id LEFT JOIN gg_offers o ON o.offer_key=c.offer_key WHERE " +
            clauses.join(" AND ") +
            " ORDER BY i.received_at DESC LIMIT 50",
        )
        .bind(...binds)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- D1 row shape is supplied by the SQL query.
        .all<any>();
      const summary = await db
        .prepare(
          "SELECT COUNT(*) AS received,SUM(CASE WHEN i.processing_status='converted' THEN 1 ELSE 0 END) AS converted,SUM(CASE WHEN i.processing_status='pending' THEN 1 ELSE 0 END) AS pending,SUM(CASE WHEN i.processing_status='needs_review' THEN 1 ELSE 0 END) AS needs_review,SUM(CASE WHEN i.processing_status='unmatched' THEN 1 ELSE 0 END) AS unmatched FROM gg_postback_inbox i INNER JOIN gg_clicks c ON c.click_id=i.click_id WHERE c.creator_id=?",
        )
        .bind(creatorId)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- D1 row shape is supplied by the SQL query.
        .first<any>();
      return json({
        ok: true,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- D1 row shape is supplied by the SQL query.
        rows: rows.results.map((r: any) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- D1 row shape is supplied by the SQL query.
          let raw: any = {},
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- D1 row shape is supplied by the SQL query.
            norm: any = {};
          try {
            raw = JSON.parse(r.raw_fields_json || "{}");
          } catch {
            /* Ignore malformed optional JSON; the raw receipt remains available for review. */
          }
          try {
            norm = JSON.parse(r.normalized_fields_json || "{}");
          } catch {
            /* Ignore malformed optional JSON; the raw receipt remains available for review. */
          }
          return {
            id: r.request_id,
            time: r.received_at,
            status: r.processing_status,
            event: r.event_type,
            clickId: r.click_id,
            shortClickId: r.click_id
              ? String(r.click_id).slice(0, 6) + "..." + String(r.click_id).slice(-4)
              : "",
            partnerEventId: r.partner_event_id,
            profit: norm.profitUsd ?? raw.profit ?? null,
            offer: r.offer_title || r.offer_key,
          };
        }),
        summary: summary || {},
        nextCursor: rows.results.length ? rows.results[rows.results.length - 1].received_at : null,
      });
    }

    if (path.startsWith("/api/gg/callbacks/") && request.method === "GET") {
      const requestId = decodeURIComponent(path.slice("/api/gg/callbacks/".length));
      const admin = verifyAdminSession(request).valid;
      const creatorId = admin ? undefined : await getAuthenticatedUserId(request);
      if (!admin && !creatorId)
        return json({ ok: false, error: "Sign in to view callback details." }, 401);
      const detail = await callbackDetail(db, requestId, admin, creatorId ?? undefined);
      if (!detail) return json({ ok: false, error: "Callback not found." }, 404);
      return json({ ok: true, detail });
    }

    if (path === "/api/gg/admin/callbacks" && request.method === "GET") {
      if (!verifyAdminSession(request).valid)
        return json({ ok: false, error: "Admin access is required." }, 401);
      const q = clean(url.searchParams.get("q"), 160),
        status = clean(url.searchParams.get("status"), 40),
        range = clean(url.searchParams.get("range"), 8),
        eventFilter = clean(url.searchParams.get("event"), 24);
      const clauses: string[] = [];
      const binds: unknown[] = [];
      if (status && status !== "all") {
        clauses.push("i.processing_status=?");
        binds.push(status);
      }
      if (eventFilter && eventFilter !== "all") {
        clauses.push("i.event_type=?");
        binds.push(eventFilter);
      }
      if (q) {
        clauses.push("(i.click_id LIKE ? OR i.partner_event_id LIKE ?)");
        binds.push("%" + q + "%", "%" + q + "%");
      }
      if (["1h", "24h", "7d"].includes(range)) {
        clauses.push("i.received_at >= datetime('now', ?)");
        binds.push(range === "1h" ? "-1 hour" : range === "24h" ? "-1 day" : "-7 days");
      }
      const where = clauses.length ? " WHERE " + clauses.join(" AND ") : "";
      const rows = await db
        .prepare(
          "SELECT i.request_id,i.received_at,i.processing_status,i.event_type,i.click_id,i.partner_event_id,i.raw_fields_json,i.normalized_fields_json,o.title AS offer_title,c.offer_key,ch.display_name AS creator_name,ch.username AS creator_username,c.creator_id FROM gg_postback_inbox i LEFT JOIN gg_clicks c ON c.click_id=i.click_id LEFT JOIN gg_offers o ON o.offer_key=c.offer_key LEFT JOIN creator_channels ch ON ch.user_id=c.creator_id" +
            where +
            " ORDER BY i.received_at DESC LIMIT 100",
        )
        .bind(...binds)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- D1 row shape is supplied by the SQL query.
        .all<any>();
      const totals = await db
        .prepare(
          "SELECT c.creator_id,COALESCE(ch.display_name,ch.username,c.creator_id) AS creator_name,COUNT(*) AS received,SUM(CASE WHEN i.processing_status='converted' THEN 1 ELSE 0 END) AS converted FROM gg_postback_inbox i INNER JOIN gg_clicks c ON c.click_id=i.click_id LEFT JOIN creator_channels ch ON ch.user_id=c.creator_id GROUP BY c.creator_id ORDER BY received DESC",
        )
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- D1 row shape is supplied by the SQL query.
        .all<any>();
      return json({
        ok: true,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- D1 row shape is supplied by the SQL query.
        rows: rows.results.map((r: any) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- D1 row shape is supplied by the SQL query.
          let raw: any = {},
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- D1 row shape is supplied by the SQL query.
            norm: any = {};
          try {
            raw = JSON.parse(r.raw_fields_json || "{}");
          } catch {
            /* Ignore malformed optional JSON; the raw receipt remains available for review. */
          }
          try {
            norm = JSON.parse(r.normalized_fields_json || "{}");
          } catch {
            /* Ignore malformed optional JSON; the raw receipt remains available for review. */
          }
          return {
            id: r.request_id,
            time: r.received_at,
            status: r.processing_status,
            event: r.event_type,
            clickId: r.click_id,
            shortClickId: r.click_id
              ? String(r.click_id).slice(0, 6) + "..." + String(r.click_id).slice(-4)
              : "",
            partnerEventId: r.partner_event_id,
            profit: norm.profitUsd ?? raw.profit ?? null,
            offer: r.offer_title || r.offer_key,
            creatorName: r.creator_name || r.creator_username || r.creator_id,
            creatorId: r.creator_id,
          };
        }),
        creatorTotals: totals.results,
      });
    }

    if (path === "/api/gg/offers" && request.method === "GET") {
      const userId = await getAuthenticatedUserId(request);
      if (!userId)
        return json({ ok: false, error: "Sign in to access Creator Studio promotions." }, 401);
      const rows = await db
        .prepare(
          "SELECT offer_key, title, campaign_code, is_active FROM gg_offers WHERE deleted_at IS NULL ORDER BY created_at DESC",
        )
        .all<{ offer_key: string; title: string; campaign_code: string; is_active: number }>();
      return json({
        ok: true,
        offers: rows.results.map((row) => ({
          offerKey: row.offer_key,
          title: row.title,
          campaignCode: row.campaign_code,
          active: row.is_active === 1,
        })),
      });
    }

    if (path === "/api/gg/admin/reconcile" && request.method === "POST") {
      const adminSession = verifyAdminSession(request);
      if (!adminSession.valid) return json({ ok: false, error: "Admin access is required." }, 401);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const mode = clean(body.mode, 16) || "preview";
      const rows = Array.isArray(body.rows) ? body.rows.slice(0, 1000) as Array<Record<string, unknown>> : [];
      if (mode === "preview") {
        const groups: Record<string, Array<Record<string, unknown>>> = {
          matched_agrees: [], matched_no_sale: [], amount_differs: [], not_our_id: [], ours_converted_missing: [],
        };
        const suppliedIds = new Set<string>();
        for (const row of rows) {
          const clickId = clean(row.clickId || row.p1, 64).toLowerCase();
          if (!/^[a-f0-9]{32}$/.test(clickId)) { groups.not_our_id.push({ ...row }); continue; }
          suppliedIds.add(clickId);
          const click = await db.prepare("SELECT click_id,status,payout_minor,currency,offer_key FROM gg_clicks WHERE click_id=? AND is_share_seed=0 LIMIT 1")
            .bind(clickId).first<Record<string, unknown>>();
          if (!click) { groups.not_our_id.push({ ...row, clickId }); continue; }
          const reportedProfit = Number(row.profitMinor ?? Math.round(Number(row.profit || 0) * 100));
          const storedProfit = Number(click.payout_minor || 0);
          if (click.status !== "converted") groups.matched_no_sale.push({ ...row, clickId, storedStatus: click.status });
          else if (Number.isFinite(reportedProfit) && reportedProfit !== storedProfit) groups.amount_differs.push({ ...row, clickId, storedProfitMinor: storedProfit, reportedProfitMinor: reportedProfit });
          else groups.matched_agrees.push({ ...row, clickId, storedProfitMinor: storedProfit });
        }
        if (body.complete === true) {
          const start = clean(body.startAt, 40) || "1970-01-01";
          const end = clean(body.endAt, 40) || "9999-12-31";
          const missing = await db.prepare("SELECT click_id,creator_id,offer_key,payout_minor,converted_at FROM gg_clicks WHERE status='converted' AND is_share_seed=0 AND converted_at>=? AND converted_at<=? ORDER BY converted_at ASC LIMIT 1000")
            .bind(start, end).all<Record<string, unknown>>();
          groups.ours_converted_missing = missing.results.filter((item) => !suppliedIds.has(String(item.click_id))).map((item) => ({ ...item }));
        }
        return json({ ok: true, mode: "preview", groups, counts: Object.fromEntries(Object.entries(groups).map(([key,value]) => [key,value.length])) });
      }
      if (mode !== "apply") return json({ ok: false, error: "Mode must be preview or apply." }, 400);
      const reason = clean(body.reason, 500);
      const action = clean(body.action, 16);
      const selected = Array.isArray(body.clickIds) ? body.clickIds.map((x) => clean(x,64).toLowerCase()).filter((x) => /^[a-f0-9]{32}$/.test(x)).slice(0,100) : [];
      if (!reason || !["release","forfeit","credit"].includes(action) || !selected.length)
        return json({ ok: false, error: "Apply requires a reason, supported action and selected click IDs." }, 400);
      const batchId = crypto.randomUUID();
      let applied = 0;
      for (const clickId of selected) {
        const click = await db.prepare("SELECT click_id,creator_id,status,payout_minor,currency,released_minor,hold_flag,forfeited_at,review_flag FROM gg_clicks WHERE click_id=? AND is_share_seed=0 LIMIT 1")
          .bind(clickId).first<Record<string, unknown>>();
        if (!click) continue;
        const row = rows.find((item) => clean(item.clickId || item.p1,64).toLowerCase() === clickId);
        if (action === "release") {
          const total = click.status === "converted" && click.currency === "USD" ? Math.round(Number(click.payout_minor || 0)*0.25) : 0;
          const amount = Math.max(0,total-Number(click.released_minor || 0));
          if (!amount || click.hold_flag===1 || click.forfeited_at || click.review_flag) continue;
          await db.batch([
            db.prepare("UPDATE gg_clicks SET released_minor=COALESCE(released_minor,0)+? WHERE click_id=? AND hold_flag=0 AND forfeited_at IS NULL AND COALESCE(review_flag,'')=''").bind(amount,clickId),
            db.prepare("INSERT INTO gg_admin_actions(action_id,click_id,creator_id,action,amount_minor,reason,admin_id,batch_id) SELECT ?,?,?, 'release', ?,?,?,? WHERE changes()>0")
              .bind(crypto.randomUUID(),clickId,String(click.creator_id||""),amount,reason,adminSession.session?.sessionId||"admin",batchId),
          ]);
          applied++;
        } else if (action === "forfeit") {
          const total = Math.round(Number(click.payout_minor || 0)*0.25);
          const amount = Math.max(0,total-Number(click.released_minor || 0));
          if (!amount || click.forfeited_at || click.status!=="converted") continue;
          await db.batch([
            db.prepare("UPDATE gg_clicks SET forfeited_at=CURRENT_TIMESTAMP,forfeit_reason=? WHERE click_id=? AND forfeited_at IS NULL").bind(reason,clickId),
            db.prepare("INSERT INTO gg_admin_actions(action_id,click_id,creator_id,action,amount_minor,reason,admin_id,batch_id) SELECT ?,?,?, 'forfeit', ?,?,?,? WHERE changes()>0")
              .bind(crypto.randomUUID(),clickId,String(click.creator_id||""),amount,reason,adminSession.session?.sessionId||"admin",batchId),
          ]);
          applied++;
        } else if (action === "credit") {
          const profitMinor = Math.floor(Number(row?.profitMinor ?? 0));
          if (profitMinor<=0 || click.status==="converted") continue;
          const commission = Math.round(profitMinor*0.25);
          const eventKey = "gg:reconcile:"+batchId+":"+clickId;
          await db.batch([
            db.prepare("UPDATE gg_clicks SET status='converted',converted_at=CURRENT_TIMESTAMP,payout_minor=?,currency='USD',source='manual' WHERE click_id=? AND status<>'converted'").bind(profitMinor,clickId),
            db.prepare("INSERT OR IGNORE INTO gg_earning_events(event_key,click_id,creator_id,payout_minor,commission_minor,source) SELECT ?,?,?,?,?,'manual' WHERE changes()>0").bind(eventKey,clickId,String(click.creator_id||""),profitMinor,commission),
            db.prepare("INSERT INTO gg_admin_actions(action_id,click_id,creator_id,action,amount_minor,reason,admin_id,batch_id) SELECT ?,?,?, 'credit', ?,?,?,? WHERE changes()>0")
              .bind(crypto.randomUUID(),clickId,String(click.creator_id||""),commission,reason,adminSession.session?.sessionId||"admin",batchId),
          ]);
          applied++;
        }
      }
      return json({ ok: true, mode: "apply", batchId, action, applied, requested: selected.length });
    }

    if (path === "/api/gg/admin/review" && request.method === "GET") {
      if (!verifyAdminSession(request).valid) return json({ ok: false, error: "Admin access is required." }, 401);
      const rows = await db.prepare(`
        SELECT c.click_id,c.creator_id,COALESCE(ch.display_name,ch.username,c.creator_id) AS creator_name,
          c.offer_key,o.title AS offer_title,c.status,c.review_flag,c.hold_flag,c.hold_reason,
          c.payout_minor,c.currency,c.released_minor,c.created_at,c.converted_at,
          MAX(0,ROUND(COALESCE(c.payout_minor,0)*0.25)-COALESCE(c.released_minor,0)) AS pending_minor,
          CASE WHEN c.status='needs_review' THEN 'needs_review'
            WHEN c.review_flag='cancel_after_sale' THEN 'cancel_after_sale'
            WHEN c.hold_flag=1 THEN 'held'
            WHEN EXISTS(SELECT 1 FROM gg_reports r WHERE r.click_id=c.click_id) THEN 'open_report'
            ELSE 'awaiting_release' END AS queue_reason
        FROM gg_clicks c
        LEFT JOIN creator_channels ch ON ch.user_id=c.creator_id
        LEFT JOIN gg_offers o ON o.offer_key=c.offer_key
        WHERE c.is_share_seed=0 AND (
          c.status='needs_review' OR c.review_flag IS NOT NULL OR c.hold_flag=1 OR
          (c.status='converted' AND c.forfeited_at IS NULL AND COALESCE(c.released_minor,0)<ROUND(COALESCE(c.payout_minor,0)*0.25)) OR
          EXISTS(SELECT 1 FROM gg_reports r WHERE r.click_id=c.click_id)
        )
        ORDER BY c.created_at ASC,c.rowid ASC LIMIT 250
      `).all<Record<string, unknown>>();
      return json({ ok: true, rows: rows.results });
    }

    if (path.startsWith("/api/gg/admin/reports/") && path.endsWith("/link") && request.method === "POST") {
      const adminSession = verifyAdminSession(request);
      if (!adminSession.valid) return json({ ok: false, error: "Admin access is required." }, 401);
      const reportId = clean(decodeURIComponent(path.slice("/api/gg/admin/reports/".length, -5)), 64);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const clickId = clean(body.clickId, 64).toLowerCase();
      const reason = clean(body.reason, 500);
      if (!reportId || !/^[a-f0-9]{32}$/.test(clickId) || !reason)
        return json({ ok: false, error: "Report, click ID and a reason are required." }, 400);
      const [report, click] = await Promise.all([
        db.prepare("SELECT report_id FROM gg_reports WHERE report_id=? LIMIT 1").bind(reportId).first<{report_id:string}>(),
        db.prepare("SELECT click_id,creator_id FROM gg_clicks WHERE click_id=? AND is_share_seed=0 LIMIT 1").bind(clickId).first<{click_id:string;creator_id:string}>(),
      ]);
      if (!report || !click) return json({ ok: false, error: "Report or click was not found." }, 404);
      const actionId = crypto.randomUUID();
      try {
        await db.batch([
          db.prepare("UPDATE gg_reports SET click_id=?,creator_id=? WHERE report_id=?").bind(clickId, click.creator_id, reportId),
          db.prepare("INSERT OR IGNORE INTO gg_report_candidates(candidate_id,report_id,click_id,score,reasons_json,linked_at) VALUES (?,?,?,0,?,CURRENT_TIMESTAMP)")
            .bind(crypto.randomUUID(), reportId, clickId, JSON.stringify(["manual admin link"])),
          db.prepare("INSERT INTO gg_admin_actions(action_id,click_id,creator_id,action,reason,note,admin_id,report_id) VALUES (?,?,?,'link_report',?,?,?,?)")
            .bind(actionId, clickId, click.creator_id, reason, reportId, adminSession.session?.sessionId || "admin", reportId),
        ]);
      } catch {
        return json({ ok: false, error: "Report could not be linked. No success was recorded." }, 409);
      }
      return json({ ok: true, reportId, clickId });
    }

    if (path.startsWith("/api/gg/admin/reprocess/") && request.method === "POST") {
      const adminSession = verifyAdminSession(request);
      if (!adminSession.valid) return json({ ok: false, error: "Admin access is required." }, 401);
      const requestId = clean(decodeURIComponent(path.slice("/api/gg/admin/reprocess/".length)), 80);
      if (!requestId) return json({ ok: false, error: "A callback request ID is required." }, 400);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const reason = clean(body.reason, 500);
      const profit = parseGoldenGooseUsdProfit(String(body.profit ?? ""));
      const event = clean(body.event, 24).toLowerCase() || "redeem";
      if (!reason) return json({ ok: false, error: "A reason is required to reprocess a callback." }, 400);
      if (profit === null || Math.round(profit * 100) <= 0 || !["redeem", "rebill"].includes(event))
        return json({ ok: false, error: "Reprocessing requires positive USD profit and a redeem or rebill event." }, 400);
      const inbox = await db.prepare("SELECT request_id,click_id,partner_event_id,raw_fields_json,normalized_fields_json,processing_status FROM gg_postback_inbox WHERE request_id=? LIMIT 1")
        .bind(requestId).first<Record<string, unknown>>();
      if (!inbox || !inbox.click_id) return json({ ok: false, error: "Stored callback or matched click not found." }, 404);
      if (inbox.processing_status !== "needs_review") return json({ ok: false, error: "Only stored callbacks awaiting review can be reprocessed." }, 409);
      const click = await db.prepare("SELECT click_id,creator_id,status,payout_minor,currency FROM gg_clicks WHERE click_id=? LIMIT 1")
        .bind(String(inbox.click_id)).first<Record<string, unknown>>();
      if (!click) return json({ ok: false, error: "Matched click not found." }, 404);
      const profitMinor = Math.round(profit * 100);
      const eventKey = "gg:reprocess:" + requestId;
      let normalized: Record<string, unknown> = {};
      try { normalized = JSON.parse(String(inbox.normalized_fields_json || "{}")); } catch { /* optional diagnostic JSON */ }
      const actionId = "reprocess:" + requestId;
      try {
        await db.batch([
          db.prepare("UPDATE gg_clicks SET status='converted',review_flag=NULL,converted_at=COALESCE(converted_at,CURRENT_TIMESTAMP),payout_minor=COALESCE(payout_minor,0)+?,currency='USD' WHERE click_id=? AND NOT EXISTS (SELECT 1 FROM gg_earning_events WHERE event_key=?)")
            .bind(profitMinor, String(inbox.click_id), eventKey),
          db.prepare("INSERT OR IGNORE INTO gg_earning_events(event_key,click_id,creator_id,payout_minor,commission_minor,source) VALUES (?,?,?,?,?,'manual')")
            .bind(eventKey, String(inbox.click_id), String(click.creator_id || ""), profitMinor, Math.round(profitMinor * 0.25)),
          db.prepare("INSERT OR IGNORE INTO gg_admin_actions(action_id,click_id,creator_id,action,amount_minor,reason,note,admin_id) VALUES (?,?,?,'reprocess',?,?,?,?)")
            .bind(actionId, String(inbox.click_id), String(click.creator_id || ""), Math.round(profitMinor * 0.25), reason, requestId, adminSession.session?.sessionId || "admin"),
          db.prepare("UPDATE gg_postback_inbox SET event_type=?,diagnostic_code='reprocessed',diagnostic_message=?,processing_status='converted',normalized_fields_json=? WHERE request_id=?")
            .bind(event, "Stored callback manually reprocessed by an administrator.", JSON.stringify({ ...normalized, event, profitUsd: profit, payoutMinor: profitMinor, creatorCommissionMinor: Math.round(profitMinor * 0.25), source: "manual" }), requestId),
        ]);
      } catch {
        return json({ ok: false, error: "Reprocessing failed. The stored callback receipt remains available for review." }, 409);
      }
      return json({ ok: true, requestId, clickId: String(inbox.click_id), profitMinor, event, idempotent: true });
    }

    if (path.startsWith("/api/gg/admin/earnings/") && request.method === "POST") {
      const adminSession = verifyAdminSession(request);
      if (!adminSession.valid)
        return json({ ok: false, error: "Admin access is required." }, 401);
      const clickId = clean(decodeURIComponent(path.slice("/api/gg/admin/earnings/".length)), 64).toLowerCase();
      if (!/^[a-f0-9]{32}$/.test(clickId))
        return json({ ok: false, error: "A valid click ID is required." }, 400);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const action = clean(body.action, 24);
      const reason = clean(body.reason, 500);
      const note = clean(body.note, 2000);
      const click = await db.prepare("SELECT click_id,creator_id,status,payout_minor,currency,released_minor,hold_flag,forfeited_at,review_flag FROM gg_clicks WHERE click_id=? LIMIT 1")
        .bind(clickId).first<Record<string, unknown>>();
      if (!click) return json({ ok: false, error: "Click not found." }, 404);
      const total = click.status === "converted" && click.currency === "USD"
        ? Math.max(0, Math.round(Number(click.payout_minor || 0) * 0.25)) : 0;
      const released = Math.max(0, Number(click.released_minor || 0));
      const remaining = Math.max(0, total - released);
      let update: D1Statement | null = null;
      let amount = 0;
      let manualProfitMinor = 0;
      if (action === "release") {
        amount = body.amountMinor == null ? remaining : Math.floor(Number(body.amountMinor));
        if (click.status !== "converted" || click.forfeited_at || click.hold_flag === 1 || click.review_flag || amount <= 0 || amount > remaining)
          return json({ ok: false, error: "This amount is not eligible for release." }, 409);
        update = db.prepare("UPDATE gg_clicks SET released_minor=COALESCE(released_minor,0)+? WHERE click_id=? AND status='converted' AND hold_flag=0 AND forfeited_at IS NULL AND COALESCE(review_flag,'')='' AND COALESCE(released_minor,0)+? <= ROUND(COALESCE(payout_minor,0)*0.25)")
          .bind(amount, clickId, amount);
      } else if (action === "hold" || action === "unhold") {
        if (!reason) return json({ ok: false, error: "A reason is required." }, 400);
        update = action === "hold"
          ? db.prepare("UPDATE gg_clicks SET hold_flag=1,hold_reason=? WHERE click_id=? AND status='converted' AND forfeited_at IS NULL").bind(reason, clickId)
          : db.prepare("UPDATE gg_clicks SET hold_flag=0,hold_reason=NULL WHERE click_id=? AND hold_flag=1").bind(clickId);
      } else if (action === "credit") {
        manualProfitMinor = Math.floor(Number(body.profitMinor ?? body.amountMinor));
        if (!reason) return json({ ok: false, error: "A reason is required for manual credit." }, 400);
        if (!Number.isFinite(manualProfitMinor) || manualProfitMinor <= 0 || click.status === "converted")
          return json({ ok: false, error: "Manual credit requires a positive USD profit and a click without an existing sale." }, 409);
        const commission = Math.round(manualProfitMinor * 0.25);
        const releaseNow = body.releaseNow === true;
        update = db.prepare("UPDATE gg_clicks SET status='converted',converted_at=CURRENT_TIMESTAMP,payout_minor=?,currency='USD',source='manual',released_minor=CASE WHEN ?=1 THEN ? ELSE COALESCE(released_minor,0) END WHERE click_id=? AND status<>'converted'")
          .bind(manualProfitMinor, releaseNow ? 1 : 0, commission, clickId);
        amount = commission;
      } else if (action === "forfeit") {
        if (!reason) return json({ ok: false, error: "A reason is required." }, 400);
        amount = remaining;
        if (amount <= 0 || click.status !== "converted" || click.forfeited_at)
          return json({ ok: false, error: "There is no unreleased eligible amount to forfeit." }, 409);
        update = db.prepare("UPDATE gg_clicks SET forfeited_at=CURRENT_TIMESTAMP,forfeit_reason=? WHERE click_id=? AND COALESCE(released_minor,0)=? AND forfeited_at IS NULL").bind(reason, clickId, released);
      } else if (action === "reverse") {
        if (!reason) return json({ ok: false, error: "A reason is required." }, 400);
        amount = Math.floor(Number(body.amountMinor));
        if (amount <= 0 || amount > released) return json({ ok: false, error: "Reverse amount must be within the released balance." }, 400);
        update = db.prepare("UPDATE gg_clicks SET released_minor=COALESCE(released_minor,0)-? WHERE click_id=? AND COALESCE(released_minor,0)>=?").bind(amount, clickId, amount);
      } else if (action === "note") {
        if (!note) return json({ ok: false, error: "A note is required." }, 400);
      } else {
        return json({ ok: false, error: "Unsupported earnings action." }, 400);
      }
      const actionId = crypto.randomUUID();
      const statements: D1Statement[] = [];
      if (update) statements.push(update);
      if (action === "credit") {
        const manualEventId = crypto.randomUUID();
        const releaseNow = body.releaseNow === true;
        statements.push(db.prepare("INSERT OR IGNORE INTO gg_earning_events(event_key,click_id,creator_id,payout_minor,commission_minor,released_minor,source,released_at) SELECT ?,?,?,?,?,?,?,CASE WHEN ?=1 THEN CURRENT_TIMESTAMP ELSE NULL END WHERE changes()>0")
          .bind(manualEventId, clickId, String(click.creator_id || ""), manualProfitMinor, amount, releaseNow ? amount : 0, "manual", releaseNow ? 1 : 0));
      }
      statements.push(db.prepare("INSERT INTO gg_admin_actions(action_id,click_id,creator_id,action,amount_minor,reason,note,admin_id) SELECT ?,?,?,?,?,?,?,? WHERE ?='note' OR changes()>0")
        .bind(actionId, clickId, String(click.creator_id || ""), action, amount || null, reason || null, note || null, adminSession.session?.sessionId || "admin", action));
      try {
        await db.batch(statements);
      } catch {
        return json({ ok: false, error: "The action could not be saved. No success was recorded." }, 409);
      }
      return json({ ok: true, action, clickId, amountMinor: amount });
    }

    if (path === "/api/gg/admin/offers" && request.method === "GET") {
      if (!verifyAdminSession(request).valid)
        return json({ ok: false, error: "Admin access is required." }, 401);
      const rows = await db
        .prepare(
          "SELECT offer_key, title, campaign_code, is_active, deleted_at, created_at, updated_at FROM gg_offers WHERE offer_key <> 'golden-goose-test-offer' ORDER BY created_at DESC",
        )
        .all<{
          offer_key: string;
          title: string;
          campaign_code: string;
          is_active: number;
          deleted_at: string | null;
          created_at: string;
          updated_at: string;
        }>();
      return json({
        ok: true,
        offers: rows.results.map((row) => ({
          offerKey: row.offer_key,
          title: row.title,
          campaignCode: row.campaign_code,
          active: row.is_active === 1 && !row.deleted_at,
          deletedAt: row.deleted_at,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        })),
      });
    }

    if (path === "/api/gg/admin/offers" && request.method === "POST") {
      if (!verifyAdminSession(request).valid)
        return json({ ok: false, error: "Admin access is required." }, 401);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const offerKey = clean(body.offerKey, 80).toLowerCase();
      const title = clean(body.title, 120);
      const campaignCode = clean(body.campaignCode, 64);
      if (
        offerKey === "golden-goose-test-offer" ||
        !/^[a-z0-9][a-z0-9-]{2,79}$/.test(offerKey) ||
        !title ||
        !/^[a-f0-9]{8,64}$/i.test(campaignCode)
      ) {
        return json(
          { ok: false, error: "Provide a valid offer key, title and Golden Goose campaign code." },
          400,
        );
      }
      const destination = new URL(
        `https://${goldenGooseHost(campaignCode)}/cl/${campaignCode}?force_https=1`,
      );
      const isActive = body.active === true;
      await db
        .prepare(
          `INSERT INTO gg_offers (offer_key, title, campaign_code, destination_url, is_active)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(offer_key) DO UPDATE SET
        title=excluded.title, campaign_code=excluded.campaign_code,
        destination_url=excluded.destination_url, is_active=excluded.is_active,
        deleted_at=NULL, updated_at=CURRENT_TIMESTAMP`,
        )
        .bind(offerKey, title, campaignCode, destination.toString(), isActive ? 1 : 0)
        .run();
      return json({ ok: true, offer: { offerKey, title, campaignCode, active: isActive } });
    }

    if (path.startsWith("/api/gg/admin/offers/") && request.method === "DELETE") {
      if (!verifyAdminSession(request).valid)
        return json({ ok: false, error: "Admin access is required." }, 401);
      const offerKey = clean(decodeURIComponent(path.slice("/api/gg/admin/offers/".length)), 80);
      if (!offerKey) return json({ ok: false, error: "Offer key is required." }, 400);
      const offer = await db
        .prepare("SELECT title, deleted_at FROM gg_offers WHERE offer_key = ? LIMIT 1")
        .bind(offerKey)
        .first<{ title: string; deleted_at: string | null }>();
      if (!offer) return json({ ok: false, error: "Offer not found." }, 404);

      // Retire the offer in D1. This endpoint deliberately does not call the legacy RTDB.
      if (!offer.deleted_at) {
        await db
          .prepare(
            "UPDATE gg_offers SET is_active = 0, deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE offer_key = ? AND deleted_at IS NULL",
          )
          .bind(offerKey)
          .run();
      }
      return json({
        ok: true,
        offerKey,
        deleted: true,
        creatorLinksPreserved: true,
        notificationsSent: 0,
      });
    }

    if (path.startsWith("/api/gg/admin/offers/") && request.method === "PATCH") {
      if (!verifyAdminSession(request).valid)
        return json({ ok: false, error: "Admin access is required." }, 401);
      const offerKey = clean(decodeURIComponent(path.slice("/api/gg/admin/offers/".length)), 80);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      if (!offerKey || (typeof body.active !== "boolean" && body.restore !== true))
        return json({ ok: false, error: "Offer key and active status are required." }, 400);
      const active = body.restore === true ? body.active !== false : body.active === true;
      const result = (await db
        .prepare(
          "UPDATE gg_offers SET is_active = ?, deleted_at = CASE WHEN ? = 1 THEN NULL ELSE deleted_at END, updated_at = CURRENT_TIMESTAMP WHERE offer_key = ?",
        )
        .bind(active ? 1 : 0, body.restore === true ? 1 : 0, offerKey)
        .run()) as { meta?: { changes?: number } };
      if (!result.meta?.changes) return json({ ok: false, error: "Offer not found." }, 404);
      return json({ ok: true, offerKey, active, restored: body.restore === true });
    }

    if (
      (path.startsWith("/gg/direct/") || path.startsWith("/gg/share-page/")) &&
      request.method === "GET"
    ) {
      const direct = path.startsWith("/gg/direct/");
      const prefix = direct ? "/gg/direct/" : "/gg/share-page/";
      const shareId = clean(path.slice(prefix.length), 64).toLowerCase();
      if (!/^[a-f0-9]{32}$/.test(shareId))
        return new Response("Promotion link not found.", {
          status: 404,
          headers: { "Cache-Control": "no-store" },
        });
      const share = await db
        .prepare(
          "SELECT click_id, creator_id, offer_key, prize_id, campaign_id, link_revoked_at FROM gg_clicks WHERE click_id = ? AND is_share_seed = 1 LIMIT 1",
        )
        .bind(shareId)
        .first<{
          click_id: string;
          creator_id: string;
          offer_key: string;
          prize_id: string | null;
          campaign_id: string | null;
          link_revoked_at: string | null;
        }>();
      if (!share)
        return new Response("Promotion link not found.", {
          status: 404,
          headers: { "Cache-Control": "no-store" },
        });
      if (share.link_revoked_at || !share.prize_id || !share.campaign_id) {
        return new Response("This creator promotion link is no longer available.", {
          status: 410,
          headers: { "Cache-Control": "no-store" },
        });
      }
      const activeOffer = await db
        .prepare(
          "SELECT offer_key FROM gg_offers WHERE offer_key = ? AND is_active = 1 AND deleted_at IS NULL LIMIT 1",
        )
        .bind(share.offer_key)
        .first<{ offer_key: string }>();
      if (!activeOffer)
        return new Response("This creator promotion is no longer active.", {
          status: 410,
          headers: { "Cache-Control": "no-store" },
        });

      // A shared URL is a reusable entry point, not a click ID. Mint and persist
      // a fresh click ID on every visit so each visitor receives independent p1.
      const clickId = newClickId();
      const entry = clickEntryMetadata(request, direct ? "direct" : "share_page");
      const recovery = await clickRecoveryMetadata(request, env);
      try {
        await db.prepare(
          "INSERT INTO gg_clicks (click_id,creator_id,offer_key,status,mode,prize_id,campaign_id,is_share_seed,currency,entry_type,user_agent,referrer,country,share_seed_id,ip_hash,ip_prefix_hash,ua_hash,asn,city,region,accept_language,visitor_user_id,recovery_code) VALUES (?,?,?, 'clicked','live',?,?,0,'USD',?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        ).bind(
          clickId, share.creator_id, share.offer_key, share.prize_id, share.campaign_id,
          entry.entryType, entry.userAgent, entry.referrer, entry.country, shareId,
          recovery.ipHash, recovery.prefixHash, recovery.uaHash, recovery.asn,
          recovery.city, recovery.region, recovery.acceptLanguage, recovery.visitorUserId,
          recovery.recoveryCode,
        ).run();
      } catch (captureError) {
        console.warn("[GoldenGoose] recovery capture insert fell back to the legacy click statement", String(captureError));
        // Keep link minting and redirect behaviour compatible before migration 0004.
        await db.prepare(
          "INSERT INTO gg_clicks (click_id, creator_id, offer_key, status, mode, prize_id, campaign_id, is_share_seed, currency, entry_type, user_agent, referrer, country, share_seed_id) VALUES (?, ?, ?, 'clicked', 'live', ?, ?, 0, 'USD', ?, ?, ?, ?, ?)",
        ).bind(
          clickId, share.creator_id, share.offer_key, share.prize_id, share.campaign_id,
          entry.entryType, entry.userAgent, entry.referrer, entry.country, shareId,
        ).run();
      }
      const offerUrl = buildGoldenGooseDestination(share.campaign_id, clickId, share.prize_id);
      if (direct) {
        const visitorCookie = clean(env.GG_CONTEXT_SECRET, 512) ? await visitorCookieHeader(request, clean(env.GG_CONTEXT_SECRET, 512), clickId) : "";
        return new Response(null, {
          status: 302,
          headers: {
            Location: offerUrl.toString(),
            ...(visitorCookie ? { "Set-Cookie": visitorCookie } : {}),
            "Cache-Control": "no-store, no-cache, must-revalidate",
            "Referrer-Policy": "strict-origin-when-cross-origin",
          },
        });
      }
      const handoffUrl = new URL("/gg/go/" + clickId, url.origin);
      handoffUrl.searchParams.set("p1", clickId);
      handoffUrl.searchParams.set("p2", share.prize_id);
      const visitorCookie = await visitorCookieHeader(request, clean(env.GG_CONTEXT_SECRET, 512), clickId);
      return new Response(null, {
        status: 302,
        headers: {
          Location: handoffUrl.toString(),
          "Set-Cookie": visitorCookie,
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "Referrer-Policy": "strict-origin-when-cross-origin",
        },
      });
    }

    if (path.startsWith("/gg/go/") && request.method === "GET") {
      const clickId = clean(path.slice("/gg/go/".length), 64).toLowerCase();
      if (!/^[a-f0-9]{32}$/.test(clickId))
        return new Response("Promotion link not found.", { status: 404 });
      const click = await db
        .prepare(
          "SELECT click_id, offer_key, prize_id, campaign_id, link_revoked_at FROM gg_clicks WHERE click_id = ? LIMIT 1",
        )
        .bind(clickId)
        .first<{
          click_id: string;
          offer_key: string;
          prize_id: string | null;
          campaign_id: string | null;
          link_revoked_at: string | null;
        }>();
      if (!click) {
        return new Response("Promotion link not found.", {
          status: 404,
          headers: { "Cache-Control": "no-store" },
        });
      }
      if (click.link_revoked_at || !click.prize_id || !click.campaign_id) {
        return new Response("This creator promotion link is no longer available.", {
          status: 410,
          headers: { "Cache-Control": "no-store" },
        });
      }
      const suppliedP1 = url.searchParams.get("p1");
      const suppliedP2 = url.searchParams.get("p2");
      if (
        (suppliedP1 && suppliedP1 !== click.click_id) ||
        (suppliedP2 && suppliedP2 !== click.prize_id)
      ) {
        return new Response("Promotion attribution does not match this link.", {
          status: 400,
          headers: { "Cache-Control": "no-store" },
        });
      }
      const recoveryRow = await db.prepare("SELECT recovery_code FROM gg_clicks WHERE click_id=? LIMIT 1")
        .bind(clickId).first<{ recovery_code: string | null }>().catch(() => null);
      const rawRecovery = String(recoveryRow?.recovery_code || "");
      const recoveryDisplay = rawRecovery.length === 8
        ? rawRecovery.slice(0,4) + "-" + rawRecovery.slice(4)
        : "";
      // Build the tracked partner destination server-side. URLSearchParams encodes
      // attribution values, and the JSON string is escaped before entering inline JS.
      const offerUrl = buildGoldenGooseDestination(
        click.campaign_id,
        click.click_id,
        click.prize_id,
      );
      const finalUrl = offerUrl.toString();
      const escapeHtmlAttribute = (value: string) =>
        value
          .replace(/&/g, "&amp;")
          .replace(/"/g, "&quot;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");
      const inlineUrl = JSON.stringify(finalUrl)
        .replace(/</g, "\\u003c")
        .replace(/>/g, "\\u003e")
        .replace(/&/g, "\\u0026")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029");
      const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="strict-origin-when-cross-origin"><title>Continue to Golden Goose offer</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fbf7ef;color:#35251e;font:15px system-ui,sans-serif}.card{max-width:360px;margin:24px;padding:28px;border:1px solid #eadfd2;border-radius:22px;background:#fffdf9;text-align:center;box-shadow:0 12px 36px #35251e12}p{color:#78675d;line-height:1.6}a{display:inline-block;margin-top:12px;padding:12px 20px;border-radius:999px;background:#a94f35;color:#fff;text-decoration:none;font-weight:600}.reference{font-weight:700;letter-spacing:.12em;color:#35251e}</style></head><body><main class="card"><strong>Tap anywhere to continue to your offer</strong><p id="status">Tap once to open Golden Goose. If automatic navigation is blocked, use the button below.</p>${recoveryDisplay ? `<p>Your support reference<br><span class="reference">${recoveryDisplay}</span></p>` : ""}<a id="manual-offer" href="${escapeHtmlAttribute(finalUrl)}">Open offer</a><p><a href="/subscription-help" style="background:transparent;color:#a94f35;padding:6px 0">Already subscribed? Check your status</a></p></main><script>(function(){var offerUrl=${inlineUrl};var status=document.getElementById('status');var opened=false;function showError(){status.textContent='The offer could not be loaded. Please try again later.';}function continueToOffer(event){if(opened)return;opened=true;event.preventDefault();event.stopPropagation();try{window.top.location.href=offerUrl;}catch(error){try{window.location.href=offerUrl;}catch(fallbackError){showError();}}}window.addEventListener('error',showError);if(!/YaBrowser/i.test(navigator.userAgent||'')){window.addEventListener('click',continueToOffer);window.addEventListener('touchstart',continueToOffer,{passive:false});}})();</script></body></html>`;
      return new Response(html, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "Referrer-Policy": "strict-origin-when-cross-origin",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    if (path === "/api/gg/click" && request.method === "POST") {
      const creatorId = await getAuthenticatedUserId(request);
      if (!creatorId)
        return json({ ok: false, error: "Sign in before starting a promotion." }, 401);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const offerKey = clean(body.offerKey, 80);
      const offer = await db
        .prepare(
          "SELECT offer_key, campaign_code FROM gg_offers WHERE offer_key = ? AND is_active = 1 AND deleted_at IS NULL",
        )
        .bind(offerKey)
        .first<{ offer_key: string; campaign_code: string }>();
      if (!offer) return json({ ok: false, error: "This Golden Goose offer is not active." }, 404);
      const campaignId = clean(offer.campaign_code, 100);
      if (!/^[A-Za-z0-9_-]{4,100}$/.test(campaignId)) {
        return json(
          { ok: false, error: "This offer has an invalid Golden Goose campaign ID." },
          409,
        );
      }
      // Store a reusable share token. Each visit to either share URL mints its
      // own click row and partner p1; the token itself is never sent as p1.
      const shareId = newClickId();
      await db
        .prepare(
          "INSERT INTO gg_clicks (click_id, creator_id, offer_key, status, mode, prize_id, campaign_id, is_share_seed, currency) VALUES (?, ?, ?, 'share_link', 'live', ?, ?, 1, 'USD')",
        )
        .bind(shareId, creatorId, offer.offer_key, offer.offer_key, campaignId)
        .run();
      const redirectUrl = new URL("/gg/share-page/" + shareId, url.origin);
      const directOfferUrl = new URL("/gg/direct/" + shareId, url.origin);
      // Keep the literal Golden Goose P1 macro visible in the physical share
      // links. The share endpoint treats this placeholder as metadata only;
      // each visitor still receives a newly generated Xora click ID, which is
      // sent as the actual p1 on the final Golden Goose offer URL.
      const p1Macro = "p1={p1}";
      return json({
        ok: true,
        shareId,
        redirectUrl: redirectUrl.toString() + "?" + p1Macro,
        directOfferUrl: directOfferUrl.toString() + "?" + p1Macro,
        tracking: "literal_p1_macro_on_share_link_unique_click_id_on_partner_offer",
      });
    }

    if (path.startsWith("/api/gg/creator-clicks/") && request.method === "DELETE") {
      const creatorId = await getAuthenticatedUserId(request);
      if (!creatorId)
        return json({ ok: false, error: "Sign in to manage your promotion links." }, 401);
      const clickId = clean(
        decodeURIComponent(path.slice("/api/gg/creator-clicks/".length)),
        64,
      ).toLowerCase();
      if (!/^[a-f0-9]{32}$/.test(clickId))
        return json({ ok: false, error: "A valid click ID is required." }, 400);
      const result = (await db
        .prepare(
          "UPDATE gg_clicks SET link_revoked_at = COALESCE(link_revoked_at, CURRENT_TIMESTAMP), creator_hidden_at = COALESCE(creator_hidden_at, CURRENT_TIMESTAMP) WHERE click_id = ? AND creator_id = ? AND creator_hidden_at IS NULL",
        )
        .bind(clickId, creatorId)
        .run()) as { meta?: { changes?: number } };
      if (!result.meta?.changes)
        return json(
          { ok: false, error: "Link not found or already removed from your activity." },
          404,
        );
      return json({
        ok: true,
        clickId,
        deleted: true,
        note: "The XoraTV short link is revoked. Historical click and postback records are retained.",
      });
    }

    if (path === "/api/gg/creator-stats" && request.method === "GET") {
      const creatorId = await getAuthenticatedUserId(request);
      if (!creatorId) return json({ ok: false, error: "Sign in to view promotion activity." }, 401);
      const earningsBalance = await getCreatorGoldenGooseBalance(db, creatorId);
      const summary = await db
        .prepare(
          `SELECT
        COUNT(*) AS clicks,
        SUM(CASE WHEN status = 'converted' THEN 1 ELSE 0 END) AS conversions,
        SUM(CASE WHEN status = 'converted' AND currency = 'USD' THEN COALESCE(payout_minor, 0) ELSE 0 END) AS verified_payout_minor,
        SUM(CASE WHEN status = 'converted' AND currency = 'USD' THEN ROUND(COALESCE(payout_minor, 0) * 0.25) ELSE 0 END) AS creator_commission_minor
        FROM gg_clicks WHERE creator_id = ? AND is_share_seed = 0`,
        )
        .bind(creatorId)
        .first<{
          clicks: number;
          conversions: number | null;
          verified_payout_minor: number | null;
          creator_commission_minor: number | null;
        }>();
      const clicks = await db
        .prepare(
          "SELECT c.click_id,c.offer_key,c.status,c.mode,c.created_at,c.converted_at,c.link_revoked_at,c.campaign_id,c.payout_minor,c.currency,c.entry_type,o.title AS offer_title FROM gg_clicks c LEFT JOIN gg_offers o ON o.offer_key=c.offer_key WHERE c.creator_id=? AND c.is_share_seed=0 AND c.creator_hidden_at IS NULL ORDER BY c.created_at DESC,c.rowid DESC LIMIT 30",
        )
        .bind(creatorId)
        .all<Record<string, unknown>>();
      const links = await db
        .prepare(
          "SELECT s.click_id AS token,s.offer_key,s.created_at,s.link_revoked_at,o.title AS offer_title,(SELECT COUNT(*) FROM gg_clicks c WHERE c.is_share_seed=0 AND c.share_seed_id=s.click_id) AS click_count,(SELECT COUNT(*) FROM gg_clicks c WHERE c.is_share_seed=0 AND c.share_seed_id=s.click_id AND c.status='converted') AS conversion_count FROM gg_clicks s LEFT JOIN gg_offers o ON o.offer_key=s.offer_key WHERE s.creator_id=? AND s.is_share_seed=1 AND s.creator_hidden_at IS NULL ORDER BY s.created_at DESC,s.rowid DESC LIMIT 30",
        )
        .bind(creatorId)
        .all<Record<string, unknown>>();
      const postbackDiagnostics = await db
        .prepare(
          "SELECT i.request_id, i.received_at, i.diagnostic_code, i.diagnostic_message, i.processing_status, i.click_id, i.event_type, i.prize_id, i.partner_event_id, i.unknown_fields_json, i.raw_fields_json, i.normalized_fields_json, i.raw_body_truncated FROM gg_postback_inbox i INNER JOIN gg_clicks c ON c.click_id = i.click_id WHERE c.creator_id = ? ORDER BY i.received_at DESC LIMIT 50",
        )
        .bind(creatorId)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- D1 row shape is supplied by the SQL query.
        .all<any>();
      const callbackInboxSummary = await db
        .prepare(
          "SELECT COUNT(*) AS received, SUM(CASE WHEN i.processing_status IN ('unmatched','needs_review') THEN 1 ELSE 0 END) AS needs_review FROM gg_postback_inbox i INNER JOIN gg_clicks c ON c.click_id=i.click_id WHERE c.creator_id=?",
        )
        .bind(creatorId)
        .first<{ received: number; needs_review: number | null }>();
      const postbackHistory = postbackDiagnostics.results.map((row) => {
        let unknownParameters: string[] = [];
        let rawFields: Record<string, string> = {};
        let normalizedFields: Record<string, unknown> = {};
        try {
          unknownParameters = JSON.parse(row.unknown_fields_json || "[]");
        } catch {
          /* keep empty diagnostic list */
        }
        try {
          rawFields = JSON.parse(row.raw_fields_json || "{}");
        } catch {
          /* keep empty safe field list */
        }
        try {
          normalizedFields = JSON.parse(row.normalized_fields_json || "{}");
        } catch {
          /* keep empty normalized field list */
        }
        return {
          requestId: row.request_id,
          receivedAt: row.received_at,
          diagnosticCode: row.diagnostic_code,
          diagnosticMessage: row.diagnostic_message,
          processingStatus: row.processing_status,
          clickId: row.click_id,
          eventType: row.event_type,
          offerId: row.prize_id,
          partnerEventId: row.partner_event_id,
          unknownParameters,
          rawFields,
          normalizedFields,
          rawBodyTruncated: row.raw_body_truncated === 1,
        };
      });
      return json({
        ok: true,
        stats: {
          clicks: summary?.clicks || 0,
          verifiedConversions: summary?.conversions || 0,
          verifiedPayoutMinor: summary?.verified_payout_minor || 0,
          creatorCommissionPercent: 25,
          payableCommissionMinor: earningsBalance.availableMinor,
          creatorCommissionMinor: earningsBalance.commissionTotalMinor,
          pendingCommissionMinor: earningsBalance.pendingMinor,
          onHoldCommissionMinor: earningsBalance.onHoldMinor,
        },
        recent: clicks.results,
        clicks: clicks.results,
        links: links.results.map((link) => ({ ...link, click_count: Number(link.click_count || 0), conversion_count: Number(link.conversion_count || 0) })),
        postbackDiagnostics: postbackHistory,
        callbackInboxSummary: {
          received: callbackInboxSummary?.received || 0,
          needsReview: callbackInboxSummary?.needs_review || 0,
        },
      });
    }

    return null;
  } catch (error) {
    return json(
      { ok: false, error: error instanceof Error ? error.message : "Golden Goose request failed." },
      500,
    );
  }
}
