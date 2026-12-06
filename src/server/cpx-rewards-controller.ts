import crypto from "node:crypto";
import { getAuthenticatedUserId } from "./session-auth";
import { queryRtdb } from "./xseries-service-account";
import { updateCpaAccountWithEtag } from "./commerce-service";

const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With",
  "Content-Type": "application/json",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: HEADERS });
const SUPABASE_URL = (
  process.env.SUPABASE_URL || "https://ygifyoaraxtwixbyranq.supabase.co"
).replace(/\/$/, "");
const SUPABASE_KEY = (
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  ""
).trim();
const CASH_THRESHOLD_USD = 0.05;
const CASH_REWARD_NGN = 10;
const POINTS_PER_USD = Math.max(0, Number(process.env.XORA_CPA_POINTS_PER_USD || 100));
const LIVE_REWARDS_ENABLED = process.env.CPX_LIVE_REWARDS_ENABLED === "true";

function safeEqualHex(a: string, b: string) {
  if (!/^[a-f0-9]{32}$/i.test(a) || !/^[a-f0-9]{32}$/i.test(b)) return false;
  return crypto.timingSafeEqual(
    Buffer.from(a.toLowerCase(), "hex"),
    Buffer.from(b.toLowerCase(), "hex"),
  );
}

function getSecureHash() {
  return (process.env.CPX_SECURE_HASH || "").trim();
}

function getExpectedHash(transId: string, secret: string) {
  return crypto.createHash("md5").update(`${transId}-${secret}`).digest("hex");
}

async function supabaseRequest(
  table: string,
  query: string,
  method = "GET",
  body?: unknown,
  prefer?: string,
): Promise<any> {
  if (!SUPABASE_KEY)
    throw new Error("SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY is not configured.");
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${table}${query ? `?${query}` : ""}`, {
    method,
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      "Content-Type": "application/json",
      Accept:...[truncated]