import type { ProviderCandidate, ProviderSearchParams } from "./types";

interface CacheEntry {
  timestamp: number;
  data: {
    ok: boolean;
    count: number;
    candidates: ProviderCandidate[];
    error?: string;
  };
}

const searchCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 5 * 60 * 1000;

function unescapeHtml(str: string): string {
  if (!str) return "";
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, "/")
    .replace(/&apos;/g, "'");
}

function parseIsoDuration(durationStr: string): number | null {
  if (!durationStr) return null;
  const match = durationStr.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return null;
  const days = parseInt(match[1] || "0", 10);
  const hours = parseInt(match[2] || "0", 10);
  const minutes = parseInt(match[3] || "0", 10);
  const seconds = parseInt(match[4] || "0", 10);
  const total = days * 86400 + hours * 3600 + minutes * 60 + seconds;
  return total > 0 ? total : null;
}

export async function executeYouTubeApiSearch(
  params: ProviderSearchParams,
  options?: { apiKey?: string; referer?: string },
): Promise<{
  ok: boolean;
  count: number;
  candidates: ProviderCandidate[];
  error?: string;
}> {
  const apiKey =
    options?.apiKey ||
    (typeof process !== "undefined" &&
      (process.env?.YOUTUBE_API_KEY || process.env?.VITE_YOUTUBE_API_KEY)) ||
    (typeof import.meta !== "undefined" && import.meta.env?.VITE_YOUTUBE_API_KEY) ||
    "";

  if (!apiKey || apiKey.trim() === "") {
    return {
      ok: false,
      count: 0,
      candidates: [],
      error: "YouTube API key is not configured in server environment",
    };
  }

  const query = params.query.trim();
  if (!query) return { ok: true, count: 0, candidates: [] };

  const limit = Math.min(Math.max(params.limit || 10, 1), 50);
  const cacheKey = `${que...[truncated]