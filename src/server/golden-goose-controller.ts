import { getAuthenticatedUserId } from "./session-auth";
import { verifyAdminSession } from "./admin-auth";
import { queryRtdb } from "./xseries-service-account";
import { listSpecialPrizes, saveSpecialPrize } from "./special-prizes-service";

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
    prelanding_id TEXT, source_verified INTEGER NOT NULL DEFAULT 0,
    processing_status TEXT NOT NULL DEFAULT 'unverified_source',
    received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await db.prepare("ALTER TABLE gg_partner_postbacks ADD COLUMN eup_text TEXT").run().catch(() => undefined);
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_gg_partner_postbacks_click ON gg_partner_postbacks(click_id, received_at)").run();
  await db.prepare(`INSERT OR IGNORE INTO gg_offers
    (offer_key, title, campaign_code, destination_url, is_active)
    VALUES ('golden-goose-main', 'Golden Goose offer', '1f93070699527f40',
    'https://lzygaeg.pro/cl/1f93070699527f40?force_https=1', 1)`).run();
  // Keep the dedicated test campaign available to creators even if an older
  // database row was previously saved inactive or soft-deleted.
  await db.prepare(`INSERT INTO gg_offers
    (offer_key, title, campaign_code, destination_url, is_active)
    VALUES ('golden-goose-test-offer', 'Golden Goose Test Offer', '1f93070699527f40',
    'https://lzygaeg.pro/bc/1f93070699527f40.js?force_https=1', 1)
    ON CONFLICT(offer_key) DO UPDATE SET
      title=excluded.title,
      campaign_code=excluded.campaign_code,
      destination_url=excluded.destination_url,
      is_active=1,
      deleted_at=NULL,
      updated_at=CURRENT_TIMESTAMP`).run();
  await ensureGoldenGooseTestPrize();
}

async function ensureGoldenGooseTestPrize() {
  const testPrizeId = "golden-goose-test-offer";
  const existing = await queryRtdb("commerce/specialPrizes/" + testPrizeId) as Record<string, unknown> | null;
  const hasCampaign = String(existing?.campaignId || "").trim().toLowerCase() === "1f93070699527f40";
  const hasScript = String(existing?.scriptSnippet || "").includes("/bc/1f93070699527f40.js");
  if (!existing || !hasCampaign || !hasScript || !String(existing.title || "").trim()) {
    await saveSpecialPrize({
      id: testPrizeId,
      title: "Golden Goose Test Offer",
      description: "Active Golden Goose campaign used for standard creator affiliate links.",
      campaignId: "1f93070699527f40",
      scriptSnippet: '<script src="https://lzygaeg.pro/bc/1f93070699527f40.js?force_https=1"></script>',
      currency: "NGN",
      // This dedicated test offer must be active so creators can generate
      // ordinary affiliate links; it is not a user-created prize campaign.
      status: "active",
    });
  }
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
      await ensureGoldenGooseTestPrize();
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
      const destination = new URL(`https://lzygaeg.pro/bc/${campaignCode}.js?force_https=1`);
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

      // Notify every creator who was issued a link for this offer. The notification
      // key is deterministic for this deletion, so retries do not create duplicates.
      const creators = await db.prepare("SELECT DISTINCT creator_id FROM gg_clicks WHERE offer_key = ?")
        .bind(offerKey).all<{ creator_id: string }>();
      if (!offer.deleted_at) {
        await db.prepare("UPDATE gg_offers SET is_active = 0, deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE offer_key = ? AND deleted_at IS NULL")
          .bind(offerKey).run();
      }
      const deletedAt = offer.deleted_at || (await db.prepare("SELECT deleted_at FROM gg_offers WHERE offer_key = ?")
        .bind(offerKey).first<{ deleted_at: string | null }>())?.deleted_at || new Date().toISOString();
      const notificationId = ("gg-offer-deleted-" + offerKey + "-" + deletedAt).replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 180);
      const message = 'The Golden Goose offer "' + offer.title + '" has been removed from XoraTV. Please stop sharing its promotion link. Your previous click activity has been retained.';
      const notified: string[] = [];
      const failures: string[] = [];
      for (const row of creators.results) {
        const creatorId = clean(row.creator_id, 180);
        if (!creatorId) continue;
        try {
          await queryRtdb("notifications/" + creatorId + "/" + notificationId, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              id: notificationId, user_id: creatorId, actor_id: "xora_system",
              kind: "system", post_id: null, read: false,
              created_at: new Date().toISOString(), message,
            }),
          });
          notified.push(creatorId);
        } catch {
          failures.push(creatorId);
        }
      }
      if (failures.length) {
        return json({ ok: false, deleted: true, offerKey, notificationError: "The offer was deleted, but some creator notifications could not be delivered. Retry this delete request to retry notifications.", notifiedCount: notified.length, failedCount: failures.length }, 503);
      }
      return json({ ok: true, offerKey, deleted: true, creatorLinksPreserved: true, notifiedCount: notified.length });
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
      const click = await db.prepare("SELECT click_id, prize_id, campaign_id, link_revoked_at FROM gg_clicks WHERE click_id = ? LIMIT 1")
        .bind(clickId).first<{ click_id: string; prize_id: string | null; campaign_id: string | null; link_revoked_at: string | null }>();
      if (!click || click.link_revoked_at || !click.prize_id || !click.campaign_id) {
        return new Response("This creator promotion link is no longer available.", { status: 410, headers: { "Cache-Control": "no-store" } });
      }
      const suppliedP1 = url.searchParams.get("p1");
      const suppliedP2 = url.searchParams.get("p2");
      if ((suppliedP1 && suppliedP1 !== click.click_id) || (suppliedP2 && suppliedP2 !== click.prize_id)) {
        return new Response("Promotion attribution does not match this link.", { status: 400, headers: { "Cache-Control": "no-store" } });
      }
      const prize = await queryRtdb("commerce/specialPrizes/" + click.prize_id) as Record<string, unknown> | null;
      if (!prize || prize.status !== "active") {
        return new Response("This creator promotion offer is no longer active.", { status: 410, headers: { "Cache-Control": "no-store" } });
      }
      const scriptUrl = new URL("https://lzygaeg.pro/bc/" + encodeURIComponent(click.campaign_id) + ".js");
      scriptUrl.searchParams.set("force_https", "1");
      scriptUrl.searchParams.set("p1", click.click_id);
      scriptUrl.searchParams.set("p2", click.prize_id);
      const scriptSrc = JSON.stringify(scriptUrl.toString()).replace(/</g, "\\u003c");
      const html = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta name=\"referrer\" content=\"strict-origin-when-cross-origin\"><title>Opening Golden Goose offer</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fbf7ef;color:#35251e;font:15px system-ui,sans-serif}.card{max-width:360px;margin:24px;padding:28px;border:1px solid #eadfd2;border-radius:22px;background:#fffdf9;text-align:center;box-shadow:0 12px 36px #35251e12}p{color:#78675d;line-height:1.6}</style></head><body><main class=\"card\"><strong>Opening your offer…</strong><p id=\"status\">Connecting you to Golden Goose securely.</p></main><script>(function(){var loader=document.createElement(\"script\");loader.src=" + scriptSrc + ";loader.async=false;loader.onerror=function(){document.getElementById(\"status\").textContent=\"The offer could not be loaded. Please try again later.\";};document.head.appendChild(loader);})();</script></body></html>";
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
      if (specialPrizeId === "golden-goose-test-offer") await ensureGoldenGooseTestPrize();
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(specialPrizeId)) {
        return json({ ok: false, error: "Select a valid Special Prize before starting this promotion." }, 400);
      }
      const prize = await queryRtdb("commerce/specialPrizes/" + specialPrizeId) as Record<string, unknown> | null;
      if (!prize || prize.status !== "active") return json({ ok: false, error: "This Special Prize is not active." }, 404);
      const campaignId = clean(offer.campaign_code, 100);
      const prizeCampaignId = clean(prize.campaignId, 100);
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
        SUM(CASE WHEN status = 'converted' AND mode = 'live' THEN COALESCE(payout_minor, 0) ELSE 0 END) AS verified_payout_minor
        FROM gg_clicks WHERE creator_id = ?`).bind(creatorId)
        .first<{ clicks: number; conversions: number | null; test_conversions: number | null; verified_payout_minor: number | null }>();
      const recent = await db.prepare("SELECT click_id, offer_key, status, mode, created_at, converted_at, link_revoked_at, campaign_id FROM gg_clicks WHERE creator_id = ? AND creator_hidden_at IS NULL ORDER BY created_at DESC LIMIT 30")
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
    if (path === "/api/gg/postback" || path === "/gg/postback" || path === "/api/webhooks/goldengoose") {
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
      const eupText = clean(fields.eup, 128) || null;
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
        (event_key, partner_event_id, click_id, secondary_click_id, event_type, profit_text, eup_text,
         campaign_id, landing_id, operator, source, site, prelanding_id, source_verified, processing_status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'unverified_source')`)
        .bind(eventKey, partnerEventId, clickId, secondaryClickId, eventType, profitText, eupText,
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
