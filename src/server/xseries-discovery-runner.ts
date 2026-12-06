import crypto from "node:crypto";
import { runCrawlerCycle } from "../crawler/engine";
import { XSERIS_CATEGORIES, type XserisCandidate, type XserisCategory } from "../lib/xseris/types";
import { checkFirebaseAdminStatus, xseriesDbRead, xseriesDbWrite } from "./xseries-service-account";

let timer: NodeJS.Timeout | null = null;
let isRunning = false;

const safeKey = (v: string) => v.replace(/[.#$[\]/]/g, "_");

export async function runXseriesDiscoveryCycle(): Promise<{
  status: string;
  candidatesFound?: number;
  candidatesQueued?: number;
  error?: string;
}> {
  if (isRunning) {
    return { status: "skipped_already_running" };
  }

  // Check Firebase admin config before running
  const fbStatus = checkFirebaseAdminStatus();
  if (!fbStatus.configured) {
    console.log("[Xseries Discovery] Background cycle skipped:", fbStatus.error);
    return { status: "skipped_no_credentials", error: fbStatus.error };
  }

  isRunning = true;
  try {
    console.log("[Xseries Discovery] Starting automated discovery cycle...");
    const summary = await runCrawlerCycle({
      autoPublish: false,
      maxQueriesPerCategory: 2,
    });

    interface CrawlerCandidateRecord {
      id?: string;
      sourceUrl?: string;
      title?: string;
      description?: string;
      thumbnail_url?: string;
      sourceName?: string;
      source?: string;
      external_id?: string;
      discoveryQuery?: string;
      releaseYear?: number;
      genres?: string[];
      rawMetadata?: {
        thumbnailUrl?: string;
        durationSeconds?: number;
      };
    }

    const candidates = (await xseriesDbRead("crawler/candidates").catch(() => null)) as Record<
      string,
      CrawlerCandidateRecord
    > | null;
    let queued = 0;

    for (const c of Object.values(candidates || {})) {
      if (!c?.sourceUrl) continue;
      const rawId = String(c.id || crypto.randomUUID()).replace(/[^a-zA-Z0-9_-]/g, "_");
      const id = `xseries-disc-${rawId}`;
      const now = new Date(...[truncated]