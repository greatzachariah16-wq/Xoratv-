import { getAuthenticatedUserId } from "./session-auth";
import { verifyAdminSession } from "./admin-auth";
import { queryRtdb } from "./xseries-service-account";
import { listSpecialPrizes } from "./special-prizes-service";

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

async function ensureTables(db: D1Database) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS gg_offers (
    offer_key TEXT PRIMARY KEY, title TEXT NOT NULL, campaign_code TEXT NOT NULL,
    destination_url TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS gg_clicks (
    click_id TEXT PRIMARY KEY, creator_id TEXT NOT NULL, offer_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'clicked', mode TEXT NOT NULL DEFAULT 'live',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, converted_at TEXT,
    payout_minor INTEGER, currency TEXT NOT NULL DEFAULT 'NGN', prize_id TEXT
  )`).run();
  // Older D1 databases need this additive column migration.
  await db.prepare("ALTER TABLE gg_clicks ADD COLUMN prize_id TEXT").run().catch(() => undefined);
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_gg_clicks_creator_created ON gg_clicks(creator_id, created_at)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_gg_clicks_offer ON gg_clicks(offer_key)").run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS gg_postback_events (
    event_key TEXT PRIMARY KEY, click_id TEXT NOT NULL, transaction_id TEXT,
    partner_status TEXT NOT NULL, reported_payout_minor INTEGER,
    currency TEXT NOT NULL DEFAULT 'NGN', processing_status TEXT NOT NULL,
    received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_gg_postback_click ON gg_postback_events(click_id, received_at)").run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS gg_partner_postbacks (
    event_key TEXT PRIMARY KEY, partner_event_id TEXT, click_id TEXT NOT NULL,
    secondary_click_id TEXT, event_type TEXT NOT NULL, profit_text TEXT,
    campaign_id TEXT, landing_id TEXT, operator TEXT, source TEXT, site TEXT,
    prelanding_id TEXT, source_verified INTEGER NOT NULL DEFAULT 0,
    processing_status TEXT NOT NULL DEFAULT 'unverified_source',
    received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_gg_partner_postbacks_click ON gg_partner_postbacks(click_id, received_at)").run();
  await db.prepare(`INSERT OR IGNORE INTO gg_offers
    (offer_key, title, campaign_code, destination_url, is_active)
    VALUES ('golden-goose-main', 'Golden Goose offer', '1f93070699527f40',
    'https://lzygaeg.pro/cl/1f93070699527f40?force_https=1', 1)`).run();
}

function newClickId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function handleGoldenGooseRoute(request: Request, url: URL, rawEnv: Record<string, unknown>): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith("/api/gg/") && !path.startsWith("/gg/")) return null;
  const env = rawEnv as GoldenGooseEnv;
  const db = env.XORATV_XSERIES_DB;
  if (!db) return json({ ok: false, error: "Golden Goose tracking database is unavailable." }, 503);

  try {
    await ensureTables(db);

    if (path === "/api/gg/offers" && request.method === "GET") {
      const userId = await getAuthenticatedUserId(request);
      if (!userId) return json({ ok: false, error: "Sign in to access Creator Studio promotions." }, 401);
      const rows = await db.prepare("SELECT offer_key, title, campaign_code, is_active FROM gg_offers ORDER BY created_at DESC")
        .all<{ offer_key: string; title: string; campaign_code: string; is_active: number }>();
      return json({ ok: true, offers: rows.results.map((row) => ({
        offerKey: row.offer_key, title: row.title, campaignCode: row.campaign_code, active: row.is_active === 1,
      })) });
    }

    if (path === "/api/gg/prizes" && request.method === "GET") {
      const userId = await getAuthenticatedUserId(request);
      if (!userId) return json({ ok: false, error: "Sign in to access Creator Studio promotions." }, 401);
      const prizes = await listSpecialPrizes(false);
      return json({ ok: true, prizes: prizes.map((prize) => ({
        id: prize.id, title: prize.title, campaignId: prize.campaignId,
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
      const destination = new URL(`https://lzygaeg.pro/cl/${campaignCode}?force_https=1`);
      const isActive = body.active === true;
      await db.prepare(`INSERT INTO gg_offers (offer_key, title, campaign_code, destination_url, is_active)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(offer_key) DO UPDATE SET
        title=excluded.title, campaign_code=excluded.campaign_code,
        destination_url=excluded.destination_url, is_active=excluded.is_active,
        updated_at=CURRENT_TIMESTAMP`)
        .bind(offerKey, title, campaignCode, destination.toString(), isActive ? 1 : 0).run();
      return json({ ok: true, offer: { offerKey, title, campaignCode, active: isActive } });
    }

    if (path.startsWith("/api/gg/admin/offers/") && request.method === "PATCH") {
      if (!verifyAdminSession(request).valid) return json({ ok: false, error: "Admin access is required." }, 401);
      const offerKey = clean(decodeURIComponent(path.slice("/api/gg/admin/offers/".length)), 80);
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      if (!offerKey || typeof body.active !== "boolean") return json({ ok: false, error: "Offer key and active status are required." }, 400);
      const result = await db.prepare("UPDATE gg_offers SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE offer_key = ?")
        .bind(body.active ? 1 : 0, offerKey).run() as { meta?: { changes?: number } };
      if (!result.meta?.changes) return json({ ok: false, error: "Offer not found." }, 404);
      return json({ ok: true, offerKey, active: body.active });
    }

    if (path === "/api/gg/click" && request.method === "POST") {
      const creatorId = await getAuthenticatedUserId(request);
      if (!creatorId) return json({ ok: false, error: "Sign in before starting a promotion." }, 401);
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      const offerKey = clean(body.offerKey, 80);
      const mode = body.mode === "test" ? "test" : "live";
      const offer = await db.prepare("SELECT offer_key FROM gg_offers WHERE offer_key = ? AND is_active = 1")
        .bind(offerKey).first<{ offer_key: string }>();
      if (!offer) return json({ ok: false, error: "This Golden Goose offer is not active." }, 404);
      const specialPrizeId = clean(body.specialPrizeId, 100);
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(specialPrizeId)) {
        return json({ ok: false, error: "Select a valid Special Prize before starting this promotion." }, 400);
      }
      const prize = await queryRtdb("commerce/specialPrizes/" + specialPrizeId) as Record<string, unknown> | null;
      if (!prize || prize.status !== "active") return json({ ok: false, error: "This Special Prize is not active." }, 404);
      const campaignId = clean(prize.campaignId, 100);
      if (!/^[A-Za-z0-9_-]{4,100}$/.test(campaignId)) {
        return json({ ok: false, error: "This Special Prize does not have a valid Golden Goose campaign ID configured." }, 409);
      }
      const clickId = newClickId();
      await db.prepare("INSERT INTO gg_clicks (click_id, creator_id, offer_key, status, mode, prize_id) VALUES (?, ?, ?, 'clicked', ?, ?)")
        .bind(clickId, creatorId, offer.offer_key, mode, specialPrizeId).run();
      const destination = new URL("https://lzygaeg.pro/cl/" + encodeURIComponent(campaignId) + "?force_https=1");
      destination.searchParams.set("p1", clickId);
      destination.searchParams.set("p2", specialPrizeId);
      return json({ ok: true, clickId, redirectUrl: destination.toString(), tracking: "p1_p2_pending_partner_confirmation" });
    }

    if (path === "/api/gg/creator-stats" && request.method === "GET") {
      const creatorId = await getAuthenticatedUserId(request);
      if (!creatorId) return json({ ok: false, error: "Sign in to view promotion activity." }, 401);
      const summary = await db.prepare(`SELECT
        COUNT(*) AS clicks,
        SUM(CASE WHEN status = 'converted' AND mode = 'live' THEN 1 ELSE 0 END) AS conversions,
        SUM(CASE WHEN status = 'test_converted' THEN 1 ELSE 0 END) AS test_conversions,
        SUM(CASE WHEN status = 'converted' AND mode = 'live' THEN COALESCE(payout_minor, 0) ELSE 0 END) AS verified_payout_minor
        FROM gg_clicks WHERE creator_id = ?`).bind(creatorId)
        .first<{ clicks: number; conversions: number | null; test_conversions: number | null; verified_payout_minor: number | null }>();
      const recent = await db.prepare("SELECT click_id, offer_key, status, mode, created_at, converted_at FROM gg_clicks WHERE creator_id = ? ORDER BY created_at DESC LIMIT 30")
        .bind(creatorId).all<{ click_id: string; offer_key: string; status: string; mode: string; created_at: string; converted_at: string | null }>();
      return json({ ok: true, stats: {
        clicks: summary?.clicks || 0, verifiedConversions: summary?.conversions || 0,
        testConversions: summary?.test_conversions || 0,
        verifiedPayoutMinor: summary?.verified_payout_minor || 0,
        creatorCommissionPercent: 25, payableCommissionMinor: 0,
      }, recent: recent.results });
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

    // Preserve partner callback fields as supplied. Enforce Xora's p1/p2
    // relationship without assuming an undocumented event vocabulary.
    if (path === "/api/gg/postback" || path === "/gg/postback") {
      if (request.method !== "GET" && request.method !== "POST") {
        return json({ ok: false, error: "Use GET or POST for Golden Goose postbacks." }, 405);
      }

      const fields: Record<string, unknown> = Object.fromEntries(url.searchParams.entries());
      if (request.method === "POST") {
        const contentLength = Number(request.headers.get("content-length") || 0);
        if (contentLength > 16384) return json({ ok: false, error: "Postback payload is too large." }, 413);
        const contentType = (request.headers.get("content-type") || "").toLowerCase();
        if (contentType.includes("application/json")) {
          const body = await request.json().catch(() => null);
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return json({ ok: false, error: "A valid JSON postback body is required." }, 400);
          }
          Object.assign(fields, body as Record<string, unknown>);
        } else if (contentType.includes("application/x-www-form-urlencoded") || contentType.includes("multipart/form-data")) {
          const form = await request.formData();
          for (const [key, value] of form.entries()) if (typeof value === "string") fields[key] = value;
        } else {
          return json({ ok: false, error: "Send query parameters, JSON or form-encoded data." }, 415);
        }
      }

      const clickId = clean(fields.p1, 64);
      const secondaryClickId = clean(fields.p2, 100) || null;
      const partnerEventId = clean(fields.event_id, 128) || null;
      const eventType = clean(fields.event, 80);
      const profitText = clean(fields.profit, 32) || null;
      const campaignId = clean(fields.campaign_id, 128) || null;
      const landingId = clean(fields.landing_id, 128) || null;
      const operator = clean(fields.operator, 128) || null;
      const source = clean(fields.source, 128) || null;
      const site = clean(fields.site, 64) || null;
      const prelandingId = clean(fields.prelanding_id, 128) || null;

      if (!/^[a-f0-9]{32}$/.test(clickId)) return json({ ok: false, error: "A valid XoraTV click ID is required in p1. p2 is the Special Prize ID, not a click ID." }, 400);
      if (!secondaryClickId || !/^[A-Za-z0-9_-]{1,100}$/.test(secondaryClickId)) return json({ ok: false, error: "The Special Prize ID is required in p2." }, 400);
      if (!eventType) return json({ ok: false, error: "The partner event field is required." }, 400);
      if (profitText && !/^-?\d{1,12}(?:\.\d{1,6})?$/.test(profitText)) {
        return json({ ok: false, error: "Invalid Golden Goose profit value." }, 400);
      }

      // p1 resolves to a recorded Xora click; p2 must match its Special Prize.
      // Never fall back from p1 to p2.
      const click = await db.prepare("SELECT click_id, creator_id, offer_key, mode, prize_id FROM gg_clicks WHERE click_id = ? LIMIT 1")
        .bind(clickId).first<{ click_id: string; creator_id: string; offer_key: string; mode: string; prize_id: string | null }>();
      if (!click) return json({ ok: false, error: "Unknown XoraTV click identifier." }, 404);
      if (!click.prize_id || click.prize_id !== secondaryClickId) return json({ ok: false, error: "p2 does not match the Special Prize assigned to this p1 click." }, 409);
      if (click.mode !== "live") return json({ ok: false, error: "Test clicks are not accepted as live partner events." }, 409);

      // event_id is the partner's documented event identity. If absent, retain
      // each callback separately rather than guessing that two rebills are duplicates.
      const eventKey = partnerEventId
        ? "gg:" + partnerEventId
        : "gg-no-id:" + newClickId();
      const inserted = await db.prepare(`INSERT OR IGNORE INTO gg_partner_postbacks
        (event_key, partner_event_id, click_id, secondary_click_id, event_type, profit_text,
         campaign_id, landing_id, operator, source, site, prelanding_id, source_verified, processing_status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'unverified_source')`)
        .bind(eventKey, partnerEventId, clickId, secondaryClickId, eventType, profitText,
          campaignId, landingId, operator, source, site, prelandingId).run() as { meta?: { changes?: number } };

      const duplicate = !inserted.meta?.changes;
      return json({
        ok: true,
        accepted: true,
        duplicate,
        eventId: partnerEventId,
        event: eventType,
        clickMatched: true,
        processingStatus: "unverified_source",
        earningsCredited: false,
        message: "Golden Goose callback received and logged. Financial attribution remains pending because this callback has no cryptographic partner authentication."
      }, 202);
    }
    return null;
  } catch (error) {
    return json({ ok: false, error: error instanceof Error ? error.message : "Golden Goose request failed." }, 500);
  }
}
