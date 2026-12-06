import crypto from "node:crypto";
import * as cheerio from "cheerio";
import type { Element } from "domhandler";
import { queryRtdb } from "./xseries-service-account";

const DEFAULT_POINTS_PER_USD = 100;
const DEFAULT_POINTS_NGN_VALUE = 0.1;
const MAX_DATA_POINTS_DISCOUNT_PERCENT = 50;
const CREATOR_SHARE_PERCENT = 35;
const MIN_CREATOR_CONVERSIONS = 200;
const ATTRIBUTION_DAYS = 30;

export type CpaOffer = {
  id: string;
  title: string;
  description: string;
  payout: number;
  points: number;
  imageUrl: string | null;
  offerUrl: string;
  offerType: string | null;
  raw: Record<string, unknown>;
};

export type CpaUserAccount = {
  userId: string;
  trackingId: string;
  points: number;
  lifetimeEarned: number;
  lifetimeRedeemed: number;
  updatedAt: string;
};

function id(prefix: string) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(5).toString("hex")}`;
}

function pointsPerUsd() {
  const configured = Number(process.env.XORA_CPA_POINTS_PER_USD || DEFAULT_POINTS_PER_USD);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_POINTS_PER_USD;
}

function cpaUserPath(userId: string) {
  return `commerce/cpaUsers/${userId}`;
}
function trackingPath(trackingId: string) {
  return `commerce/cpaTracking/${trackingId}`;
}
function conversionPath(conversionId: string) {
  return `commerce/cpaConversions/${conversionId}`;
}
function creatorStatsPath(creatorId: string) {
  return `commerce/cpaCreatorStats/${creatorId}`;
}
function offerPromotionPath(token: string) {
  return `commerce/promotionLinks/${token}`;
}

function normalizeXmlText(value: unknown) {
  return String(value ?? "")
    .replace(/<!\[CDATA\[|\]\]>/g, "")
    .trim();
}

function field(node: cheerio.Cheerio<Element>, names: string[]) {
  for (const name of names) {
    const value = node.find(name).first().text();
    if (value.trim()) return normalizeXmlText(value);
  }
  return "";
}

function createTrackingId(userId: string) {
  return `xora_${crypto.createHash("sha256").update(userId).digest("hex").slice(0, 28)}`;
}

async function getOrCreateCpaUser(userId: string): Promise<CpaUserAccount> {
  const existing = (await queryRtdb(cpaUserPath(userId))) as CpaUserAccount | null;
  if (existing?.trackingId) return existing;
  const now = new Date().toISOString();
  const record: CpaUserAccount = {
    userId,
    trackingId: createTrackingId(userId),
    points: Number(existing?.points || 0),
    lifetimeEarned: Number(existing?.lifetimeEarned || 0),
    lifetimeRedeemed: Number(existing?.lifetimeRedeemed || 0),
    updatedAt: now,
  };
  await queryRtdb(cpaUserPath(userId), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(record),
  });
  await queryRtdb(trackingPath(record.trackingId), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId, trackingId: record.trackingId, updatedAt: now }),
  });
  return record;
}

async function setCreatorAttribution(
  trackingId: string,
  creatorId: string,
  promotionToken: string,
) {
  const now = Date.now();
  await queryRtdb(trackingPath(trackingId), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      creatorId,
      promotionToken,
      attributedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ATTRIBUTION_DAYS * 86400000).toISOString(),
    }),
  });
}

async function getTrackingRecord(trackingId: string) {
  return (await queryRtdb(trackingPath(trackingId))) as {
    userId?: string;
    creatorId?: string | null;
    promotionToken?: string | null;
    expiresAt?: string | null;
  } | null;
}

function getFeedKey() {
  const userId = process.env.CPAGRIP_USER_ID?.trim();
  const key = process.env.CPAGRIP_RSS_KEY?.trim();
  if (!userId || !key)
    throw new Error("CPAGRIP_USER_ID and CPAGRIP_RSS_KEY are not configured on the server.");
  return { userId, key };
}

export async function getCpaOffers(params: {
  userId: string;
  ip?: string | null;
  userAgent?: string | null;
  promotionToken?: string | null;
  offerId?: string | null;
  limit?: number;
}) {
  const { userId: cpagripUserId, key } = getFeedKey();
  const account = await getOrCreateCpaUser(params.userId);

  const promo = String(params.promotionToken || "").trim();
  if (promo) {
    const link = (await queryRtdb(offerPromotionPath(promo))) as any;
    if (link?.service === "offer" && link.creatorId) {
      await setCreatorAttribution(account.trackingId, String(link.creatorId), promo);
    }
  }

  const feed = new URL("https://www.cpagrip.com/common/offer_feed_rss.php");
  feed.searchParams.set("user_id", cpagripUserId);
  feed.searchParams.set("key", key);
  feed.searchParams.set("tracking_id", account.trackingId);
  // The Offer Wall is a mobile-first XoraTV surface; ask CPAGrip for mobile-eligible inventory.
  feed.searchParams.set("showmobile", "1");
  if (params.ip) feed.searchParams.set("ip", params.ip);
  if (params.userAgent) feed.searchParams.set("ua", params.userAgent);
  feed.searchParams.set("limit", String(Math.min(50, Math.max(1, Number(params.limit || 20)))));

  const response = await fetch(feed, { signal: AbortSignal.timeout(15000) });
  const xml = await response.text();
  if (!response.ok) throw new Error(`CPAGrip offer feed failed (HTTP ${response.status}).`);

  const $ = cheerio.load(xml, { xmlMode: true });
  const offers: CpaOffer[] = [];
  $("offer").each((_, element) => {
    const node = $(element);
    const idValue = field(node, ["offer_id", "offerid", "id"]);
    const title = field(node, ["title", "name"]) || "Eligible offer";
    const payout =
      Number(field(node, ["payout", "amount", "commission"]).replace(/[$,]/g, "")) || 0;
    const offerUrl = field(node, ["offerlink", "offer_link", "url", "link"]);
    if (!idValue || !offerUrl) return;
    const imageUrl = field(node, ["offerphoto", "offer_photo", "image", "image_url"]) || null;
    const description = field(node, ["description", "desc"]);
    const offerType = field(node, ["offer_type", "type"]) || null;
    const points = Math.max(1, Math.round(payout * pointsPerUsd()));
    offers.push({
      id: idValue,
      title,
      description,
      payout,
      points,
      imageUrl,
      offerUrl,
      offerType,
      raw: { offerId: idValue, title, payout, offerUrl, imageUrl, description, offerType },
    });
  });

  const requestedOfferId = String(params.offerId || "").trim();
  return {
    trackingId: account.trackingId,
    points: account.points,
    offers: requestedOfferId ? offers.filter((offer) => offer.id === requestedOfferId) : offers,
    fetchedAt: new Date().toISOString(),
    pointsPerUsd: pointsPerUsd(),
  };
}

export async function recordCpaClick(params: {
  userId: string;
  trackingId: string;
  offerId: string;
  offerTitle?: string | null;
  promotionToken?: string | null;
}) {
  const account = await getOrCreateCpaUser(params.userId);
  if (account.trackingId !== params.trackingId) throw new Error("Invalid offer tracking session.");
  const tracking = await getTrackingRecord(params.trackingId);
  const clickId = id("cpa_click");
  const record = {
    id: clickId,
    userId: params.userId,
    trackingId: params.trackingId,
    offerId: String(params.offerId),
    offerTitle: String(params.offerTitle || ""),
    creatorId: tracking?.creatorId || null,
    promotionToken: tracking?.promotionToken || params.promotionToken || null,
    createdAt: new Date().toISOString(),
  };
  await queryRtdb(`commerce/cpaClicks/${clickId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(record),
  });
  return record;
}

export function pointsNgnValue() {
  const configured = Number(process.env.XORA_POINTS_NGN_VALUE || DEFAULT_POINTS_NGN_VALUE);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_POINTS_NGN_VALUE;
}

export function calculateDataPurchaseQuote(params: {
  points: number;
  price: number;
  usePoints?: boolean;
}) {
  const price = Math.max(0, Number(params.price) || 0);
  const walletPoints = Math.max(0, Math.floor(Number(params.points) || 0));
  const enabled = params.usePoints === true;
  const pointsDiscount = enabled
    ? calculateDataPointsDiscount({ points: walletPoints, price })
    : {
        discount: 0,
        pointsToRedeem: 0,
        maxDiscount: Math.round(price * (MAX_DATA_POINTS_DISCOUNT_PERCENT / 100) * 100) / 100,
        pointsNgnValue: pointsNgnValue(),
      };
  return {
    originalPrice: Math.round(price * 100) / 100,
    points: walletPoints,
    usePoints: enabled,
    pointsDiscount: pointsDiscount.discount,
    pointsToRedeem: pointsDiscount.pointsToRedeem,
    maxDiscount: pointsDiscount.maxDiscount,
    pointsNgnValue: pointsDiscount.pointsNgnValue,
    finalPrice: Math.max(0, Math.round((price - pointsDiscount.discount) * 100) / 100),
  };
}

export function calculateDataPointsDiscount(params: { points: number; price: number }) {
  const price = Math.max(0, Number(params.price) || 0);
  const points = Math.max(0, Math.floor(Number(params.points) || 0));
  const maxDiscount = Math.round(price * (MAX_DATA_POINTS_DISCOUNT_PERCENT / 100) * 100) / 100;
  const requestedValue = Math.round(points * pointsNgnValue() * 100) / 100;
  const discount = Math.min(maxDiscount, requestedValue);
  const pointsToRedeem = Math.min(points, Math.ceil(discount / pointsNgnValue()));
  return {
    discount: Math.round(discount * 100) / 100,
    pointsToRedeem,
    maxDiscount,
    pointsNgnValue: pointsNgnValue(),
  };
}

export async function redeemCpaPoints(params: {
  userId: string;
  points: number;
  reference: string;
  purpose: "data_discount" | "course_unlock";
  description: string;
}) {
  const requested = Math.max(0, Math.floor(Number(params.points) || 0));
  if (!requested)
    return { points: 0, remainingPoints: (await getOrCreateCpaUser(params.userId)).points };
  const redemptionPath = `commerce/cpaPointRedemptions/${params.reference}`;
  const existing = (await queryRtdb(redemptionPath)) as any;
  if (existing?.userId === params.userId && existing?.status === "redeemed") {
    return {
      points: Number(existing.points || 0),
      remainingPoints: Number(existing.remainingPoints || 0),
      duplicate: true,
    };
  }

  const { getCleanDbUrl, getFirebaseAccessToken } = await import("./xseries-service-account");
  const base = getCleanDbUrl();
  const token = await getFirebaseAccessToken();
  if (!base || !token) throw new Error("Secure Xora Points updates are unavailable right now.");
  const target = `${base}/commerce/cpaUsers/${encodeURIComponent(params.userId)}.json`;
  const redemptionKey = crypto.createHash("sha256").update(params.reference).digest("hex");
  let result: { points: number; remainingPoints: number; duplicate?: boolean } | null = null;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const read = await fetch(`${target}?access_token=${encodeURIComponent(token)}`, {
      headers: { "X-Firebase-ETag": "true" },
      signal: AbortSignal.timeout(12000),
    });
    if (!read.ok) throw new Error(`Unable to read Xora Points (HTTP ${read.status}).`);
    const raw = (await read.json().catch(() => null)) as any;
    const etag = read.headers.get("etag");
    const account =
      raw && typeof raw === "object" ? raw : ((await getOrCreateCpaUser(params.userId)) as any);
    const prior = account.pointRedemptions?.[redemptionKey];
    if (prior?.status === "redeemed") {
      result = {
        points: Number(prior.points || requested),
        remainingPoints: Number(account.points || 0),
        duplicate: true,
      };
      break;
    }
    if (
      ["processing", "provider_pending"].includes(String(account.dataRewardClaim?.status || ""))
    ) {
      throw new Error(
        "Your data reward is still being confirmed. Wait for its delivery update before spending Xora Points.",
      );
    }
    const balance = Math.max(0, Math.floor(Number(account.points || 0)));
    if (balance < requested) throw new Error("Insufficient Xora Points.");
    const now = new Date().toISOString();
    const remainingPoints = balance - requested;
    const redemption = {
      id: params.reference,
      userId: params.userId,
      points: requested,
      purpose: params.purpose,
      description: params.description,
      status: "redeemed",
      createdAt: now,
      remainingPoints,
    };
    const updated = {
      ...account,
      points: remainingPoints,
      lifetimeRedeemed: Number(account.lifetimeRedeemed || 0) + requested,
      pointRedemptions: {
        ...(account.pointRedemptions || {}),
        [redemptionKey]: redemption,
      },
      updatedAt: now,
    };
    const write = await fetch(`${target}?access_token=${encodeURIComponent(token)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "if-match": etag || "null_etag" },
      body: JSON.stringify(updated),
      signal: AbortSignal.timeout(12000),
    });
    if (write.ok) {
      result = { points: requested, remainingPoints, duplicate: false };
      break;
    }
    if (write.status !== 412)
      throw new Error(`Unable to update Xora Points (HTTP ${write.status}).`);
  }

  if (!result) throw new Error("Xora Points changed repeatedly. Please retry the redemption.");
  if (!result.duplicate) {
    await queryRtdb(redemptionPath, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: params.reference,
        userId: params.userId,
        points: requested,
        purpose: params.purpose,
        description: params.description,
        status: "redeemed",
        createdAt: new Date().toISOString(),
        remainingPoints: result.remainingPoints,
      }),
    });
  }
  return result;
}

export async function refundCpaPoints(params: {
  userId: string;
  points: number;
  reference: string;
  description: string;
}) {
  const requested = Math.max(0, Math.floor(Number(params.points) || 0));
  if (!requested) return { points: 0 };
  const refundId = `refund_${params.reference}`;
  const refundPath = `commerce/cpaPointRedemptions/${refundId}`;
  const existing = (await queryRtdb(refundPath)) as any;
  if (existing?.userId === params.userId && existing?.status === "refunded") {
    return { points: 0, duplicate: true, remainingPoints: Number(existing.remainingPoints || 0) };
  }

  const { getCleanDbUrl, getFirebaseAccessToken } = await import("./xseries-service-account");
  const base = getCleanDbUrl();
  const token = await getFirebaseAccessToken();
  if (!base || !token) throw new Error("Secure Xora Points updates are unavailable right now.");
  const target = `${base}/commerce/cpaUsers/${encodeURIComponent(params.userId)}.json`;
  const refundKey = crypto.createHash("sha256").update(refundId).digest("hex");
  let result: { points: number; remainingPoints: number; duplicate?: boolean } | null = null;
  const now = new Date().toISOString();

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const read = await fetch(`${target}?access_token=${encodeURIComponent(token)}`, {
      headers: { "X-Firebase-ETag": "true" },
      signal: AbortSignal.timeout(12000),
    });
    if (!read.ok) throw new Error(`Unable to read Xora Points (HTTP ${read.status}).`);
    const raw = (await read.json().catch(() => null)) as any;
    const etag = read.headers.get("etag");
    const account =
      raw && typeof raw === "object" ? raw : ((await getOrCreateCpaUser(params.userId)) as any);
    const prior = account.pointRefunds?.[refundKey];
    if (prior?.status === "refunded") {
      result = { points: 0, remainingPoints: Number(account.points || 0), duplicate: true };
      break;
    }
    const remainingPoints = Number(account.points || 0) + requested;
    const updated = {
      ...account,
      points: remainingPoints,
      lifetimeRedeemed: Math.max(0, Number(account.lifetimeRedeemed || 0) - requested),
      pointRefunds: {
        ...(account.pointRefunds || {}),
        [refundKey]: {
          id: refundId,
          points: requested,
          status: "refunded",
          createdAt: now,
          remainingPoints,
        },
      },
      updatedAt: now,
    };
    const write = await fetch(`${target}?access_token=${encodeURIComponent(token)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "if-match": etag || "null_etag" },
      body: JSON.stringify(updated),
      signal: AbortSignal.timeout(12000),
    });
    if (write.ok) {
      result = { points: requested, remainingPoints, duplicate: false };
      break;
    }
    if (write.status !== 412)
      throw new Error(`Unable to update Xora Points (HTTP ${write.status}).`);
  }

  if (!result) throw new Error("Xora Points changed repeatedly. Please retry the refund.");
  if (!existing || !existing.userId) {
    await queryRtdb(refundPath, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: refundId,
        userId: params.userId,
        points: requested,
        purpose: "refund",
        status: "refunded",
        description: params.description,
        createdAt: now,
        remainingPoints: result.remainingPoints,
      }),
    });
  }
  return result;
}

/**
 * Credits CPX-earned Xora Points using a stable provider transaction reference.
 * The reference record is checked before changing the balance so provider retries
 * do not normally award points twice. This uses the existing RTDB conventions.
 */
export async function creditCpaPoints(params: {
  userId: string;
  points: number;
  reference: string;
  description: string;
  action?: "credit" | "reverse";
}) {
  const points = Math.max(0, Math.floor(Number(params.points) || 0));
  if (!params.userId || !params.reference || points <= 0) {
    if (points === 0) return { points: 0, duplicate: false };
    throw new Error("Invalid CPX points credit.");
  }
  // Store the idempotency marker and points mutation in the same Firebase
  // ETag-conditional write so simultaneous CPX retries cannot double-credit.
  const { getCleanDbUrl, getFirebaseAccessToken } = await import("./xseries-service-account");
  const base = getCleanDbUrl();
  const token = await getFirebaseAccessToken();
  if (!base || !token) throw new Error("Firebase conditional writes are unavailable.");
  const action = params.action || "credit";
  const key = crypto.createHash("sha256").update(params.reference).digest("hex");
  const target = `${base}/commerce/cpaUsers/${encodeURIComponent(params.userId)}.json`;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const read = await fetch(`${target}?access_token=${encodeURIComponent(token)}`, {
      headers: { "X-Firebase-ETag": "true" },
      signal: AbortSignal.timeout(12000),
    });
    if (!read.ok) throw new Error(`Unable to read CPA points (HTTP ${read.status}).`);
    const raw = (await read.json().catch(() => null)) as any;
    const etag = read.headers.get("etag");
    const account = raw?.trackingId ? raw : ((await getOrCreateCpaUser(params.userId)) as any);
    const credits = { ...(account.cpxCredits || {}) };
    const prior = credits[key];
    if (prior?.status === (action === "credit" ? "credited" : "reversed")) {
      return {
        points: Number(prior.points || points),
        duplicate: true,
        remainingPoints: Number(account.points || 0),
      };
    }
    if (action === "reverse" && !prior) {
      // A reversal arriving before a completion is remembered; a later completion is blocked.
      credits[key] = {
        reference: params.reference,
        points,
        status: "reversed",
        updatedAt: new Date().toISOString(),
      };
      const write = await fetch(`${target}?access_token=${encodeURIComponent(token)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "if-match": etag || "null_etag" },
        body: JSON.stringify({
          ...account,
          cpxCredits: credits,
          updatedAt: new Date().toISOString(),
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (write.ok)
        return {
          points,
          duplicate: false,
          reversed: true,
          remainingPoints: Number(account.points || 0),
        };
      if (write.status !== 412)
        throw new Error(`Unable to record points reversal (HTTP ${write.status}).`);
      continue;
    }
    if (action === "credit" && prior?.status === "reversed")
      return { points, duplicate: true, reversed: true };
    const balance = Math.max(
      0,
      Number(account.points || 0) + (action === "credit" ? points : -points),
    );
    credits[key] = {
      reference: params.reference,
      points,
      status: action === "credit" ? "credited" : "reversed",
      description: params.description,
      updatedAt: new Date().toISOString(),
    };
    const updated = {
      ...account,
      points: balance,
      lifetimeEarned: Math.max(
        0,
        Number(account.lifetimeEarned || 0) + (action === "credit" ? points : 0),
      ),
      cpxCredits: credits,
      updatedAt: new Date().toISOString(),
    };
    const write = await fetch(`${target}?access_token=${encodeURIComponent(token)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "if-match": etag || "null_etag" },
      body: JSON.stringify(updated),
      signal: AbortSignal.timeout(12000),
    });
    if (write.ok)
      return { points, duplicate: false, remainingPoints: balance, reversed: action === "reverse" };
    if (write.status !== 412)
      throw new Error(`Unable to update CPA points (HTTP ${write.status}).`);
  }
  throw new Error("CPA points changed during CPX processing; retry the postback.");
}
export async function getCpaWallet(userId: string) {
  const account = await getOrCreateCpaUser(userId);
  return {
    points: account.points,
    lifetimeEarned: account.lifetimeEarned,
    lifetimeRedeemed: account.lifetimeRedeemed,
    pointsNgnValue: pointsNgnValue(),
    maxDataDiscountPercent: MAX_DATA_POINTS_DISCOUNT_PERCENT,
  };
}

export async function handleCpaPostback(request: Request) {
  // CPAGrip postbacks no longer require a shared password.
  // Keep payload validation, tracking lookup, and duplicate-conversion protection below.

  const contentType = request.headers.get("content-type") || "";
  let payload: Record<string, string> = {};
  if (contentType.includes("application/json")) {
    payload = (await request.json().catch(() => ({}))) as Record<string, string>;
  } else {
    payload = Object.fromEntries(new URLSearchParams(await request.text()).entries());
  }

  const payout = Number(String(payload.payout || "0").replace(/[$,]/g, ""));
  const offerId = String(payload.offer_id || "").trim();
  const trackingId = String(payload.tracking_id || "").trim();
  if (!offerId || !trackingId || !Number.isFinite(payout) || payout <= 0) {
    return {
      ok: false as const,
      status: 400,
      error: "Postback requires offer_id, tracking_id and a positive payout.",
    };
  }

  const conversionId = crypto
    .createHash("sha256")
    .update(`cpagrip|${offerId}|${trackingId}|${payout.toFixed(4)}`)
    .digest("hex");
  if (await queryRtdb(conversionPath(conversionId)))
    return { ok: true as const, status: 200, duplicate: true, conversionId };

  const tracking = await getTrackingRecord(trackingId);
  const userId = String(tracking?.userId || "").trim();

  // Admin diagnostics validate the CPAGrip payload/tracking path
  // without awarding points or creating a payable conversion.
  if (String(payload.test || "") === "1") {
    const testId = id("cpa_webhook_test");
    const diagnostic = {
      id: testId,
      status: userId ? "passed" : "unmatched_tracking",
      trackingId,
      offerId,
      payout,
      matchedUserId: userId || null,
      receivedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    };
    await queryRtdb(`commerce/cpaWebhookTests/${testId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(diagnostic),
    });
    return { ok: true as const, status: 200, test: true, diagnostic };
  }
  if (!userId) {
    await queryRtdb(conversionPath(conversionId), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: conversionId,
        status: "unmatched",
        offerId,
        trackingId,
        payout,
        payload,
        receivedAt: new Date().toISOString(),
      }),
    });
    return { ok: true as const, status: 200, conversionId, matched: false };
  }

  const points = Math.max(1, Math.round(payout * pointsPerUsd()));
  const creatorId =
    tracking?.expiresAt && new Date(tracking.expiresAt).getTime() > Date.now()
      ? tracking.creatorId || null
      : null;
  const creatorCommission = creatorId
    ? Math.round(payout * (CREATOR_SHARE_PERCENT / 100) * 10000) / 10000
    : 0;
  const now = new Date().toISOString();

  const conversion = {
    id: conversionId,
    userId,
    trackingId,
    creatorId,
    promotionToken: tracking?.promotionToken || null,
    offerId,
    payout,
    points,
    creatorCommission,
    creatorSharePercent: CREATOR_SHARE_PERCENT,
    status: "approved",
    settlementStatus: "pending",
    receivedAt: now,
    settledAt: null,
    paidAt: null,
    payload,
  };

  await queryRtdb(conversionPath(conversionId), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(conversion),
  });

  await creditCpaPoints({
    userId,
    points,
    reference: conversionId,
    description: `CPAGrip offer completion: ${offerId}`,
  });

  if (creatorId) {
    const current = ((await queryRtdb(creatorStatsPath(creatorId))) as any) || {};
    await queryRtdb(creatorStatsPath(creatorId), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        creatorId,
        approvedConversions: Number(current.approvedConversions || 0) + 1,
        pendingCommission: Number(current.pendingCommission || 0) + creatorCommission,
        payableCommission: Number(current.payableCommission || 0),
        paidCommission: Number(current.paidCommission || 0),
        minConversions: MIN_CREATOR_CONVERSIONS,
        updatedAt: now,
      }),
    });
  }

  return {
    ok: true as const,
    status: 200,
    duplicate: false,
    conversionId,
    userId,
    points,
    creatorId,
    creatorCommission,
  };
}

export async function getAdminCpaOverview() {
  const [conversionsRaw, usersRaw, clicksRaw, creatorStatsRaw, testsRaw] = await Promise.all([
    queryRtdb("commerce/cpaConversions"),
    queryRtdb("commerce/cpaUsers"),
    queryRtdb("commerce/cpaClicks"),
    queryRtdb("commerce/cpaCreatorStats"),
    queryRtdb("commerce/cpaWebhookTests"),
  ]);
  const conversions = Object.values((conversionsRaw || {}) as Record<string, any>);
  const users = Object.values((usersRaw || {}) as Record<string, any>);
  const clicks = Object.values((clicksRaw || {}) as Record<string, any>);
  const creatorStats = Object.values((creatorStatsRaw || {}) as Record<string, any>);
  const tests = Object.values((testsRaw || {}) as Record<string, any>)
    .sort((a: any, b: any) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .slice(0, 10);

  const approved = conversions.filter((c: any) => c?.status === "approved");
  const settled = conversions.filter((c: any) => c?.settlementStatus === "settled");
  const pendingSettlement = conversions.filter(
    (c: any) => c?.status === "approved" && c?.settlementStatus === "pending",
  );
  const totalPayout = conversions.reduce((sum, c: any) => sum + Number(c?.payout || 0), 0);
  const totalPoints = conversions.reduce((sum, c: any) => sum + Number(c?.points || 0), 0);
  const totalCreatorCommission = conversions.reduce(
    (sum, c: any) => sum + Number(c?.creatorCommission || 0),
    0,
  );
  const lastConversion =
    [...conversions].sort((a: any, b: any) =>
      String(b.receivedAt || "").localeCompare(String(a.receivedAt || "")),
    )[0] || null;

  return {
    configured: {
      feed: Boolean(process.env.CPAGRIP_USER_ID?.trim() && process.env.CPAGRIP_RSS_KEY?.trim()),
      postbackPasswordRequired: false,
      endpoint: "/api/webhooks/cpagrip",
    },
    totals: {
      users: users.length,
      clicks: clicks.length,
      conversions: conversions.length,
      approvedConversions: approved.length,
      settledConversions: settled.length,
      pendingSettlement: pendingSettlement.length,
      totalPayout,
      totalPoints,
      totalCreatorCommission,
      creators: creatorStats.length,
    },
    lastConversion,
    recentConversions: conversions
      .sort((a: any, b: any) =>
        String(b.receivedAt || "").localeCompare(String(a.receivedAt || "")),
      )
      .slice(0, 25),
    creatorStats: creatorStats.sort(
      (a: any, b: any) => Number(b.approvedConversions || 0) - Number(a.approvedConversions || 0),
    ),
    webhookTests: tests,
  };
}

export async function runCpaPostbackSelfTest(params: {
  trackingId?: string;
  offerId?: string;
  payout?: number;
}) {
  const testAccount = await getOrCreateCpaUser("__admin_cpa_postback_test__");
  const trackingId = String(params.trackingId || testAccount.trackingId).trim();
  const offerId = String(params.offerId || "xora_test_offer").trim();
  const payout = Number(params.payout || 1);
  if (!Number.isFinite(payout) || payout <= 0) throw new Error("Test payout must be positive.");
  const testPayload = new URLSearchParams({
    payout: payout.toFixed(2),
    offer_id: offerId,
    tracking_id: trackingId,
    test: "1",
  });
  const postbackBase =
    process.env.PREVIEW_ISOLATED === "true"
      ? process.env.RENDER_EXTERNAL_URL || "https://preview-y2b7.onrender.com"
      : "https://xoratv-x.onrender.com";
  const request = new Request(`${postbackBase}/api/webhooks/cpagrip`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: testPayload.toString(),
  });
  const result = await handleCpaPostback(request);
  return { ...result, endpoint: "/api/webhooks/cpagrip", simulated: true };
}

export async function createOfferPromotionLink(params: {
  creatorId: string;
  offerId?: string | null;
  offerTitle?: string | null;
}) {
  const creator = (await queryRtdb(`commerce/creators/${params.creatorId}`)) as any;
  if (!creator || creator.status !== "active") throw new Error("Creator account is not active.");
  const token = crypto.randomBytes(9).toString("base64url");
  const now = new Date().toISOString();
  const record = {
    token,
    creatorId: params.creatorId,
    service: "offer",
    offerId: params.offerId ? String(params.offerId) : null,
    label: String(params.offerTitle || "Xora Offer Wall"),
    targetPath:
      "/offers" + (params.offerId ? `?offer=${encodeURIComponent(String(params.offerId))}` : ""),
    clicks: 0,
    createdAt: now,
    updatedAt: now,
  };
  await queryRtdb(offerPromotionPath(token), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(record),
  });
  return record;
}

export async function settleCpaRevenue() {
  const raw = (await queryRtdb("commerce/cpaConversions")) as Record<string, any> | null;
  const conversions = Object.values(raw || {}).filter(
    (item: any) => item?.status === "approved" && item?.settlementStatus === "pending",
  );
  const settledAt = new Date().toISOString();
  const settledByCreator = new Map<string, number>();
  for (const conversion of conversions) {
    await queryRtdb(conversionPath(String(conversion.id)), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settlementStatus: "settled", settledAt }),
    });
    if (conversion.creatorId) {
      settledByCreator.set(
        String(conversion.creatorId),
        (settledByCreator.get(String(conversion.creatorId)) || 0) +
          Number(conversion.creatorCommission || 0),
      );
    }
  }

  const updatedCreators: string[] = [];
  for (const [creatorId, amount] of settledByCreator.entries()) {
    const current = ((await queryRtdb(creatorStatsPath(creatorId))) as any) || {};
    const settledCommission = Number(current.settledCommission || 0) + amount;
    const approvedConversions = Number(current.approvedConversions || 0);
    const paidCommission = Number(current.paidCommission || 0);
    const payableCommission =
      approvedConversions >= MIN_CREATOR_CONVERSIONS
        ? Math.max(0, settledCommission - paidCommission)
        : Number(current.payableCommission || 0);
    await queryRtdb(creatorStatsPath(creatorId), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settledCommission, payableCommission, updatedAt: settledAt }),
    });
    updatedCreators.push(creatorId);
  }
  return { settledConversions: conversions.length, updatedCreators, settledAt };
}

export async function markCpaCreatorPaid(creatorId: string) {
  const stats = ((await queryRtdb(creatorStatsPath(creatorId))) as any) || {};
  const approvedConversions = Number(stats.approvedConversions || 0);
  const payableCommission = Number(stats.payableCommission || 0);
  if (approvedConversions < MIN_CREATOR_CONVERSIONS)
    throw new Error(
      `Creator must have at least ${MIN_CREATOR_CONVERSIONS} approved conversions before payout.`,
    );
  if (payableCommission <= 0)
    throw new Error("There is no settled CPA commission available for this creator.");
  const now = new Date().toISOString();
  const raw = (await queryRtdb("commerce/cpaConversions")) as Record<string, any> | null;
  for (const conversion of Object.values(raw || {})) {
    if (
      conversion?.creatorId === creatorId &&
      conversion.settlementStatus === "settled" &&
      conversion.paidAt == null
    ) {
      await queryRtdb(conversionPath(String(conversion.id)), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paidAt: now, settlementStatus: "paid" }),
      });
    }
  }
  await queryRtdb(creatorStatsPath(creatorId), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      payableCommission: 0,
      paidCommission: Number(stats.paidCommission || 0) + payableCommission,
      updatedAt: now,
      lastPaidAt: now,
      lastPaidAmount: payableCommission,
    }),
  });
  return { creatorId, paidAmount: payableCommission, paidAt: now };
}

export async function getCreatorCpaDashboard(creatorId: string) {
  const stats = ((await queryRtdb(creatorStatsPath(creatorId))) as any) || {};
  const raw = (await queryRtdb("commerce/cpaConversions")) as Record<string, any> | null;
  const conversions = Object.values(raw || {}).filter((item: any) => item?.creatorId === creatorId);
  return {
    approvedConversions: Number(stats.approvedConversions || 0),
    pendingCommission: Number(stats.pendingCommission || 0),
    payableCommission: Number(stats.payableCommission || 0),
    settledCommission: Number(stats.settledCommission || 0),
    paidCommission: Number(stats.paidCommission || 0),
    minConversions: MIN_CREATOR_CONVERSIONS,
    payoutEligible:
      Number(stats.approvedConversions || 0) >= MIN_CREATOR_CONVERSIONS &&
      Number(stats.payableCommission || 0) > 0,
    conversions: conversions.slice(-50).reverse(),
  };
}
