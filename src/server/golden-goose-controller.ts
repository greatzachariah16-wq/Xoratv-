import { getAuthenticatedUserId } from "./session-auth";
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
}
interface GoldenGooseEnv {
  XORATV_XSERIES_DB?: D1Database;
  XORATV_SMOKE_TEST?: string;
}

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
const clean = (value: unknown, max = 120) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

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
  clickId: string;
  creatorId: string;
  offerKey: string;
  amountMinor: number | null;
  smokeTest?: boolean;
}) {
  const recordId = "golden_goose_" + params.clickId;
  const path = "commerce/commissions/" + recordId;
  const localStore = getLocalStore();
  const existing = (params.smokeTest ? localStore.get(path) : await q...[truncated]