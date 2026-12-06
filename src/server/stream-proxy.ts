import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { xseriesDbRead } from "./xseries-service-account";
import { extractYouTubeId } from "./xseries-crawler";

const execFileAsync = promisify(execFile);

// Temporary cache settings
const CACHE_DIR = process.env.TEMP_STREAM_CACHE_DIR || path.join(os.tmpdir(), "xora-stream-cache");
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes TTL
const MAX_CACHE_BYTES = 500 * 1024 * 1024; // 500 MB disk cap

// Ensure cache directory exists on startup
try {
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }
} catch (e) {
  console.warn("[Stream Cache] Failed to create cache directory:", e);
}

interface CacheMetadata {
  key: string;
  sourceUrl: string;
  contentType: string;
  contentLength: number;
  createdAt: number;
  lastAccessedAt: number;
  expiresAt: number;
  complete: boolean;
}

// Memory index for quick cache lookup
const cacheIndex = new Map<string, CacheMetadata>();

function hashKey(str: string): string {
  return crypto.createHash("sha256").update(str).digest("hex").slice(0, 32);
}

function getCachePaths(key: string) {
  return {
    metaFile: path.join(CACHE_DIR, `${key}.meta.json`),
    dataFile: path.join(CACHE_DIR, `${key}.data`),
  };
}

// Purge expired cache files
export function cleanExpiredStreamCache(): { purged: number; remaining: number } {
  const now = Date.now();
  let purged = 0;

  try {
    const files = fs.readdirSync(CACHE_DIR);
    for (const file of files) {
      if (!file.endsWith(".meta.json")) continue;
      const metaPath = path.join(CACHE_DIR, file);
      const dataPath = path.join(CACHE_DIR, file.replace(/\.meta\.json$/, ".data"));

      try {
        const raw = fs.readFileSync(metaPath, "utf-8");
        const meta: CacheMetadata = JSON.parse(raw)...[truncated]