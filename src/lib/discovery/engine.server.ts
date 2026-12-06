/**
 * Open Video Discovery engine (server only).
 *
 * Queries three credential-free public sources, extracts rights + technical
 * metadata, scores each candidate and writes accepted / uncertain items into
 * the existing `posts` table with source <> 'creator'. Creator content and all
 * monetization code are never touched by this module.
 */
import {
  CATEGORY_PRIORITY,
  DEFAULT_WEIGHTS,
  type ContentSource,
  type RightsStatus,
  type ScoreWeights,
} from "./types";
import { pathSafe, sanitizeForRtdb, hashKey } from "@/integrations/firebase/rtdb";
import { writeFirebaseAdmin } from "@/server/xseries-service-account";
import type { PostRecord, DiscoveryRunRecord } from "@/integrations/firebase/types";
import { resolveFeedByDuration } from "@/integrations/providers";

const UA = "XoraDiscoveryBot/1.0 (open video discovery; contact via xora app)";
const FETCH_TIMEOUT = 15000;

async function getJson<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);
  try {
    const res = await fetch(url, {
      headers: { accept: "application/json", "user-agent": UA },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

/** Only https media URLs from the expected source hosts are ever stored. */
const ALLOWED_HOSTS = [
  "archive.org",
  "upload.wikimedia.org",
  "commons.wikimedia.org",
  "svs.gsfc.nasa.gov",
  "oceanexplorer.noaa.gov",
];

function safeUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    if (!ALLOWED_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`)))
      return null;
    return url.toString();
  } catch {
    return null;
  }
}

export type Candidate = {
  source: ContentSource;
  external_id:...[truncated]