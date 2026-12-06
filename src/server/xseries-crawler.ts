import crypto from "node:crypto";
import { load } from "cheerio";
import { XSERIS_CATEGORIES, type XserisCandidate, type XserisCategory } from "../lib/xseris/types";
import { xseriesDbRead, xseriesDbWrite } from "./xseries-service-account";

export interface CrawlSeedResult {
  seed: XserisCandidate;
  discovered: XserisCandidate[];
}

const safeKey = (v: string) => v.replace(/[.#$[\]/]/g, "_");

export function extractYouTubeId(url: URL): string | null {
  const h = url.hostname.replace(/^www\./, "").toLowerCase();
  if (h === "youtu.be") {
    const id = url.pathname.replace(/^\/+|\/+$/g, "").split("/")[0];
    return id && id.length >= 6 ? id : null;
  }
  if (h.endsWith("youtube.com")) {
    const vParam = url.searchParams.get("v");
    if (vParam) return vParam;
    const match = url.pathname.match(/(?:embed|shorts|live|v)\/([a-zA-Z0-9_-]+)/);
    if (match) return match[1];
  }
  return null;
}

export function normalizeUrl(raw: string): string {
  const u = new URL(raw.trim());
  u.hash = "";
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
  // Standardize YouTube URLs to canonical watch URL
  const ytId = extractYouTubeId(u);
  if (ytId) {
    return `https://www.youtube.com/watch?v=${ytId}`;
  }
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, "");
  return u.toString();
}

export function detectProvider(url: URL): { name: string; id: string | null } {
  const h = url.hostname.replace(/^www\./, "").toLowerCase();
  const ytId = extractYouTubeId(url);
  if (ytId || h === "youtu.be" || h.endsWith("youtube.com")) {
    return { name: "youtube", id: ytId };
  }
  if (h.endsWith("vimeo.com")) {
    const id = url.pathname.match(/(?:video\/)?(\d{5,15})/)?.[1] || null;
    return { name: "vimeo", id };
  }
  if (h.endsWith("dailymotion.com") || h === "dai.ly") {
    const id =
      url.pathname.match(/video\/([^_/?]+)/)?.[1] ||
      (h === "dai.ly" ? url.pathname.slice(1) : null);
    return { name: "dailymotion", id };
  }
  r...[truncated]