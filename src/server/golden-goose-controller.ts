import { getAuthenticatedUserId } from "./session-auth";
import { verifyAdminSession } from "./admin-auth";

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<unknown>;
}
interface D1Database { prepare(sql: string): D1Statement; }
interface GoldenGooseEnv {
  XORATV_XSERIES_DB?: D1Database;
}

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
const clean = (value: unknown, max = 120) => typeof value === "string" ? value.trim().slice(0, max) : "";

const GOLDEN_GOOSE_AWOOF_CAMPAIGN_ID = "9c90282d8eeea3f1";
const GOLDEN_GOOSE_AWOOF_HOST = "frwoezq.bid";
const GOLDEN_GOOSE_GLO_HOST = "lzygaeg.pro";
function goldenGooseHost(campaignCode: string): string {
  return campaignCode.toLowerCase() === GOLDEN_GOOSE_AWOOF_CAMPAIGN_ID
    ? GOLDEN_GOOSE_AWOOF_HOST
    : GOLDEN_GOOSE_GLO_HOST;
}

async function ensureTables(db: D1Database) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS gg_offers (
    offer_key TEXT PRIMARY KEY, title TEXT NOT NULL, campaign_code TEXT NOT NULL,
    destination_url TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 0, deleted_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await db.prepare("ALTER TABLE gg_offers ADD COLUMN deleted_at TEXT").run().catch(() => undefined);
  await db.prepare(`CREATE TABLE IF NOT EXISTS gg_clicks (
    click_id TEXT PRIMARY KEY, creator_id TEXT NOT NULL, offer_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'clicked', mode TEXT NOT NULL DEFAULT 'live',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, converted_at TEXT,
    payout_minor INTEGER, currency TEXT NOT NULL DEFAULT 'NGN', prize_id TEXT, campaign_id TEXT,
    link_revoked_at TEXT, creator_hidden_at TEXT
  )`).run();
  // Additive migrations keep previously recorded creator clicks and links intact.
  await db.prepare("ALTER TABLE gg_clicks ADD COLUMN prize_id TEXT").run().catch(() => undefined);
  await db.prepare("ALTER TABLE gg_clicks ADD COLUMN campaign_id TEXT").run().catch(() => undefined);
  await db.prepare("ALTER TABLE gg_clicks ADD COLUMN link_revoked_at TEXT").run().catch(() => undefined);
  await db.prepare("ALTER TABLE gg_clicks ADD COLUMN creator_hidden_at TEXT").run().catch(() => undefined);
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_gg_clicks_creator_created ON gg_clicks(creator_id, created_at)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_gg_clicks_offer ON gg_clicks(offer_key)").run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS gg_prizes (
    prize_id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    campaign_id TEXT NOT NULL, script_snippet TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'NGN',
    status TEXT NOT NULL DEFAULT 'active', clicks INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS gg_postback_events (
    event_key TEXT PRIMARY KEY, click_id TEXT NOT NULL, transaction_id TEXT,
    partner_status TEXT NOT NULL, reported_payout_minor INTEGER,
    currency TEXT NOT NULL DEFAULT 'NGN', processing_status TEXT NOT NULL,
    received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_gg_postback_click ON gg_postback_events(click_id, received_at)").run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS gg_partner_postbacks (
    event_key TEXT PRIMARY KEY, partner_event_id TEXT, click_id TEXT NOT NULL,
    secondary_click_id TEXT, event_type TEXT NOT NULL, profit_text TEXT, eup_text TEXT,
    campaign_id TEXT, landing_id TEXT, operator TEXT, source TEXT, site TEXT,
    prelanding_id TEXT,
    processing_status TEXT NOT NULL DEFAULT 'received',
    received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await db.prepare("ALTER TABLE gg_partner_postbacks ADD COLUMN eup_text TEXT").run().catch(() => undefined);
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_gg_partner_postbacks_click ON gg_partner_postbacks(click_id, received_at)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS gg_postback_inbox (request_id TEXT PRIMARY KEY, method TEXT NOT NULL, content_type TEXT, received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, raw_fields_json TEXT NOT NULL, normalized_fields_json TEXT NOT NULL, unknown_fields_json TEXT NOT NULL, diagnostic_code TEXT NOT NULL, diagnostic_message TEXT NOT NULL, processing_status TEXT NOT NULL, click_id TEXT, creator_id TEXT, prize_id TEXT, partner_event_id TEXT, event_type TEXT, raw_request_body TEXT, raw_query_string TEXT, request_path TEXT, raw_body_truncated INTEGER NOT NULL DEFAULT 0)").run();
  // Additive raw-receipt columns preserve the exact partner payload independently
  // from parsing, click matching, event recognition, or conversion verification.
  await db.prepare("ALTER TABLE gg_postback_inbox ADD COLUMN raw_request_body TEXT").run().catch(() => undefined);
  await db.prepare("ALTER TABLE gg_postback_inbox ADD COLUMN raw_query_string TEXT").run().catch(() => undefined);
  await db.prepare("ALTER TABLE gg_postback_inbox ADD COLUMN request_path TEXT").run().catch(() => undefined);
  await db.prepare("ALTER TABLE gg_postback_inbox ADD COLUMN raw_body_truncated INTEGER NOT NULL DEFAULT 0").run().catch(() => undefined);
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_gg_postback_inbox_click ON gg_postback_inbox(click_id, received_at)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_gg_postback_inbox_status ON gg_postback_inbox(diagnostic_code, received_at)").run();
  await db.prepare(`INSERT OR IGNORE INTO gg_offers
    (offer_key, title, campaign_code, destination_url, is_active)
    VALUES ('golden-goose-main', 'Golden Goose offer', '1f93070699527f40',
    'https://lzygaeg.pro/cl/1f93070699527f40?force_https=1', 1)`).run();
  // Keep the dedicated Awoof Win test campaign available to creators and
  // repair older rows that still point at the retired test campaign.
  await db.prepare(`INSERT INTO gg_offers
    (offer_key, title, campaign_code, destination_url, is_active)
    VALUES ('golden-goose-test-offer', 'Awoof Win Test Offer', '9c90282d8eeea3f1',
    'https://frwoezq.bid/cl/9c90282d8eeea3f1?force_https=1', 1)
    ON CONFLICT(offer_key) DO UPDATE SET
      title=excluded.title,
      campaign_code=excluded.campaign_code,
      destination_url=excluded.destination_url,
      is_active=1,
      deleted_at=NULL,
      updated_at=CURRENT_TIMESTAMP`).run();
  await ensureGoldenGooseTestPrize(db);
}

async function ensureGoldenGooseTestPrize(db: D1Database) {
  await db.prepare(`INSERT INTO gg_prizes
    (prize_id, title, description, campaign_id, script_snippet, currency, status)
    VALUES (?, ?, ?, ?, ?, ?, 'active')
    ON CONFLICT(prize_id) DO UPDATE SET
      title=excluded.title, description=excluded.description,
      campaign_id=excluded.campaign_id, script_snippet=excluded.script_snippet,
      currency=excluded.currency, status='active', updated_at=CURRENT_TIMESTAMP`)
    .bind(
      "golden-goose-test-offer",
      "Golden Goose Test Offer",
      "Awoof Win campaign used for creator affiliate-link and callback testing.",
      GOLDEN_GOOSE_AWOOF_CAMPAIGN_ID,
      '<a href="https://frwoezq.bid/cl/9c90282d8eeea3f1">Awoof Win offer</a>',
      "NGN",
    ).run();
}

function newClickId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function handleGoldenGooseRoute(request: Request, url: URL, rawEnv: Record<string, unknown>): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith("/api/gg/") && path !== "/api/webhooks/goldengoose" && !path.startsWith("/gg/")) return null;
  const env = rawEnv as GoldenGooseEnv;
  const db = env.XORATV_XSERIES_DB;
  if (!db) return json({ ok: false, error: "Golden Goose tracking database is unavailable." }, 503);

  try {
    await ensureTables(db);

    if (path === "/api/gg/offers" && request.method === "GET") {
      const userId = await getAuthenticatedUserId(request);
      if (!userId) return json({ ok: false, error: "Sign in to access Creator Studio promotions." }, 401);
      const rows = await db.prepare("SELECT offer_key, title, campaign_code, is_active FROM gg_offers WHERE deleted_at IS NULL ORDER BY created_at DESC")
        .all<{ offer_key: string; title: string; campaign_code: string; is_active: number }>();
      return json({ ok: true, offers: rows.results.map((row) => ({
        offerKey: row.offer_key, title: row.title, campaignCode: row.campaign_code, active: row.is_active === 1,
      })) });
    }

    if (path === "/api/gg/admin/offers" && request.method === "GET") {
      if (!verifyAdminSession(request).valid) return json({ ok: false, error: "Admin access is required." }, 401);
      const rows = await db.prepare("SELECT offer_key, title, campaign_code, is_active, deleted_at, created_at, updated_at FROM gg_offers ORDER BY created_at DESC")
        .all<{ offer_key: string; title: string; campaign_code: string; is_active: number; deleted_at: string | null; created_at: string; updated_at: string }>();
      return json({ ok: true, offers: rows.results.map((row) => ({
        offerKey: row.offer_key, title: row.title, campaignCode: row.campaign_code,
        active: row.is_active === 1 && !row.deleted_at, deletedAt: row.deleted_at,
        createdAt: row.created_at, updatedAt: row.updated_at,
      })) });
    }


    if (path === "/api/gg/prizes" && request.method === "GET") {
      const userId = await getAuthenticatedUserId(request);
      if (!userId) return json({ ok: false, error: "Sign in to access Creator Studio promotions." }, 401);
      const prizes = await db.prepare("SELECT prize_id, title, campaign_id FROM gg_prizes WHERE status = 'active' ORDER BY created_at DESC")
        .all<{ prize_id: string; title: string; campaign_id: string }>();
      return json({ ok: true, prizes: prizes.results.map((prize) => ({
        id: prize.prize_id, title: prize.title, campaignId: prize.campaign_id,
      })) });
    }

    if (path === "/api/gg/admin/offers" && request.method === "POST") {
      if (!verifyAdminSession(request).valid) return json({ ok: false, error: "Admin access is required." }, 401);
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      const offerKey = clean(body.offerKey, 80).toLowerCase();
      const title = clean(body.title, 120);
      const campaignCode = clean(body.campaignCode, 64);
      if (!/^[a-z0-9][a-z0-9-]{2,79}$/.test(offerKey) || !title || !/^[a-f0-9]{8,64}$/i.test(campaignCode)) {
        return json({ ok: false, error: "Provide a valid offer key, title and Golden Goose campaign code." }, 400);
      }
      const destination = new URL(`https://${goldenGooseHost(campaignCode)}/cl/${campaignCode}?force_https=1`);
      const isActive = body.active === true;
      await db.prepare(`INSERT INTO gg_offers (offer_key, title, campaign_code, destination_url, is_active)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(offer_key) DO UPDATE SET
        title=excluded.title, campaign_code=excluded.campaign_code,
        destination_url=excluded.destination_url, is_active=excluded.is_active,
        deleted_at=NULL, updated_at=CURRENT_TIMESTAMP`)
        .bind(offerKey, title, campaignCode, destination.toString(), isActive ? 1 : 0).run();
      return json({ ok: true, offer: { offerKey, title, campaignCode, active: isActive } });
    }

    if (path.startsWith("/api/gg/admin/offers/") && request.method === "DELETE") {
      if (!verifyAdminSession(request).valid) return json({ ok: false, error: "Admin access is required." }, 401);
      const offerKey = clean(decodeURIComponent(path.slice("/api/gg/admin/offers/".length)), 80);
      if (!offerKey) return json({ ok: false, error: "Offer key is required." }, 400);
      const offer = await db.prepare("SELECT title, deleted_at FROM gg_offers WHERE offer_key = ? LIMIT 1")
        .bind(offerKey).first<{ title: string; deleted_at: string | null }>();
      if (!offer) return json({ ok: false, error: "Offer not found." }, 404);

      // Retire the offer in D1. This endpoint deliberately does not call the legacy RTDB.
      if (!offer.deleted_at) {
        await db.prepare("UPDATE gg_offers SET is_active = 0, deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE offer_key = ? AND deleted_at IS NULL")
          .bind(offerKey).run();
      }
      return json({ ok: true, offerKey, deleted: true, creatorLinksPreserved: true, notificationsSent: 0 });
    }

    if (path.startsWith("/api/gg/admin/offers/") && request.method === "PATCH") {
      if (!verifyAdminSession(request).valid) return json({ ok: false, error: "Admin access is required." }, 401);
      const offerKey = clean(decodeURIComponent(path.slice("/api/gg/admin/offers/".length)), 80);
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      if (!offerKey || (typeof body.active !== "boolean" && body.restore !== true)) return json({ ok: false, error: "Offer key and active status are required." }, 400);
      const active = body.restore === true ? body.active !== false : body.active === true;
      const result = await db.prepare("UPDATE gg_offers SET is_active = ?, deleted_at = CASE WHEN ? = 1 THEN NULL ELSE deleted_at END, updated_at = CURRENT_TIMESTAMP WHERE offer_key = ?")
        .bind(active ? 1 : 0, body.restore === true ? 1 : 0, offerKey).run() as { meta?: { changes?: number } };
      if (!result.meta?.changes) return json({ ok: false, error: "Offer not found." }, 404);
      return json({ ok: true, offerKey, active, restored: body.restore === true });
    }

    if (path.startsWith("/gg/go/") && request.method === "GET") {
      const clickId = clean(path.slice("/gg/go/".length), 64).toLowerCase();
      if (!/^[a-f0-9]{32}$/.test(clickId)) return new Response("Promotion link not found.", { status: 404 });
      const click = await db.prepare("SELECT click_id, offer_key, prize_id, campaign_id, link_revoked_at FROM gg_clicks WHERE click_id = ? LIMIT 1")
        .bind(clickId).first<{ click_id: string; offer_key: string; prize_id: string | null; campaign_id: string | null; link_revoked_at: string | null }>();
      if (!click) {
        return new Response("Promotion link not found.", { status: 404, headers: { "Cache-Control": "no-store" } });
      }
      if (click.link_revoked_at || !click.prize_id || !click.campaign_id) {
        return new Response("This creator promotion link is no longer available.", { status: 410, headers: { "Cache-Control": "no-store" } });
      }
      const suppliedP1 = url.searchParams.get("p1");
      const suppliedP2 = url.searchParams.get("p2");
      if ((suppliedP1 && suppliedP1 !== click.click_id) || (suppliedP2 && suppliedP2 !== click.prize_id)) {
        return new Response("Promotion attribution does not match this link.", { status: 400, headers: { "Cache-Control": "no-store" } });
      }
      const prize = await db.prepare("SELECT status FROM gg_prizes WHERE prize_id = ? LIMIT 1")
        .bind(click.prize_id).first<{ status: string }>();
      if (!prize || prize.status !== "active") {
        return new Response("This creator promotion offer is no longer active.", { status: 410, headers: { "Cache-Control": "no-store" } });
      }

      // Build the tracked partner destination server-side. URLSearchParams encodes
      // attribution values, and the JSON string is escaped before entering inline JS.
      const offerUrl = new URL("https://" + goldenGooseHost(click.campaign_id) + "/cl/" + encodeURIComponent(click.campaign_id));
      offerUrl.searchParams.set("force_https", "1");
      offerUrl.searchParams.set("p1", click.click_id);
      offerUrl.searchParams.set("p2", click.prize_id);
      const finalUrl = offerUrl.toString();
      const escapeHtmlAttribute = (value: string) => value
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
      const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="strict-origin-when-cross-origin"><title>Continue to Golden Goose offer</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fbf7ef;color:#35251e;font:15px system-ui,sans-serif}.card{max-width:360px;margin:24px;padding:28px;border:1px solid #eadfd2;border-radius:22px;background:#fffdf9;text-align:center;box-shadow:0 12px 36px #35251e12}p{color:#78675d;line-height:1.6}a{display:inline-block;margin-top:12px;padding:12px 20px;border-radius:999px;background:#a94f35;color:#fff;text-decoration:none;font-weight:600}</style></head><body><main class="card"><strong>Tap anywhere to continue to your offer</strong><p id="status">Tap once to open Golden Goose. If automatic navigation is blocked, use the button below.</p><a id="manual-offer" href="${escapeHtmlAttribute(finalUrl)}">Open offer</a></main><script>(function(){var offerUrl=${inlineUrl};var status=document.getElementById('status');var opened=false;function showError(){status.textContent='The offer could not be loaded. Please try again later.';}function continueToOffer(event){if(opened)return;opened=true;event.preventDefault();event.stopPropagation();try{window.top.location.href=offerUrl;}catch(error){try{window.location.href=offerUrl;}catch(fallbackError){showError();}}}window.addEventListener('error',showError);if(!/YaBrowser/i.test(navigator.userAgent||'')){window.addEventListener('click',continueToOffer);window.addEventListener('touchstart',continueToOffer,{passive:false});}})();</script></body></html>`;
      return new Response(html, { status: 200, headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store, no-cache, must-revalidate",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "X-Content-Type-Options": "nosniff",
      }});
    }

    if (path === "/api/gg/click" && request.method === "POST") {
      const creatorId = await getAuthenticatedUserId(request);
      if (!creatorId) return json({ ok: false, error: "Sign in before starting a promotion." }, 401);
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      const offerKey = clean(body.offerKey, 80);
      const mode = body.mode === "test" ? "test" : "live";
      const offer = await db.prepare("SELECT offer_key, campaign_code FROM gg_offers WHERE offer_key = ? AND is_active = 1 AND deleted_at IS NULL")
        .bind(offerKey).first<{ offer_key: string; campaign_code: string }>();
      if (!offer) return json({ ok: false, error: "This Golden Goose offer is not active." }, 404);
      const specialPrizeId = clean(body.specialPrizeId, 100);
      if (specialPrizeId === "golden-goose-test-offer") await ensureGoldenGooseTestPrize(db);
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(specialPrizeId)) {
        return json({ ok: false, error: "Select a valid Special Prize before starting this promotion." }, 400);
      }
      const prize = await db.prepare("SELECT status, campaign_id FROM gg_prizes WHERE prize_id = ? LIMIT 1")
        .bind(specialPrizeId).first<{ status: string; campaign_id: string }>();
      if (!prize || prize.status !== "active") return json({ ok: false, error: "This Special Prize is not active." }, 404);
      const campaignId = clean(offer.campaign_code, 100);
      const prizeCampaignId = clean(prize.campaign_id, 100);
      if (!/^[A-Za-z0-9_-]{4,100}$/.test(campaignId) || !/^[A-Za-z0-9_-]{4,100}$/.test(prizeCampaignId)) {
        return json({ ok: false, error: "The selected offer and Special Prize must both have a valid Golden Goose campaign ID." }, 409);
      }
      if (campaignId.toLowerCase() !== prizeCampaignId.toLowerCase()) {
        return json({ ok: false, error: "This Special Prize is assigned to a different Golden Goose campaign. Select the matching prize or correct the campaign ID in Admin." }, 409);
      }
      const clickId = newClickId();
      await db.prepare("INSERT INTO gg_clicks (click_id, creator_id, offer_key, status, mode, prize_id, campaign_id) VALUES (?, ?, ?, 'clicked', ?, ?, ?)")
        .bind(clickId, creatorId, offer.offer_key, mode, specialPrizeId, campaignId).run();
      const redirectUrl = new URL("/gg/go/" + clickId, url.origin);
      redirectUrl.searchParams.set("p1", clickId);
      redirectUrl.searchParams.set("p2", specialPrizeId);
      return json({ ok: true, clickId, redirectUrl: redirectUrl.toString(), tracking: "p1_p2_pending_partner_confirmation" });
    }

    if (path.startsWith("/api/gg/creator-clicks/") && request.method === "DELETE") {
      const creatorId = await getAuthenticatedUserId(request);
      if (!creatorId) return json({ ok: false, error: "Sign in to manage your promotion links." }, 401);
      const clickId = clean(decodeURIComponent(path.slice("/api/gg/creator-clicks/".length)), 64).toLowerCase();
      if (!/^[a-f0-9]{32}$/.test(clickId)) return json({ ok: false, error: "A valid click ID is required." }, 400);
      const result = await db.prepare("UPDATE gg_clicks SET link_revoked_at = COALESCE(link_revoked_at, CURRENT_TIMESTAMP), creator_hidden_at = COALESCE(creator_hidden_at, CURRENT_TIMESTAMP) WHERE click_id = ? AND creator_id = ? AND creator_hidden_at IS NULL")
        .bind(clickId, creatorId).run() as { meta?: { changes?: number } };
      if (!result.meta?.changes) return json({ ok: false, error: "Link not found or already removed from your activity." }, 404);
      return json({ ok: true, clickId, deleted: true, note: "The XoraTV short link is revoked. Historical click and postback records are retained." });
    }

    if (path === "/api/gg/creator-stats" && request.method === "GET") {
      const creatorId = await getAuthenticatedUserId(request);
      if (!creatorId) return json({ ok: false, error: "Sign in to view promotion activity." }, 401);
      const summary = await db.prepare(`SELECT
        COUNT(*) AS clicks,
        SUM(CASE WHEN status = 'converted' AND mode = 'live' THEN 1 ELSE 0 END) AS conversions,
        SUM(CASE WHEN status = 'test_converted' THEN 1 ELSE 0 END) AS test_conversions,
        SUM(CASE WHEN status = 'test_converted' THEN ROUND(COALESCE(payout_minor, 0) * 0.25) ELSE 0 END) AS test_creator_commission_minor,
        SUM(CASE WHEN status = 'converted' AND mode = 'live' THEN COALESCE(payout_minor, 0) ELSE 0 END) AS verified_payout_minor
        FROM gg_clicks WHERE creator_id = ?`).bind(creatorId)
        .first<{ clicks: number; conversions: number | null; test_conversions: number | null; test_creator_commission_minor: number | null; verified_payout_minor: number | null }>();
      const recent = await db.prepare("SELECT click_id, offer_key, status, mode, created_at, converted_at, link_revoked_at, campaign_id FROM gg_clicks WHERE creator_id = ? AND creator_hidden_at IS NULL ORDER BY created_at DESC LIMIT 30")
        .bind(creatorId).all<{ click_id: string; offer_key: string; status: string; mode: string; created_at: string; converted_at: string | null }>();
      const postbackDiagnostics = await db.prepare("SELECT i.request_id, i.received_at, i.diagnostic_code, i.diagnostic_message, i.processing_status, i.click_id, i.event_type, i.prize_id, i.partner_event_id, i.unknown_fields_json, i.raw_fields_json, i.normalized_fields_json, i.raw_body_truncated FROM gg_postback_inbox i INNER JOIN gg_clicks c ON c.click_id = i.click_id WHERE c.creator_id = ? ORDER BY i.received_at DESC LIMIT 50")
        .bind(creatorId).all<any>();
      const callbackInboxSummary = await db.prepare("SELECT COUNT(*) AS received, SUM(CASE WHEN processing_status IN ('unmatched','needs_review') THEN 1 ELSE 0 END) AS needs_review FROM gg_postback_inbox")
        .first<{ received: number; needs_review: number | null }>();
      const postbackHistory = postbackDiagnostics.results.map(row => {
        let unknownParameters: string[] = [];
        let rawFields: Record<string, string> = {};
        let normalizedFields: Record<string, unknown> = {};
        try { unknownParameters = JSON.parse(row.unknown_fields_json || "[]"); } catch { /* keep empty diagnostic list */ }
        try { rawFields = JSON.parse(row.raw_fields_json || "{}"); } catch { /* keep empty safe field list */ }
        try { normalizedFields = JSON.parse(row.normalized_fields_json || "{}"); } catch { /* keep empty normalized field list */ }
        return {
          requestId: row.request_id, receivedAt: row.received_at,
          diagnosticCode: row.diagnostic_code, diagnosticMessage: row.diagnostic_message,
          processingStatus: row.processing_status, clickId: row.click_id,
          eventType: row.event_type, prizeId: row.prize_id,
          partnerEventId: row.partner_event_id, unknownParameters, rawFields, normalizedFields,
          rawBodyTruncated: row.raw_body_truncated === 1,
        };
      });
      return json({ ok: true, stats: {
        clicks: summary?.clicks || 0, verifiedConversions: summary?.conversions || 0,
        testConversions: summary?.test_conversions || 0,
        testCreatorCommissionMinor: summary?.test_creator_commission_minor || 0,
        verifiedPayoutMinor: summary?.verified_payout_minor || 0,
        creatorCommissionPercent: 25, payableCommissionMinor: 0,
      }, recent: recent.results, postbackDiagnostics: postbackHistory,
      callbackInboxSummary: { received: callbackInboxSummary?.received || 0, needsReview: callbackInboxSummary?.needs_review || 0 } });
    }

    if (path === "/api/gg/test-conversion" && request.method === "POST") {
      const creatorId = await getAuthenticatedUserId(request);
      if (!creatorId) return json({ ok: false, error: "Sign in to run a promotion test." }, 401);
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      const clickId = clean(body.clickId, 64);
      if (!/^[a-f0-9]{32}$/.test(clickId)) return json({ ok: false, error: "Enter a valid test click ID." }, 400);
      const result = await db.prepare("UPDATE gg_clicks SET status = 'test_converted', mode = 'test', converted_at = CURRENT_TIMESTAMP WHERE click_id = ? AND creator_id = ? AND status = 'clicked'")
        .bind(clickId, creatorId).run() as { meta?: { changes?: number } };
      if (!result.meta?.changes) return json({ ok: false, error: "Click not found, already processed, or not owned by this account." }, 404);
      return json({ ok: true, testOnly: true, message: "Test conversion recorded. It does not activate XPRIME or create payable earnings." });
    }


    // Receive Golden Goose callbacks, resolve the creator click and record approved conversions.
    if (path === "/api/gg/postback" || path === "/gg/postback" || path === "/api/webhooks/goldengoose") {
      if (request.method !== "GET" && request.method !== "POST") {
        return json({ ok: false, error: "Use GET or POST for Golden Goose postbacks." }, 405);
      }

      const contentType = (request.headers.get("content-type") || "").toLowerCase();
      const requestId = newClickId();
      const rawQueryString = url.search.startsWith("?") ? url.search.slice(1) : "";
      const rawBodyFull = request.method === "POST" ? await request.clone().text().catch(() => "") : "";
      // Keep a durable raw receipt before attempting to parse or attribute the callback.
      // Large payloads are retained up to 256 KiB and explicitly marked if truncated.
      const rawBodyTruncated = rawBodyFull.length > 262144;
      const storedRawBody = rawBodyTruncated ? rawBodyFull.slice(0, 262144) : rawBodyFull;
      await db.prepare("INSERT INTO gg_postback_inbox (request_id,method,content_type,raw_request_body,raw_query_string,request_path,raw_body_truncated,raw_fields_json,normalized_fields_json,unknown_fields_json,diagnostic_code,diagnostic_message,processing_status) VALUES (?,?,?,?,?,?,?,'{}','{}','[]','received','Request received; parsing and attribution are pending.','received')")
        .bind(requestId, request.method, contentType || null, storedRawBody || null, rawQueryString || null, url.pathname, rawBodyTruncated ? 1 : 0).run();
      const fields: Record<string, unknown> = Object.fromEntries(url.searchParams.entries());
      let bodyParseError = "";
      if (request.method === "POST") {
        const rawBody = rawBodyFull;
        if (rawBody.length > 16384) {
          const diagnosticCode = "payload_too_large";
          const diagnosticMessage = rawBodyTruncated
            ? "The callback body exceeded 256 KiB. The first 256 KiB were retained; the payload is marked truncated."
            : "The callback body exceeded the 16 KiB parsing limit. The complete raw body was retained.";
          await db.prepare("UPDATE gg_postback_inbox SET diagnostic_code=?,diagnostic_message=?,processing_status='needs_review' WHERE request_id=?")
            .bind(diagnosticCode, diagnosticMessage, requestId).run();
          return json({ ok: true, received: true, accepted: true, requestId, processingStatus: "needs_review",
            diagnosticCode, earningsCredited: false, rawBodyTruncated,
            message: "Callback received and its raw body retained. It was not parsed and no earnings were credited." }, 202);
        }
        if (contentType.includes("application/json")) {
          try {
            const body = JSON.parse(rawBody) as unknown;
            if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("JSON body must be an object.");
            Object.assign(fields, body as Record<string, unknown>);
          } catch (error) {
            bodyParseError = error instanceof Error ? error.message : "Malformed JSON body.";
            fields._body_parse_error = bodyParseError;
          }
        } else if (contentType.includes("application/x-www-form-urlencoded")) {
          new URLSearchParams(rawBody).forEach((value, key) => { fields[key] = value; });
        } else if (contentType.includes("multipart/form-data")) {
          try {
            const form = await request.formData();
            for (const [key, value] of form.entries()) if (typeof value === "string") fields[key] = value;
          } catch {
            bodyParseError = "The multipart form body could not be parsed.";
            fields._body_parse_error = bodyParseError;
          }
        } else if (rawBody.trim()) {
          new URLSearchParams(rawBody).forEach((value, key) => { fields[key] = value; });
          if (!Object.keys(fields).length) {
            bodyParseError = "Unsupported or unrecognized POST body format.";
            fields._unparsed_body = "Unrecognized body format; raw body omitted for privacy.";
            fields._unparsed_body_length = String(rawBody.length);
          }
        }
      }

      const entries = Object.entries(fields);
      const pick = (aliases: string[]) => {
        for (const alias of aliases) {
          const found = entries.find(([key, value]) =>
            key.toLowerCase() === alias && value != null &&
            String(value).trim() !== "" && !/^\{[^{}]+\}$/.test(String(value).trim())
          );
          if (found) return { value: String(found[1]).trim(), key: found[0] };
        }
        return { value: "", key: "" };
      };
      const clickField = pick(["p1", "click_id", "clickid", "subid", "sub_id", "cid"]);
      const prizeField = pick(["p2", "prize_id", "prizeid", "special_prize_id", "specialprizeid", "offer_id", "offerid"]);
      const eventField = pick(["event", "event_type", "eventtype", "status", "action", "type"]);
      const payoutField = pick(["profit", "payout", "amount", "revenue", "commission"]);
      const partnerIdField = pick(["event_id", "eventid", "transaction_id", "transactionid", "txid", "conversion_id"]);
      const campaignField = pick(["campaign_id", "campaignid"]);
      const clickId = clean(clickField.value, 64).toLowerCase();
      const suppliedPrizeId = clean(prizeField.value, 100);
      const eventType = clean(eventField.value, 80).toLowerCase();
      const payoutText = clean(payoutField.value, 32);
      const partnerEventId = clean(partnerIdField.value, 128);
      const campaignId = clean(campaignField.value, 128);
      const payoutNumber = payoutText ? Number(payoutText) : NaN;
      const knownParameterNames = new Set([
        "p1","click_id","clickid","subid","sub_id","cid",
        "p2","prize_id","prizeid","special_prize_id","specialprizeid","offer_id","offerid",
        "event","event_type","eventtype","status","action","type",
        "profit","payout","amount","revenue","commission",
        "event_id","eventid","transaction_id","transactionid","txid","conversion_id",
        "campaign_id","campaignid","landing_id","operator","source","site",
        "prelanding_id","eup","currency","country","country_code","timestamp"
      ]);
      const unknownParameters = entries.map(([key]) => key)
        .filter(key => !knownParameterNames.has(key.toLowerCase())).slice(0, 40);
      const sensitiveKey = /(secret|password|authorization|auth[_-]?token|access[_-]?token|api[_-]?key|token|email|phone|msisdn|^ip$|ip[_-]?address|user[_-]?agent)/i;
      const safeRawFields: Record<string, string> = {};
      for (const [key, value] of entries.slice(0, 80)) {
        const safeKey = String(key).slice(0, 80);
        safeRawFields[safeKey] = sensitiveKey.test(safeKey)
          ? "[redacted]"
          : String(value == null ? "" : typeof value === "object" ? JSON.stringify(value) : value).slice(0, 500);
      }

      const validClickId = /^[a-f0-9]{32}$/.test(clickId);
      let click: { click_id: string; creator_id: string; offer_key: string; mode: string; prize_id: string | null; status: string; payout_minor: number | null } | null = null;
      if (validClickId) {
        click = await db.prepare("SELECT click_id, creator_id, offer_key, mode, prize_id, status, payout_minor FROM gg_clicks WHERE click_id = ? LIMIT 1")
          .bind(clickId).first<{ click_id: string; creator_id: string; offer_key: string; mode: string; prize_id: string | null; status: string; payout_minor: number | null }>();
      }

      let diagnosticCode = "callback_received";
      let diagnosticMessage = "The callback was received. XoraTV checks the recorded click, offer, event and payout before recording the conversion.";
      let processingStatus = "received";
      const eventAliases: Record<string, string> = {
        subs: "subscription_pending", subscription: "subscription_pending", subscribe: "subscription_pending",
        hold: "subscription_pending", approved: "subscription_approved", redeem: "subscription_approved",
        conversion: "subscription_approved", sale: "subscription_approved",
        rebill: "renewal", redeem_rebill: "renewal", iclick: "click_event",
        unsubs: "unsubscription", unsubscribe: "unsubscription", cancelled: "unsubscription",
        "hold-approved": "subscription_approved", "hold-aproved": "subscription_approved",
        "hold-cancelled": "subscription_cancelled", "hold-canceled": "subscription_cancelled"
      };
      const isTestOffer = click?.offer_key === "golden-goose-test-offer" || click?.mode === "test";
      const payoutValid = Boolean(payoutText) && Number.isFinite(payoutNumber) && payoutNumber >= 0;
      const effectiveEventType = eventType || (isTestOffer ? "redeem" : "");
      const normalizedEvent = eventAliases[effectiveEventType] || "";
      const prizeId = click?.prize_id || suppliedPrizeId || "";
      let duplicate = false;
      let earningsCredited = false;
      let creatorCommissionMinor = 0;

      if (bodyParseError) {
        diagnosticCode = "body_parse_error";
        diagnosticMessage = "The callback reached XoraTV, but its POST body could not be parsed: " + bodyParseError;
        processingStatus = "needs_review";
      } else if (!clickField.value) {
        diagnosticCode = "missing_click_id";
        diagnosticMessage = "No click identifier was supplied in p1 or a supported click-ID field.";
        processingStatus = "needs_review";
      } else if (!validClickId) {
        diagnosticCode = "invalid_click_id_format";
        diagnosticMessage = "The supplied click ID is not a 32-character XoraTV click ID.";
        processingStatus = "needs_review";
      } else if (!click) {
        diagnosticCode = "unmatched_click_id";
        diagnosticMessage = "This click ID is not present in XoraTV recorded creator clicks.";
        processingStatus = "unmatched";
      } else if (suppliedPrizeId && suppliedPrizeId !== String(click.prize_id || "")) {
        diagnosticCode = "prize_id_mismatch";
        diagnosticMessage = "The supplied p2 does not match the prize stored against this click.";
        processingStatus = "needs_review";
      } else if (!normalizedEvent) {
        diagnosticCode = "unknown_event_type";
        diagnosticMessage = "The click matched, but the callback did not contain a recognized conversion event.";
        processingStatus = "needs_review";
      } else if (!payoutValid && !isTestOffer) {
        diagnosticCode = "invalid_or_missing_payout";
        diagnosticMessage = "The click and event matched, but a valid non-negative profit value was not supplied.";
        processingStatus = "needs_review";
      } else if (normalizedEvent === "subscription_pending") {
        diagnosticCode = "subscription_pending";
        diagnosticMessage = "The attributed subscription event was recorded as pending; no confirmed creator commission has been added yet.";
        processingStatus = "pending";
      } else if (normalizedEvent === "subscription_approved" || normalizedEvent === "renewal") {
        const eventKey = partnerEventId ? "gg:" + partnerEventId : "gg-no-id:" + requestId;
        const inserted = await db.prepare("INSERT OR IGNORE INTO gg_partner_postbacks (event_key, partner_event_id, click_id, secondary_click_id, event_type, profit_text, eup_text, campaign_id, landing_id, operator, source, site, prelanding_id, processing_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'accepted')")
          .bind(eventKey, partnerEventId || null, click.click_id, click.prize_id, effectiveEventType,
            payoutText, clean(pick(["eup"]).value, 128) || null, campaignId || null,
            clean(pick(["landing_id"]).value, 128) || null, clean(pick(["operator"]).value, 128) || null,
            clean(pick(["source"]).value, 128) || null, clean(pick(["site"]).value, 64) || null,
            clean(pick(["prelanding_id"]).value, 128) || null).run() as { meta?: { changes?: number } };
        duplicate = Boolean(partnerEventId) && !inserted.meta?.changes;
        if (duplicate) {
          diagnosticCode = "duplicate_partner_event";
          diagnosticMessage = "This partner event ID has already been processed; no second conversion was created.";
          processingStatus = "duplicate";
        } else {
          const testMode = isTestOffer;
          const payoutMinor = payoutValid ? Math.round(payoutNumber * 100) : 0;
          const nextStatus = testMode ? "test_converted" : "converted";
          const updated = await db.prepare("UPDATE gg_clicks SET status = ?, mode = ?, converted_at = CURRENT_TIMESTAMP, payout_minor = ?, currency = 'NGN' WHERE click_id = ? AND (status = 'clicked' OR (? = 1 AND ? = 1 AND status = 'test_converted' AND COALESCE(payout_minor, 0) = 0))")
            .bind(nextStatus, testMode ? "test" : "live", payoutMinor, click.click_id, testMode ? 1 : 0, payoutValid ? 1 : 0)
            .run() as { meta?: { changes?: number } };
          if (updated.meta?.changes) {
            earningsCredited = true;
            creatorCommissionMinor = Math.round(payoutMinor * 0.25);
            await db.prepare("INSERT OR IGNORE INTO gg_postback_events (event_key, click_id, transaction_id, partner_status, reported_payout_minor, currency, processing_status) VALUES (?, ?, ?, ?, ?, 'NGN', ?)")
              .bind(eventKey, click.click_id, partnerEventId || null, effectiveEventType, payoutMinor, testMode ? "test_converted" : "converted").run();
            diagnosticCode = testMode ? (payoutValid ? "test_conversion_recorded" : "test_conversion_received_no_payout") : "conversion_recorded";
            diagnosticMessage = testMode
              ? (payoutValid
                ? "Awoof Win test conversion matched the creator click and is visible in the creator dashboard as test commission. It is not a payable live balance."
                : "Awoof Win test conversion matched the creator click and is visible in the creator dashboard. Golden Goose did not send a numeric profit value, so the test commission is ₦0 until a numeric payout callback arrives.")
              : "The approved conversion matched the creator click and its payout has been added to the creator earnings.";
            processingStatus = testMode ? "test_converted" : "converted";
          } else {
            diagnosticCode = "click_already_processed";
            diagnosticMessage = "This click has already been processed; no duplicate creator commission was added.";
            processingStatus = "duplicate";
            duplicate = true;
          }
        }
      } else {
        diagnosticCode = "non_commission_event";
        diagnosticMessage = "The callback event was recognized but does not create a creator commission.";
        processingStatus = "recorded";
      }

      const resolvedPrizeId = prizeId || "";
      const normalizedFields = {
        clickId: clickId || null, clickIdSource: clickField.key || null,
        prizeId: resolvedPrizeId || null, prizeIdSource: prizeField.key || (click?.prize_id ? "stored_click_record" : null),
        suppliedPrizeId: suppliedPrizeId || null, storedPrizeId: click?.prize_id || null,
        event: effectiveEventType || null, normalizedEvent: normalizedEvent || null,
        payout: payoutText || null, partnerEventId: partnerEventId || null,
        dedupeStatus: partnerEventId ? "partner_event_id" : "xora_click_status",
        campaignId: campaignId || null, clickMatched: Boolean(click),
        creatorId: click?.creator_id || null, creatorCommissionMinor, unknownParameters
      };
      await db.prepare("UPDATE gg_postback_inbox SET raw_fields_json=?, normalized_fields_json=?, unknown_fields_json=?, diagnostic_code=?, diagnostic_message=?, processing_status=?, click_id=?, creator_id=?, prize_id=?, partner_event_id=?, event_type=? WHERE request_id=?")
        .bind(JSON.stringify(safeRawFields), JSON.stringify(normalizedFields), JSON.stringify(unknownParameters),
          diagnosticCode, diagnosticMessage, processingStatus, clickId || null,
          click?.creator_id || null, resolvedPrizeId || null, partnerEventId || null, eventType || null, requestId).run();

      return json({
        ok: true, received: true, accepted: true, requestId,
        diagnosticCode, diagnosticMessage, processingStatus,
        clickMatched: Boolean(click), clickIdSource: clickField.key || null,
        prizeIdInferred: Boolean(click?.prize_id && !suppliedPrizeId),
        unknownParameters, duplicate, earningsCredited, creatorCommissionMinor,
        rawBodyTruncated,
        message: diagnosticMessage
      }, 202);
    }
    return null;
  } catch (error) {
    return json({ ok: false, error: error instanceof Error ? error.message : "Golden Goose request failed." }, 500);
  }
}
