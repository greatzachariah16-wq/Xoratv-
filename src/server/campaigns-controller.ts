import { createHash } from "node:crypto";
import { verifyAdminSession } from "./admin-auth";
import {
  getAllCampaigns,
  getActiveCampaigns,
  getCampaignById,
  createCampaign,
  updateCampaign,
  deleteCampaign,
  recordImpression,
  recordClick,
  computeCampaignAnalytics,
} from "./campaigns-service";
import type { Campaign, CampaignPlacement, CampaignStatus } from "../lib/campaigns/types";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With",
  "Content-Type": "application/json",
};

const jsonReply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: CORS_HEADERS });

export async function handleCampaignsRoute(request: Request, url: URL): Promise<Response | null> {
  const pathname = url.pathname;

  // Handle CORS preflight
  if (
    request.method === "OPTIONS" &&
    (pathname.startsWith("/api/campaigns") || pathname.startsWith("/api/admin/campaigns"))
  ) {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  // ==============================================================
  // 1. PUBLIC CLIENT ENDPOINTS
  // ==============================================================

  // GET /api/campaigns (filtered by ?placement=...)
  if (pathname === "/api/campaigns" && request.method === "GET") {
    try {
      const placement = url.searchParams.get("placement") || undefined;
      const campaigns = await getActiveCampaigns(placement);
      return jsonReply({
        ok: true,
        campaigns,
        count: campaigns.length,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Error fetching campaigns";
      return jsonReply({ ok: false, error: msg }, 500);
    }
  }

  // POST /api/campaigns/impression
  if (pathname === "/api/campaigns/impression" && request.method ==...[truncated]