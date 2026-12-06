/**
 * Bridge mapper: DiscoveredCandidate -> ProviderCandidate
 *
 * Converts crawler DiscoveredCandidate records into ProviderCandidate records
 * so they can be safely published into public feeds via publishCandidate().
 */

import type { DiscoveredCandidate } from "./types.ts";
import type { ProviderCandidate, ProviderType } from "@/integrations/providers/types";
import { parseEmbedInfo } from "@/integrations/providers/embed";

/**
 * Normalizes provider name from candidate source
 */
export function inferProviderType(sourceName: string, sourceUrl: string): ProviderType | "web" {
  const urlLower = (sourceUrl || "").toLowerCase();
  const nameLower = (sourceName || "").toLowerCase();

  if (
    nameLower.includes("youtube") ||
    urlLower.includes("youtube.com") ||
    urlLower.includes("youtu.be")
  ) {
    return "youtube";
  }
  if (
    nameLower.includes("dailymotion") ||
    urlLower.includes("dailymotion.com") ||
    urlLower.includes("dai.ly")
  ) {
    return "web";
  }
  if (nameLower.includes("vimeo") || urlLower.includes("vimeo.com")) {
    return "vimeo";
  }
  if (nameLower.includes("noaa") || urlLower.includes("noaa.gov")) {
    return "noaa";
  }
  return "web";
}

function urlLowerForThumbnail(value: string): string {
  return value.toLowerCase();
}

/**
 * Determines whether a DiscoveredCandidate contains a valid embeddable or streamable video URL.
 * Excludes plain HTML landing pages without playable video embeds.
 */
export function isEmbeddableCandidate(candidate: DiscoveredCandidate): boolean {
  const targetUrl = candidate.trailerUrl || candidate.sourceUrl;
  if (!targetUrl) return false;

  const provider = inferProviderType(candidate.sourceName, candidate.sourceUrl);

  // 1. YouTube, Vimeo, Dailymotion embed check
  const embedInfo = parseEmbedInfo(targetUrl, provider);
  if (embedInfo && embedInfo.embedUrl) {
    return true;
  }

  // 2. Direct media video stream URL (.mp4, .m3u8, .webm, etc.)
  const urlLower = targetUrl.toLowerCase...[truncated]