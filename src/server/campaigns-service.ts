import crypto from "node:crypto";
import { queryRtdb, getLocalStore } from "./xseries-service-account";
import type {
  Campaign,
  CampaignPlacement,
  CampaignAnalytics,
  CampaignStatus,
} from "../lib/campaigns/types";

const CAMPAIGNS_RTDB_PATH = "campaigns";

/**
 * Fetch all campaigns from database.
 */
export async function getAllCampaigns(): Promise<Campaign[]> {
  const raw = (await queryRtdb(CAMPAIGNS_RTDB_PATH).catch(() => null)) as Record<
    string,
    Campaign
  > | null;

  const campaignMap = new Map<string, Campaign>();

  if (raw && typeof raw === "object") {
    for (const [id, c] of Object.entries(raw)) {
      if (c && typeof c === "object" && c.id) {
        campaignMap.set(c.id, c);
      }
    }
  } else {
    // Check in-memory store
    const store = getLocalStore();
    const prefix = `${CAMPAIGNS_RTDB_PATH}/`;
    for (const [k, v] of store.entries()) {
      if (k.startsWith(prefix) && v && typeof v === "object" && "id" in v) {
        const c = v as Campaign;
        campaignMap.set(c.id, c);
      }
    }
  }

  return Array.from(campaignMap.values()).sort(
    (a, b) =>
      (b.priority ?? 50) - (a.priority ?? 50) ||
      new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

/**
 * Fetch active campaigns filtered by placement for live display.
 */
export async function getActiveCampaigns(placement?: string): Promise<Campaign[]> {
  const all = await getAllCampaigns();
  const now = Date.now();

  return all.filter((c) => {
    if (c.status !== "active") return false;

    // Check date boundaries if set
    if (c.startDate) {
      const start = new Date(c.startDate).getTime();
      if (!isNaN(start) && start > now) return false;
    }
    if (c.endDate) {
      let end = new Date(c.endDate).getTime();
      if (!isNaN(end)) {
        // If endDate is YYYY-MM-DD without time, extend to end-of-day 23:59:59.999
        if (!c.endDate.includes("T")) {
          end += 86399999;
        }
        if (end < now) ...[truncated]