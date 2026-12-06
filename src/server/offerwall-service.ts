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
  return `xora_${crypto.createHa...[truncated]