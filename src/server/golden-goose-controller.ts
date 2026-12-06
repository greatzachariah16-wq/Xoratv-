import { getAuthenticatedUserId } from "./session-auth";
import { verifyAdminSession } from "./admin-auth";
import { getLocalStore, queryRtdb } from "./xseries-service-account";

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<unknown>;
}
interface D1Database { prepare(sql: string): D1Statement; }
interface GoldenGooseEnv {
  XORATV_XSERIES_DB?: D1Database;
  XORATV_SMOKE_TEST?: string;
}

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
const clean = (value: unknown, max = 120) => typeof value === "string" ? value.trim().slice(0, max) : "";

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

async function upsertGoldenGooseCommission(params: {
  clickId: string; creatorId: string; offerKey: string; amountMinor: number | null;
  smokeTest?: boolean;
}) {
  const recordId = "golden_goose_" + params.clickId;
  const path = "commerce/commissions/" + recordId;
  const localStore = getLocalStore();
  const existing = (params.smokeTest
    ? localStore.get(path)
    : await queryRtdb(path)) as { amount?: number; createdAt?: string } | null;
  const amount = params.amountMinor === null
    ? Math.max(0, Number(existing?.amount || 0))
    : Math.max(0, params.amountMinor) / 100;
  const record = {
    id: recordId,
    creatorId: params.creatorId,
    orderId: params.clickId,
    source: "golden-goose",
    amount,
    referralCode: params.offerKey,
    status: "pending",
    createdAt: existing?.createdAt || new Date().toISOString(),
    currency: "USD",
    partner: "golden-goose",
  };
  if (params.smokeTest) {
    localStore.set(path, record);
  } else {
    await queryRtdb(path, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(record),
    });
  }
  return record;
}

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
    payout_minor INTEGER, currency TEXT NOT NULL DEFAULT 'USD', prize_id TEXT, campaign_id TEXT,
    is_share_seed INTEGER NOT NULL DEFAULT 0,
    link_revoked_at TEXT, creator_hidden_at TEXT
  )`).run();
  // Additive migrations keep previously recorded creator clicks and links intact.
  await db.prepare("ALTER TABLE gg_clicks ADD COLUMN prize_id TEXT").run().catch(() => undefined);
  await db.prepare("ALTER TABLE gg_clicks ADD COLUMN campaign_id TEXT").run().catch(() => undefined);
  await db.prepare("ALTER TABLE gg_clicks ADD COLUMN link_revoked_at TEXT").run().catch(() => undefined);
  await db.prepare("ALTER TABLE gg_clicks ADD COLUMN creator_hidden_at TEXT").run().catch(() => undefined);
  await db.prepare("ALTER TABLE gg_clicks ADD COLUMN is_share_seed INTEGER NOT NULL DEFAULT 0").run().catch(() => undefined);
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_gg_clicks_creator_created ON gg_clicks(creator_id, created_at)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_gg_clicks_offer ON gg_clicks(offer_key)").run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS gg_postback_events (
    event_key TEXT PRIMARY KEY, click_id TEXT NOT NULL, transaction_id TEXT,
    partner_status TEXT NOT NULL, reported_payout_minor INTEGER,
    currency TEXT NOT NULL DEFAULT 'USD', processing_status TEXT NOT NULL,
    received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_gg_postback_click ON gg_postback_events(click_id, received_at)").run();
// Golden Goose reports partner profit in USD. Correct historical labels in this
// dedicated integration ledger; values are already USD cents and are not FX-converted.
await db.prepare("UPDATE gg_clicks SET currency = 'USD' WHERE currency IS NULL OR currency != 'USD'").run();
await db.prepare("UPDATE gg_postback_events SET currency = 'USD' WHERE currency IS NULL OR currency != 'USD'").run();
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
  // Awoof Win is a normal creator offer, not a test fixture.
  await db.prepare(`INSERT OR IGNORE INTO gg_offers
    (offer_key, title, campaign_code, destination_url, is_active)
    VALUES ('awoof-win', 'Awoof Win', '9c90282d8eeea3f1',
    'https://frwoezq.bid/cl/9c90282d8eeea3f1?force_https=1', 1)`).run();
  // Retire the old fixture without deleting historical clicks or callbacks.
  await db.prepare("UPDATE gg_offers SET is_active=0, deleted_at=COALESCE(deleted_at, CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP WHERE offer_key='golden-goose-test-offer'").run();
}

function newClickId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}


type GoldenGooseClick = { click_id: string; creator_id: string; offer_key: string; mode: string; prize_id: string | null; status: string; payout_minor: number | null };
const goldenGooseOk = () => new Response("OK", { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
async function goldenGooseHash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}
function exactGoldenGooseFields(url: URL, body: string, contentType: string): Record<string,string> {
  const fields: Record<string,string> = {};
  url.searchParams.forEach((v,k) => { fields[k] = v; });
  if (body && contentType.includes("application/x-www-form-urlencoded")) new URLSearchParams(body).forEach((v,k) => { fields[k] = v; });
  else if (body && contentType.includes("application/json")) {
    try { const parsed = JSON.parse(body); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) for (const [k,v] of Object.entries(parsed)) fields[k] = String(v ?? ""); } catch { /* raw body retained */ }
  }
  return fields;
}
async function receiveGoldenGoosePostback(request: Request, url: URL, db: D1Database, env: GoldenGooseEnv): Promise<Response> {
  const requestId = crypto.randomUUID(), contentType = request.headers.get("content-type") || "";
  let rawBody = ""; try { if (request.method === "POST") rawBody = await request.text(); } catch { /* retain receipt metadata */ }
  const rawFields = exactGoldenGooseFields(url,rawBody,contentType), rawHeaders = Object.fromEntries(request.headers.entries());
  const truncated = rawBody.length > 262144;
  try {
    await db.prepare("INSERT INTO gg_postback_inbox (request_id,method,content_type,raw_request_body,raw_query_string,request_path,raw_body_truncated,raw_fields_json,normalized_fields_json,unknown_fields_json,diagnostic_code,diagnostic_message,processing_status,raw_headers_json) VALUES (?,?,?,?,?,?,?,?,'{}','[]','received','Raw request saved.','received',?)")
      .bind(requestId,request.method,contentType || null,truncated ? rawBody.slice(0,262144) : rawBody || null,url.search.slice(1) || null,url.pathname,truncated ? 1 : 0,JSON.stringify(rawFields),JSON.stringify(rawHeaders)).run();
  } catch { return new Response("Receipt storage failed",{status:500,headers:{"Content-Type":"text/plain; charset=utf-8"}}); }
  const finish = async (code:string,message:string,status:string,data:{p1?:string;event?:string;eventId?:string;click?:GoldenGooseClick|null;dedupeKey?:string;normalized?:Record<string,unknown>}={}) => {
    await db.prepare("UPDATE gg_postback_inbox SET diagnostic_code=?,diagnostic_message=?,processing_status=?,click_id=?,creator_id=?,prize_id=?,partner_event_id=?,event_type=?,dedupe_key=?,normalized_fields_json=?,response_status=200,response_text='OK' WHERE request_id=?")
      .bind(code,message,status,data.p1 ?? null,data.click?.creator_id ?? null,data.click?.prize_id ?? null,data.eventId ?? null,data.event ?? null,data.dedupeKey ?? null,JSON.stringify(data.normalized || {}),requestId).run();
  };
  try {
    const p1=rawFields.p1 ?? "", profitText=rawFields.profit ?? "", suppliedEvent=rawFields.event ?? "";
    const event=suppliedEvent.trim() ? suppliedEvent.trim().toLowerCase() : "redeem", eventId=rawFields.event_id || "";
    const unresolved=/^\{(?:p1|profit)\}$/i.test(p1) || /^\{(?:p1|profit)\}$/i.test(profitText);
    const profit=parseGoldenGooseUsdProfit(profitText);
    const click=p1 ? await db.prepare("SELECT click_id,creator_id,offer_key,mode,prize_id,status,payout_minor FROM gg_clicks WHERE click_id=? LIMIT 1").bind(p1).first<GoldenGooseClick>() : null;
    const normalized={p1:p1 || null,profit:profitText || null,event:suppliedEvent || null,effectiveEvent:event,event_id:eventId || null,profit_currency_alfa:rawFields.profit_currency_alfa || null,profitUsd:profit,clickMatched:Boolean(click),offerKey:click?.offer_key || null};
    if(unresolved){await finish("unresolved_macro","Golden Goose sent an unresolved {p1} or {profit} macro. Check the campaign callback URL and macro substitution.","needs_review",{p1,event,eventId,click,normalized});return goldenGooseOk();}
    if(!p1 || !click){await finish(p1?"unmatched":"missing_click_id",p1?"The supplied p1 was recorded but does not match a stored XoraTV click.":"The callback did not include p1.",p1?"unmatched":"needs_review",{p1,event,eventId,normalized});return goldenGooseOk();}
    const dedupeKey=eventId ? "gg:"+eventId : "gg-no-id:"+await goldenGooseHash([p1,event,profitText].join("\u0000"));
    try{await db.prepare("UPDATE gg_postback_inbox SET dedupe_key=? WHERE request_id=?").bind(dedupeKey,requestId).run();}
    catch{await finish("duplicate","This callback was already received. No additional commission was created.","duplicate",{p1,event,eventId,click,normalized});return goldenGooseOk();}
    if(event==="subs"){await finish("subscription_pending","Golden Goose reported a lead. It is pending confirmation; no commission was credited.","pending",{p1,event,eventId,click,dedupeKey,normalized});return goldenGooseOk();}
    if(event==="unsubs"){await finish("subscription_cancelled","Golden Goose reported a cancellation. No new commission was credited.","cancelled",{p1,event,eventId,click,dedupeKey,normalized});return goldenGooseOk();}
    if(!["redeem","rebill","approved"].includes(event)){await finish("unknown_event","Unrecognised Golden Goose event: "+event+". The raw value was retained for review.","needs_review",{p1,event,eventId,click,dedupeKey,normalized});return goldenGooseOk();}
    if(profit===null){await finish("missing_or_invalid_profit","The click matched, but profit was missing or non-numeric. No commission was credited.","needs_review",{p1,event,eventId,click,dedupeKey,normalized});return goldenGooseOk();}
    const payoutMinor=Math.round(profit*100);
    const commissionRecord=await upsertGoldenGooseCommission({clickId:click.click_id,creatorId:click.creator_id,offerKey:click.offer_key,amountMinor:Math.round(payoutMinor*0.25),smokeTest:env.XORATV_SMOKE_TEST==="1"});
    await db.prepare("UPDATE gg_clicks SET status='converted',converted_at=COALESCE(converted_at,CURRENT_TIMESTAMP),payout_minor=?,currency='USD' WHERE click_id=?").bind(payoutMinor,click.click_id).run();
    await finish("conversion_recorded","Golden Goose confirmed a sale. USD profit and the creator's 25% commission were recorded.","converted",{p1,event,eventId,click,dedupeKey,normalized:{...normalized,payoutMinor,creatorCommissionMinor:Math.round(Number(commissionRecord.amount || 0)*100),currency:"USD"}});
    return goldenGooseOk();
  } catch(error) {
    const message=error instanceof Error ? error.message : "Postback processing failed.";
    try{await db.prepare("UPDATE gg_postback_inbox SET diagnostic_code='processing_error',diagnostic_message=?,processing_status='needs_review',response_status=200,response_text='OK' WHERE request_id=?").bind(message.slice(0,500),requestId).run();}catch{/* receipt already exists */}
    return goldenGooseOk();
  }
}

export async function handleGoldenGooseRoute(request: Request, url: URL, rawEnv: Record<string, unknown>): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith("/api/gg/") && path !== "/api/webhooks/goldengoose" && !path.startsWith("/gg/")) return null;
  const env = rawEnv as GoldenGooseEnv;
  const db = env.XORATV_XSERIES_DB;
  if (!db) return json({ ok: false, error: "Golden Goose tracking database is unavailable." }, 503);
  if (path === "/api/gg/postback" || path === "/gg/postback" || path === "/api/webhooks/goldengoose") {
    if (request.method !== "GET" && request.method !== "POST") return new Response("OK", { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    return receiveGoldenGoosePostback(request, url, db, env);
  }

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
      const rows = await db.prepare("SELECT offer_key, title, campaign_code, is_active, deleted_at, created_at, updated_at FROM gg_offers WHERE offer_key <> 'golden-goose-test-offer' ORDER BY created_at DESC")
        .all<{ offer_key: string; title: string; campaign_code: string; is_active: number; deleted_at: string | null; created_at: string; updated_at: string }>();
      return json({ ok: true, offers: rows.results.map((row) => ({
        offerKey: row.offer_key, title: row.title, campaignCode: row.campaign_code,
        active: row.is_active === 1 && !row.deleted_at, deletedAt: row.deleted_at,
        createdAt: row.created_at, updatedAt: row.updated_at,
      })) });
    }


    if (path === "/api/gg/admin/offers" && request.method === "POST") {
      if (!verifyAdminSession(request).valid) return json({ ok: false, error: "Admin access is required." }, 401);
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      const offerKey = clean(body.offerKey, 80).toLowerCase();
      const title = clean(body.title, 120);
      const campaignCode = clean(body.campaignCode, 64);
      if (offerKey === "golden-goose-test-offer" || !/^[a-z0-9][a-z0-9-]{2,79}$/.test(offerKey) || !title || !/^[a-f0-9]{8,64}$/i.test(campaignCode)) {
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

    if ((path.startsWith("/gg/direct/") || path.startsWith("/gg/share-page/")) && request.method === "GET") {
      const direct = path.startsWith("/gg/direct/");
      const prefix = direct ? "/gg/direct/" : "/gg/share-page/";
      const shareId = clean(path.slice(prefix.length), 64).toLowerCase();
      if (!/^[a-f0-9]{32}$/.test(shareId)) return new Response("Promotion link not found.", { status: 404, headers: { "Cache-Control": "no-store" } });
      const share = await db.prepare("SELECT click_id, creator_id, offer_key, prize_id, campaign_id, link_revoked_at FROM gg_clicks WHERE click_id = ? AND is_share_seed = 1 LIMIT 1")
        .bind(shareId).first<{ click_id: string; creator_id: string; offer_key: string; prize_id: string | null; campaign_id: string | null; link_revoked_at: string | null }>();
      if (!share) return new Response("Promotion link not found.", { status: 404, headers: { "Cache-Control": "no-store" } });
      if (share.link_revoked_at || !share.prize_id || !share.campaign_id) {
        return new Response("This creator promotion link is no longer available.", { status: 410, headers: { "Cache-Control": "no-store" } });
      }
      const activeOffer = await db.prepare("SELECT offer_key FROM gg_offers WHERE offer_key = ? AND is_active = 1 AND deleted_at IS NULL LIMIT 1")
        .bind(share.offer_key).first<{ offer_key: string }>();
      if (!activeOffer) return new Response("This creator promotion is no longer active.", { status: 410, headers: { "Cache-Control": "no-store" } });

      // A shared URL is a reusable entry point, not a click ID. Mint and persist
      // a fresh click ID on every visit so each visitor receives independent p1.
      const clickId = newClickId();
      await db.prepare("INSERT INTO gg_clicks (click_id, creator_id, offer_key, status, mode, prize_id, campaign_id, is_share_seed, currency) VALUES (?, ?, ?, 'clicked', 'live', ?, ?, 0, 'USD')")
        .bind(clickId, share.creator_id, share.offer_key, share.prize_id, share.campaign_id).run();
      const offerUrl = new URL("https://" + goldenGooseHost(share.campaign_id) + "/cl/" + encodeURIComponent(share.campaign_id));
      offerUrl.searchParams.set("force_https", "1");
      offerUrl.searchParams.set("p1", clickId);
      offerUrl.searchParams.set("p2", share.prize_id);
      if (direct) {
        return new Response(null, { status: 302, headers: {
          "Location": offerUrl.toString(),
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "Referrer-Policy": "strict-origin-when-cross-origin",
        }});
      }
      const handoffUrl = new URL("/gg/go/" + clickId, url.origin);
      handoffUrl.searchParams.set("p1", clickId);
      handoffUrl.searchParams.set("p2", share.prize_id);
      return new Response(null, { status: 302, headers: {
        "Location": handoffUrl.toString(),
        "Cache-Control": "no-store, no-cache, must-revalidate",
        "Referrer-Policy": "strict-origin-when-cross-origin",
      }});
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
      const offer = await db.prepare("SELECT offer_key, campaign_code FROM gg_offers WHERE offer_key = ? AND is_active = 1 AND deleted_at IS NULL")
        .bind(offerKey).first<{ offer_key: string; campaign_code: string }>();
      if (!offer) return json({ ok: false, error: "This Golden Goose offer is not active." }, 404);
      const campaignId = clean(offer.campaign_code, 100);
      if (!/^[A-Za-z0-9_-]{4,100}$/.test(campaignId)) {
        return json({ ok: false, error: "This offer has an invalid Golden Goose campaign ID." }, 409);
      }
      // Store a reusable share token. Each visit to either share URL mints its
      // own click row and partner p1; the token itself is never sent as p1.
      const shareId = newClickId();
      await db.prepare("INSERT INTO gg_clicks (click_id, creator_id, offer_key, status, mode, prize_id, campaign_id, is_share_seed, currency) VALUES (?, ?, ?, 'share_link', 'live', ?, ?, 1, 'USD')")
        .bind(shareId, creatorId, offer.offer_key, offer.offer_key, campaignId).run();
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
        SUM(CASE WHEN status = 'converted' THEN 1 ELSE 0 END) AS conversions,
        SUM(CASE WHEN status = 'converted' AND currency = 'USD' THEN COALESCE(payout_minor, 0) ELSE 0 END) AS verified_payout_minor,
        SUM(CASE WHEN status = 'converted' AND currency = 'USD' THEN ROUND(COALESCE(payout_minor, 0) * 0.25) ELSE 0 END) AS creator_commission_minor
        FROM gg_clicks WHERE creator_id = ? AND is_share_seed = 0`).bind(creatorId)
        .first<{ clicks: number; conversions: number | null; verified_payout_minor: number | null; creator_commission_minor: number | null }>();
      const recent = await db.prepare("SELECT click_id, offer_key, status, mode, created_at, converted_at, link_revoked_at, campaign_id, is_share_seed FROM gg_clicks WHERE creator_id = ? AND creator_hidden_at IS NULL ORDER BY created_at DESC LIMIT 30")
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
          eventType: row.event_type, offerId: row.prize_id,
          partnerEventId: row.partner_event_id, unknownParameters, rawFields, normalizedFields,
          rawBodyTruncated: row.raw_body_truncated === 1,
        };
      });
      return json({ ok: true, stats: {
        clicks: summary?.clicks || 0, verifiedConversions: summary?.conversions || 0,
        verifiedPayoutMinor: summary?.verified_payout_minor || 0,
        creatorCommissionPercent: 25, payableCommissionMinor: summary?.creator_commission_minor || 0,
      }, recent: recent.results, postbackDiagnostics: postbackHistory,
      callbackInboxSummary: { received: callbackInboxSummary?.received || 0, needsReview: callbackInboxSummary?.needs_review || 0 } });
    }

    return null;
  } catch (error) {
    return json({ ok: false, error: error instanceof Error ? error.message : "Golden Goose request failed." }, 500);
  }
}
