import handler from "@tanstack/react-start/server-entry";
import { handleAdminRoute, validateSupabaseAdminToken } from "./server/admin-auth";
import { handleCampaignsRoute } from "./server/campaigns-controller";
import { handleCommerceRoute } from "./server/commerce-controller";
import { handleCpxRewardsRoute } from "./server/cpx-rewards-controller";
import { handleSurveyWalletRoute } from "./server/survey-wallet-controller";
import { handleTvCatalogueRoute } from "./server/tv-catalog-controller";
import { handleXtvSeriesRoute } from "./server/xtv-series-d1-controller";
import { handleGoldenGooseRoute } from "./server/golden-goose-controller";
import { releaseEligibleGoldenGooseEarnings } from "./server/golden-goose-earnings";
import { handleCreatorStudioRoute } from "./server/creator-studio-d1-controller";
import { executeYouTubeApiSearch } from "./integrations/providers/youtube";
import { CineproWakeCoordinator } from "./server/xseries-provider-manager";

type Env = Record<string, unknown>;

export default {
  async scheduled(_controller: unknown, env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
    const db = env.XORATV_XSERIES_DB as Parameters<typeof releaseEligibleGoldenGooseEarnings>[0] | undefined;
    if (!db) return;
    const configured = Number(env.GG_AUTO_RELEASE_AFTER_HOURS ?? 168);
    const afterHours = Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : 168;
    ctx.waitUntil(releaseEligibleGoldenGooseEarnings(db, afterHours).then(() => undefined));
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    let routedRequest = request;
    if (path.startsWith("/api/admin/")) {
      // Never trust a client-supplied internal marker. Validate the Supabase JWT
      // at the Worker boundary, then mark only the cloned request passed to
      // trusted in-process admin controllers.
      const headers = new Headers(request.headers);
      headers.delete("x-xora-admin-verified");
      routedRequest = new Request(request, { headers });
      if (!["/api/admin/auth/login", "/api/admin/session", "/api/admin/logout"].includes(path)) {
        if (!(await validateSupabaseAdminToken(routedRequest, env))) {
          return Response.json({ ok: false, error: "Administrator session required." }, {
            status: 401, headers: { "Cache-Control": "no-store" },
          });
        }
        const verifiedHeaders = new Headers(routedRequest.headers);
        verifiedHeaders.set("x-xora-admin-verified", "1");
        routedRequest = new Request(routedRequest, { headers: verifiedHeaders });
      }
    }
    const adminResponse = await handleAdminRoute(routedRequest, url, env);
    if (adminResponse) return adminResponse;

    // The legacy Node entrypoint exposed this provider proxy inline. The
    // Cloudflare entrypoint must expose it too, otherwise global search gets 404.
    if (path === "/api/youtube/search" && request.method === "GET") {
      const apiKey = String(env.YOUTUBE_API_KEY || env.VITE_YOUTUBE_API_KEY || "");
      if (!apiKey.trim()) {
        return new Response(JSON.stringify({
          ok: false, count: 0, candidates: [],
          error: "YouTube API key is not configured in the Cloudflare Worker.",
        }), { status: 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
      }

      const query = url.searchParams.get("q") || url.searchParams.get("query") || "";
      const feed = url.searchParams.get("feed") as "home" | "shorts" | "learn" | undefined;
      const limit = Math.min(50, Math.max(1, Number.parseInt(url.searchParams.get("limit") || "12", 10) || 12));
      const order = (url.searchParams.get("order") || "relevance") as "date" | "relevance";
      if (!query.trim() && feed !== "home" && feed !== "shorts") {
        return new Response(JSON.stringify({ ok: true, count: 0, candidates: [] }), {
          status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      }

      try {
        const result = await executeYouTubeApiSearch(
          { query, limit, feed, order },
          { apiKey, referer: request.headers.get("referer") || request.headers.get("origin") || undefined },
        );
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 502,
          headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=30, stale-while-revalidate=60" },
        });
      } catch (error) {
        return new Response(JSON.stringify({
          ok: false, count: 0, candidates: [],
          error: error instanceof Error ? error.message : "YouTube search failed.",
        }), { status: 502, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
      }
    }

    // Creator Studio channel data and workflows use Cloudflare D1; authentication remains unchanged.
    const creatorStudioResponse = await handleCreatorStudioRoute(routedRequest, url, env);
    if (creatorStudioResponse) return creatorStudioResponse;

    // Golden Goose creator promotion tracking uses the existing Xora D1 binding.
    const goldenGooseResponse = await handleGoldenGooseRoute(routedRequest, url, env);
    if (goldenGooseResponse) return goldenGooseResponse;

    // X-Series catalogue, TMDB movie search, selection, and playback share the D1 controller.
    const xSeriesResponse = await handleXtvSeriesRoute(routedRequest, url, env);
    if (xSeriesResponse) return xSeriesResponse;

    const tvResponse = await handleTvCatalogueRoute(routedRequest, url);
    if (tvResponse) return tvResponse;

    // Essential application APIs. Firebase RTDB and Supabase remain the data stores;
    // these existing controllers preserve their current API contracts and checks.
    if (path.startsWith("/api/commerce") || path.startsWith("/s/") ||
        path === "/api/webhooks/mele" || path === "/api/webhooks/vas" ||
        path === "/api/webhooks/discount-cpa") {
      const response = await handleCommerceRoute(routedRequest, url);
      if (response) return response;
    }

    if (path.startsWith("/api/survey-wallet") || path.startsWith("/api/admin/survey-wallet")) {
      const response = await handleSurveyWalletRoute(routedRequest, url);
      if (response) return response;
    }

    if (path.startsWith("/api/cpx/rewards")) {
      const response = await handleCpxRewardsRoute(routedRequest, url);
      if (response) return response;
    }

    if (path.startsWith("/api/campaigns") || path.startsWith("/api/admin/campaigns")) {
      const response = await handleCampaignsRoute(routedRequest, url);
      if (response) return response;
    }

    if (path.startsWith("/api/admin")) {
      const response = await handleAdminRoute(routedRequest, url, env);
      if (response) return response;
    }

    // TanStack Start handles the frontend, custom authentication (/api/auth),
    // subscriptions, profiles, feed, chat and other file-based API routes.
    // Node server startup jobs, Python crawlers, HLS relay/proxy, and local
    // filesystem media routes are intentionally not imported into this Worker.
    return handler.fetch(routedRequest, { context: env } as never);
  },
};

// Keep the retired class export only for the already-applied Wrangler migration.
export { CineproWakeCoordinator };
