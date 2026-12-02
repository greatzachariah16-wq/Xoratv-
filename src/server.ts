import "./lib/error-capture";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";
import { handleAdminRoute } from "./server/admin-auth";
import { handleXseriesRoute } from "./server/xseries-controller";
import { handleCommerceRoute } from "./server/commerce-controller";
import { handleSurveyWalletRoute } from "./server/survey-wallet-controller";
import { getAuthenticatedUserId } from "./server/session-auth";
import { getCreator } from "./server/commerce-service";
import { handleCampaignsRoute } from "./server/campaigns-controller";
import { handleContentVideoUpload } from "./server/content-media-controller";
import { getCpaOffers, getCpaWallet, recordCpaClick, handleCpaPostback, createOfferPromotionLink, settleCpaRevenue, markCpaCreatorPaid } from "./server/offerwall-service";
import { startXseriesDiscoveryScheduler } from "./server/xseries-discovery-runner";
import { handleStreamProxyRoute } from "./server/stream-proxy";
import { runFullAutomatedDiscovery, startDiscoveryScheduler } from "./server/discovery-runner";
import { runXTvSeriesDiscovery, startXTvSeriesScheduler } from "./server/xtv-series-runner";
import {
  fetchIptvChannels,
  getIptvStreamUrl,
  getIptvPlaybackInfo,
  getIptvPlaybackCandidates,
} from "./integrations/providers/iptv-org";
import { getIptvOrgGuide } from "./integrations/providers/iptv-org-epg";
import {
  fetchNexusChannels,
  getNexusChannel,
  getNexusGuide,
  getNexusPlaybackCandidates,
} from "./integrations/providers/iptv-nexus";
import { runShortsVerification } from "./server/shorts-verification";
import { handleSparkleStorageRoute } from "./server/sparkle-storage";
import { handleCpxLiveTvRoute } from "./server/cpx-live-tv";
import { handleCpxRewardsRoute } from "./server/cpx-rewards-controller";

const PLUTO_WRESTLING_DIAGNOSTIC_CHANNELS = new Set([
  "tna-wrestling-pluto",
  "wrestling-legends-tv",
]);
const plutoWrestlingDiagnosticCounts = new Map<string, number>();
const proxyPreferenceCache = new Map<string, number>();
const PROXY_PREFERENCE_TTL_MS = 15 * 60 * 1000;
const MAX_PLUTO_WRESTLING_DIAGNOSTIC_SAMPLES = 32;

function logPlutoWrestlingDiagnostic(channelId: string, details: Record<string, unknown>) {
  if (!PLUTO_WRESTLING_DIAGNOSTIC_CHANNELS.has(channelId)) return;

  const previousCount = plutoWrestlingDiagnosticCounts.get(channelId) || 0;
  if (previousCount >= MAX_PLUTO_WRESTLING_DIAGNOSTIC_SAMPLES) return;

  const sample = previousCount + 1;
  plutoWrestlingDiagnosticCounts.set(channelId, sample);
  // Deliberately log hostnames and response metadata only; never emit signed stream URLs.
  console.info("[Pluto HLS Diagnostics]", { channelId, sample, ...details });
}

const SHORTS_VERIFICATION_INTERVAL_MS = 15 * 60 * 1000;
let shortsVerificationRunning = false;

async function runScheduledShortsVerification() {
  if (shortsVerificationRunning) return;
  shortsVerificationRunning = true;
  try {
    const summary = await runShortsVerification();
    console.log("[Shorts Verification] Scheduled check:", {
      checked: summary.checked,
      playable: summary.playable,
      hidden: summary.hidden,
      errors: summary.errors,
    });
  } catch (error) {
    console.error("[Shorts Verification] Scheduled check failed:", error);
  } finally {
    shortsVerificationRunning = false;
  }
}

function startShortsVerificationScheduler() {
  // A full sweep can spawn hundreds of FFmpeg/provider checks and starve
  // page requests on the single production instance. Keep it opt-in only.
  if (process.env.SHORTS_VERIFICATION_AUTO_ENABLED !== "true") {
    console.log("[Shorts Verification] Automatic full-catalog checks are disabled.");
    return;
  }

  // Run once after startup, then repeat independently of user activity.
  setTimeout(() => {
    void runScheduledShortsVerification();
    setInterval(() => void runScheduledShortsVerification(), SHORTS_VERIFICATION_INTERVAL_MS);
  }, 30_000);
}
import { executeYouTubeApiSearch } from "./integrations/providers/youtube";
import { executeVimeoApiSearch } from "./integrations/providers/vimeo";
import { xseriesDbRead } from "./server/xseries-service-account";
import type { XserisMediaItem } from "./lib/xseris/types";
import type { XTvSeriesItem } from "./integrations/firebase/rtdb";

const IPFS_DISCOVERY_INTERVAL_MS = 30 * 60 * 1000;
let ipfsDiscoveryRunning = false;

function runIpfsPublicDiscoveryOnce() {
  if (ipfsDiscoveryRunning || !process.env.IPFS_INGEST_TOKEN) return;
  ipfsDiscoveryRunning = true;
  const scriptPath = path.resolve(process.cwd(), "scripts/ipfs_public_discovery_worker.py");
  const child = spawn(process.env.PYTHON_PATH || "python3", [scriptPath], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      XORATV_SOURCE_URL: process.env.XORATV_SOURCE_URL || process.env.RENDER_EXTERNAL_URL || "https://xoratv-x.onrender.com",
      PYTHONUNBUFFERED: "1",
    },
  });
  let stdout = "";
  let stderr = "";
  const timeout = setTimeout(() => child.kill("SIGKILL"), 120_000);
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => { stdout = (stdout + chunk).slice(-12_000); });
  child.stderr.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4_000); });
  child.on("error", (error) => {
    console.warn("[IPFS Discovery] Worker could not start:", error.message);
  });
  child.on("close", (code) => {
    clearTimeout(timeout);
    ipfsDiscoveryRunning = false;
    try {
      const result = JSON.parse(stdout.trim()) as Record<string, unknown>;
      console.log("[IPFS Discovery] Run finished:", {
        ok: result.ok === true,
        discovered: result.discovered ?? 0,
        note: result.note,
      });
    } catch {
      console.warn("[IPFS Discovery] Worker ended without a valid result:", {
        code,
        stderr: stderr.slice(-800),
        stdout: stdout.slice(-800),
      });
    }
  });
}

function startIpfsPublicDiscoveryScheduler() {
  if (!process.env.IPFS_INGEST_TOKEN) {
    console.warn("[IPFS Discovery] Disabled: IPFS_INGEST_TOKEN is not configured.");
    return;
  }
  // Do not run a costly crawl during boot; start shortly after the server is ready.
  setTimeout(() => {
    runIpfsPublicDiscoveryOnce();
    setInterval(runIpfsPublicDiscoveryOnce, IPFS_DISCOVERY_INTERVAL_MS);
  }, 90_000);
}

// Initialize backend-only Shorts playback verification scheduler.
try {
  if (process.env.PREVIEW_ISOLATED !== "true") startShortsVerificationScheduler();
} catch (e) {
  console.warn("[Server] Could not initialize Shorts verification scheduler:", e);
}

// Initialize discovery background scheduler on server startup
try {
  if (process.env.PREVIEW_ISOLATED !== "true") startDiscoveryScheduler();
} catch (e) {
  console.warn("[Server] Could not initialize discovery scheduler:", e);
}

// Initialize continuous Xseries metadata discovery queue
try {
  if (process.env.PREVIEW_ISOLATED !== "true") startXseriesDiscoveryScheduler();
} catch (e) {
  console.warn("[Server] Could not initialize Xseries discovery scheduler:", e);
}

// Initialize lightweight IPFS public metadata discovery while this service is awake.
try {
  if (process.env.PREVIEW_ISOLATED !== "true") startIpfsPublicDiscoveryScheduler();
} catch (e) {
  console.warn("[Server] Could not initialize IPFS discovery scheduler:", e);
}

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

const MEDIA_ROOT = process.env.MEDIA_ROOT || "./media";
const PUBLIC_MEDIA_BASE_URL = process.env.PUBLIC_MEDIA_BASE_URL || "";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Range, X-Requested-With",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
};

const DEFAULT_FIREBASE_DATABASE_URL = "https://xora-tv-default-rtdb.firebaseio.com";

function getServerDbUrl(): string | null {
  if (process.env.PREVIEW_ISOLATED === "true") return null;
  const raw =
    process.env.VITE_FIREBASE_DATABASE_URL ||
    process.env.FIREBASE_DATABASE_URL ||
    DEFAULT_FIREBASE_DATABASE_URL;
  if (!raw) return null;
  const cleaned = raw
    .replace(/[",;\x27]/g, "")
    .trim()
    .replace(/\/+$/, "");
  return cleaned || null;
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".mp4":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mkv":
      return "video/x-matroska";
    case ".mov":
      return "video/quicktime";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".svg":
      return "image/svg+xml";
    case ".json":
      return "application/json";
    default:
      return "application/octet-stream";
  }
}

async function handleMediaStreaming(request: Request, url: URL): Promise<Response | null> {
  const pathname = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  // Prevent directory traversal attacks
  const safeRelativePath = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
  const fullFilePath = path.resolve(MEDIA_ROOT, safeRelativePath);

  // Check if file exists within MEDIA_ROOT
  if (!fs.existsSync(fullFilePath)) {
    return null;
  }

  try {
    const stat = await fs.promises.stat(fullFilePath);
    if (!stat.isFile()) return null;

    const mimeType = getMimeType(fullFilePath);
    const rangeHeader = request.headers.get("range");

    if (rangeHeader && rangeHeader.startsWith("bytes=")) {
      const parts = rangeHeader.replace(/bytes=/, "").split("-");
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;

      if (isNaN(start) || start >= stat.size || end >= stat.size || start > end) {
        return new Response(null, {
          status: 416,
          headers: {
            ...CORS_HEADERS,
            "Content-Range": `bytes */${stat.size}`,
          },
        });
      }

      const chunkSize = end - start + 1;
      const nodeStream = fs.createReadStream(fullFilePath, { start, end });
      const webStream = Readable.toWeb(nodeStream);

      return new Response(webStream as unknown as BodyInit, {
        status: 206,
        headers: {
          ...CORS_HEADERS,
          "Content-Range": `bytes ${start}-${end}/${stat.size}`,
          "Accept-Ranges": "bytes",
          "Content-Length": String(chunkSize),
          "Content-Type": mimeType,
          "Cache-Control": "public, max-age=31536000, immutable",
        },
      });
    }

    const nodeStream = fs.createReadStream(fullFilePath);
    const webStream = Readable.toWeb(nodeStream);

    return new Response(webStream as unknown as BodyInit, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        "Accept-Ranges": "bytes",
        "Content-Length": String(stat.size),
        "Content-Type": mimeType,
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch (err) {
    console.error("[MediaStream] Error streaming file:", err);
    return null;
  }
}

function readImageDimensions(buffer: Buffer, mimeType: string): { width: number; height: number } | null {
  if (mimeType === "image/png" && buffer.length >= 24 && buffer.readUInt32BE(0) === 0x89504e47) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (mimeType === "image/jpeg" && buffer.length > 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) { offset++; continue; }
      const marker = buffer[offset + 1];
      const length = buffer.readUInt16BE(offset + 2);
      if (marker >= 0xc0 && marker <= 0xc3) {
        return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
      }
      if (length < 2) break;
      offset += 2 + length;
    }
  }
  if (mimeType === "image/webp" && buffer.length >= 30 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    const chunk = buffer.toString("ascii", 12, 16);
    if (chunk === "VP8X") return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
    if (chunk === "VP8 " && buffer.length >= 30) {
      const start = 20;
      if (buffer[start + 3] === 0x9d && buffer[start + 4] === 0x01 && buffer[start + 5] === 0x2a) {
        return { width: buffer.readUInt16LE(start + 6) & 0x3fff, height: buffer.readUInt16LE(start + 8) & 0x3fff };
      }
    }
  }
  return null;
}

async function handleUpload(request: Request): Promise<Response> {
  let temporaryPath: string | null = null;
  try {
    // Reject obviously oversized multipart requests before parsing their body.
    const declaredLength = Number(request.headers.get("content-length") || 0);
    const maxRequestBytes = 251 * 1024 * 1024; // 250 MiB file plus multipart overhead
    if (Number.isFinite(declaredLength) && declaredLength > maxRequestBytes) {
      return new Response(JSON.stringify({ ok: false, error: "Upload is larger than the 250MB limit." }), {
        status: 413,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    const formData = await request.formData();
    const rawFile = formData.get("file");
    const bucket = (formData.get("bucket") as string) || "videos";
    const customKey = (formData.get("key") as string) || "";
    const userId = (formData.get("userId") as string) || "creator";

    if (!rawFile || typeof rawFile === "string") {
      return new Response(JSON.stringify({ error: "Missing file in multipart upload" }), {
        status: 400,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    const uploadFile = rawFile as File;
    if (uploadFile.size > 250 * 1024 * 1024) {
      return new Response(JSON.stringify({ ok: false, error: "Upload is larger than the 250MB limit." }), {
        status: 413,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    const originalName = uploadFile.name || "upload.bin";
    let imageBuffer: Buffer | null = null;

    if (bucket === "profile-avatar") {
      const allowed = new Set(["image/jpeg", "image/png", "image/webp"]);
      if (!allowed.has(uploadFile.type)) {
        return new Response(JSON.stringify({ ok: false, error: "Use JPG, PNG or WebP for your profile photo." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
      if (uploadFile.size > 3 * 1024 * 1024) {
        return new Response(JSON.stringify({ ok: false, error: "Profile photo must be 3MB or smaller." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
      if (!userId || userId === "creator") {
        return new Response(JSON.stringify({ ok: false, error: "Creator account is required." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
      const creator = await queryRtdb(`commerce/creators/${userId}`) as { status?: string } | null;
      if (!creator || creator.status !== "active") {
        return new Response(JSON.stringify({ ok: false, error: "Creator account is not active." }), { status: 403, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
      // This is deliberately buffered only after the strict 3MB image limit.
      imageBuffer = Buffer.from(await uploadFile.arrayBuffer());
    }

    if (bucket === "channel-featured") {
      const allowed = new Set(["image/jpeg", "image/png", "image/webp"]);
      if (!allowed.has(uploadFile.type)) {
        return new Response(JSON.stringify({ ok: false, error: "Use JPG, PNG or WebP for the Featured image." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
      if (uploadFile.size > 5 * 1024 * 1024) {
        return new Response(JSON.stringify({ ok: false, error: "Featured image must be 5MB or smaller." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
      if (!userId || userId === "creator") {
        return new Response(JSON.stringify({ ok: false, error: "Creator account is required." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
      const creator = await queryRtdb(`commerce/creators/${userId}`) as { status?: string } | null;
      if (!creator || creator.status !== "active") {
        return new Response(JSON.stringify({ ok: false, error: "Creator account is not active." }), { status: 403, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
      // Keep the existing dimension validation, but allocate only after size checks.
      imageBuffer = Buffer.from(await uploadFile.arrayBuffer());
      const dimensions = readImageDimensions(imageBuffer, uploadFile.type);
      if (!dimensions || dimensions.width !== 1920 || dimensions.height !== 1080) {
        return new Response(JSON.stringify({ ok: false, error: "Featured image must be exactly 1920 × 1080 pixels (16:9)." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
    }

    const ext = path.extname(originalName) || ".bin";
    let relativePath = "";
    if (customKey && !customKey.includes("..")) {
      relativePath = customKey.replace(/^\/+/, "");
    } else {
      const fileId = crypto.randomUUID();
      relativePath = `${bucket}/${userId}/${fileId}${ext}`;
    }

    const targetFilePath = path.resolve(MEDIA_ROOT, relativePath);
    await fs.promises.mkdir(path.dirname(targetFilePath), { recursive: true });
    temporaryPath = `${targetFilePath}.${crypto.randomUUID()}.uploading`;

    if (imageBuffer) {
      // Small, validated profile/featured images are safe to write from memory.
      await fs.promises.writeFile(temporaryPath, imageBuffer, { flag: "wx" });
    } else {
      // Stream other files to disk instead of making an additional full-size Buffer copy.
      await pipeline(
        Readable.fromWeb(uploadFile.stream()),
        fs.createWriteStream(temporaryPath, { flags: "wx" }),
      );
    }

    await fs.promises.rename(temporaryPath, targetFilePath);
    temporaryPath = null;

    const baseUrl = PUBLIC_MEDIA_BASE_URL.replace(/\/+$/, "");
    const publicUrl = baseUrl ? `${baseUrl}/${relativePath}` : `/${relativePath}`;

    return new Response(
      JSON.stringify({
        ok: true,
        path: relativePath,
        url: publicUrl,
        size: uploadFile.size,
        bucket,
      }),
      { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
    );
  } catch (uploadErr: unknown) {
    const message = uploadErr instanceof Error ? uploadErr.message : "Internal upload error";
    console.error("[Upload] Error processing upload:", uploadErr);
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  } finally {
    if (temporaryPath) {
      await fs.promises.unlink(temporaryPath).catch(() => {});
    }
  }
}

async function handleStaticRootFile(request: Request, url: URL): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const pathname = url.pathname;

  if (process.env.PREVIEW_ISOLATED === "true" && pathname.includes("4b48232c4ffdb43fa729")) {
    return new Response("Not found", { status: 404, headers: { ...CORS_HEADERS, "Content-Type": "text/plain" } });
  }

  if (
    pathname === "/4b48232c4ffdb43fa729a37bf8008b73b97009f5.txt" ||
    pathname === "/4b48232c4ffdb43fa729a37bf8008b73b97009f5" ||
    pathname === "/4b48232c4ffdb43fa729a37bf8008b73b97009f5.html" ||
    pathname === "/4b48232c4ffdb43fa729.txt" ||
    pathname === "/4b48232c4ffdb43fa729" ||
    pathname === "/4b48232c4ffdb43fa729.html"
  ) {
    return new Response("4b48232c4ffdb43fa729a37bf8008b73b97009f5", {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        "Content-Type": "text/plain",
        "Content-Length": "40",
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  // Only handle root-level files like /sw.js, /robots.txt, /manifest.webmanifest, etc.
  if (pathname.startsWith("/api/") || pathname.startsWith("/videos/")) return null;

  const fileName = pathname.replace(/^\/+/, "");
  if (!fileName || fileName.includes("/")) return null;

  // Priority candidate directories
  const candidateDirs = [
    path.resolve(process.cwd(), "public"),
    path.resolve(process.cwd(), "dist/client"),
    path.resolve(process.cwd(), ".output/public"),
    path.resolve("./public"),
  ];

  for (const dir of candidateDirs) {
    const filePath = path.join(dir, fileName);
    if (fs.existsSync(filePath)) {
      try {
        const stat = await fs.promises.stat(filePath);
        if (stat.isFile()) {
          const ext = path.extname(fileName).toLowerCase();
          let contentType = "text/plain; charset=utf-8";
          if (ext === ".js") contentType = "application/javascript; charset=utf-8";
          else if (ext === ".webmanifest" || ext === ".json")
            contentType = "application/manifest+json; charset=utf-8";
          else if (ext === ".png") contentType = "image/png";
          else if (ext === ".ico") contentType = "image/x-icon";
          else if (ext === ".txt") contentType = "text/plain; charset=utf-8";
          else if (ext === ".html") contentType = "text/html; charset=utf-8";

          const content = await fs.promises.readFile(filePath);
          return new Response(content, {
            status: 200,
            headers: {
              ...CORS_HEADERS,
              "Content-Type": contentType,
              "Content-Length": String(stat.size),
              "Cache-Control":
                fileName.endsWith(".txt") || fileName === "sw.js"
                  ? "no-cache, no-store, must-revalidate"
                  : "public, max-age=86400",
              ...(fileName === "sw.js" ? { "Service-Worker-Allowed": "/" } : {}),
            },
          });
        }
      } catch {
        // Continue checking
      }
    }
  }

  return null;
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    const url = new URL(request.url);

    // Rewards wallet API, separate from the existing purchase wallet.
    if (url.pathname.startsWith("/api/survey-wallet") || url.pathname.startsWith("/api/admin/survey-wallet")) {
      const response = await handleSurveyWalletRoute(request, url);
      if (response) return response;
    }

    // Handle CORS preflight
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // CPX Research rewards test postback. Kept separate from Live TV and the live wallet.
    if (url.pathname.startsWith("/api/cpx/rewards")) {
      const rewardsRes = await handleCpxRewardsRoute(request, url);
      if (rewardsRes) return rewardsRes;
    }

    // CPX Research Live Channels access gate and server-side postback.
    // This gate is independent from the IPTV player/stream endpoints below.
    if (url.pathname.startsWith("/api/cpx/live-tv")) {
      const cpxRes = await handleCpxLiveTvRoute(request, url);
      if (cpxRes) return cpxRes;
    }

    // Direct Root Static Files (sw.js, robots.txt, manifest, etc.)
    const staticRootRes = await handleStaticRootFile(request, url);
    if (staticRootRes) {
      return staticRootRes;
    }

    // Health check endpoint for Render
    if (url.pathname === "/health" || url.pathname === "/api/health") {
      return new Response(
        JSON.stringify({ ok: true, status: "healthy", service: "xoratv-render" }),
        { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
      );
    }

    // Dynamic Stream Proxy & Embedded Player Service (with temporary chunk caching & 30-min TTL)
    if (url.pathname.startsWith("/api/stream") || url.pathname.startsWith("/api/proxy")) {
      const streamRes = await handleStreamProxyRoute(request, url);
      if (streamRes) return streamRes;
    }

    // Xseries & Legacy Xseris Controller & Viewer Catalog Endpoints
    if (
      url.pathname.startsWith("/api/xseries") ||
      url.pathname.startsWith("/api/xseris") ||
      url.pathname.startsWith("/api/catalog")
    ) {
      const xseriesRes = await handleXseriesRoute(request, url);
      if (xseriesRes) return xseriesRes;
    }

    // Admin-only CPAGrip settlement controls. CPAGrip does not provide a settlement webhook here,
    // so XoraTV moves pending creator revenue to payable only after an admin confirms receipt.
    if (url.pathname === "/api/admin/offers/settle" && request.method === "POST") {
      const session = verifyAdminSession(request);
      if (!session.valid) return new Response(JSON.stringify({ ok: false, error: session.error || "Unauthorized." }), { status: 401, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      try {
        const result = await settleCpaRevenue();
        return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "CPA settlement failed." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
    }

    if (url.pathname === "/api/admin/offers/pay-creator" && request.method === "POST") {
      const session = verifyAdminSession(request);
      if (!session.valid) return new Response(JSON.stringify({ ok: false, error: session.error || "Unauthorized." }), { status: 401, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      try {
        const body = await request.json();
        if (!body.creatorId) return new Response(JSON.stringify({ ok: false, error: "creatorId is required." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
        const result = await markCpaCreatorPaid(String(body.creatorId));
        return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "Creator CPA payout failed." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
    }

    // CPAGrip Offer Wall and conversion tracking
    if (url.pathname === "/api/offers" && request.method === "GET") {
      try {
        const userId = url.searchParams.get("userId");
        if (!userId) return new Response(JSON.stringify({ ok: false, error: "Missing userId." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
        const result = await getCpaOffers({
          userId,
          ip: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null,
          userAgent: request.headers.get("user-agent"),
          promotionToken: url.searchParams.get("promo"),
          offerId: url.searchParams.get("offer"),
          limit: Number(url.searchParams.get("limit") || 20),
        });
        return new Response(JSON.stringify({ ok: true, ...result }), { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "Offer feed error." }), { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
    }

    if (url.pathname === "/api/offers/creator-link" && request.method === "POST") {
      try {
        const body = await request.json();
        if (!body.creatorId) return new Response(JSON.stringify({ ok: false, error: "creatorId is required." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
        const result = await createOfferPromotionLink({
          creatorId: String(body.creatorId),
          offerId: body.offerId ? String(body.offerId) : null,
          offerTitle: body.offerTitle ? String(body.offerTitle) : null,
        });
        return new Response(JSON.stringify({ ok: true, link: result }), { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "Could not create offer promotion link." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
    }

    if (url.pathname === "/api/offers/wallet" && request.method === "GET") {
      try {
        const userId = url.searchParams.get("userId");
        if (!userId) return new Response(JSON.stringify({ ok: false, error: "Missing userId." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
        return new Response(JSON.stringify({ ok: true, wallet: await getCpaWallet(userId) }), { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "Could not read Xora Points." }), { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
    }

    if (url.pathname === "/api/offers/click" && request.method === "POST") {
      try {
        const body = await request.json();
        if (!body.userId || !body.trackingId || !body.offerId) return new Response(JSON.stringify({ ok: false, error: "userId, trackingId and offerId are required." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
        const result = await recordCpaClick({
          userId: String(body.userId),
          trackingId: String(body.trackingId),
          offerId: String(body.offerId),
          offerTitle: body.offerTitle ? String(body.offerTitle) : null,
          promotionToken: body.promo ? String(body.promo) : null,
        });
        return new Response(JSON.stringify({ ok: true, click: result }), { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "Offer click error." }), { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
    }

    if (url.pathname === "/api/webhooks/cpagrip" && request.method === "POST") {
      const result = await handleCpaPostback(request);
      return new Response(JSON.stringify(result), { status: result.status, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
    }

    // Creator promotion links + MELE/VTUshare + creator/course commerce APIs
    if (
      url.pathname.startsWith("/s/") ||
      url.pathname.startsWith("/api/commerce") ||
      url.pathname.startsWith("/api/admin/commerce") ||
      url.pathname === "/api/webhooks/mele" ||
      url.pathname === "/api/webhooks/vas" ||
      url.pathname === "/api/webhooks/discount-cpa"
    ) {
      const commerceRes = await handleCommerceRoute(request, url);
      if (commerceRes) return commerceRes;
    }

    // In-House Ads & Promotional Campaigns (User & Admin)
    if (
      url.pathname.startsWith("/api/campaigns") ||
      url.pathname.startsWith("/api/admin/campaigns")
    ) {
      const campaignsRes = await handleCampaignsRoute(request, url);
      if (campaignsRes) return campaignsRes;
    }

    // Sovereign Admin Authentication and Management Endpoints
    if (url.pathname.startsWith("/api/admin")) {
      const adminRes = await handleAdminRoute(request, url);
      if (adminRes) {
        return adminRes;
      }
    }

    // Chat 7-day auto-delete purge endpoint
    if (url.pathname === "/api/chat/purge") {
      try {
        const dbUrl = getServerDbUrl();
        if (!dbUrl) {
          return new Response(
            JSON.stringify({ ok: false, message: "Firebase database URL not configured" }),
            { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
          );
        }

        const messagesRes = await fetch(`${dbUrl}/chatMessages.json`);
        if (!messagesRes.ok) {
          return new Response(JSON.stringify({ ok: false, status: messagesRes.status }), {
            status: 200,
            headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
          });
        }

        const roomsMap = (await messagesRes.json()) as Record<
          string,
          Record<string, { expiresAt?: string; created_at?: string }>
        > | null;
        let purgedCount = 0;
        const now = Date.now();
        const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

        if (roomsMap) {
          for (const [roomId, messages] of Object.entries(roomsMap)) {
            if (!messages) continue;
            for (const [msgId, msg] of Object.entries(messages)) {
              if (!msg) continue;
              const exp = msg.expiresAt ? new Date(msg.expiresAt).getTime() : 0;
              const created = msg.created_at ? new Date(msg.created_at).getTime() : 0;
              if ((exp > 0 && exp <= now) || (created > 0 && now - created >= SEVEN_DAYS)) {
                purgedCount++;
                void fetch(`${dbUrl.replace(/\/+$/, "")}/chatMessages/${roomId}/${msgId}.json`, {
                  method: "DELETE",
                }).catch(() => {});
              }
            }
          }
        }

        return new Response(
          JSON.stringify({ ok: true, purgedCount, timestamp: new Date().toISOString() }),
          { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
        );
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Purge error";
        return new Response(JSON.stringify({ ok: false, error: message }), {
          status: 500,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
    }

    // Cloudinary signature endpoint for signed client uploads
    if (
      url.pathname === "/api/cloudinary/sign" &&
      (request.method === "GET" || request.method === "POST")
    ) {
      try {
        const apiKey = process.env.CLOUDINARY_API_KEY;
        const apiSecret = process.env.CLOUDINARY_API_SECRET;
        const cloudName =
          process.env.VITE_CLOUDINARY_CLOUD_NAME || process.env.CLOUDINARY_CLOUD_NAME;

        if (!apiKey || !apiSecret || !cloudName) {
          return new Response(
            JSON.stringify({
              ok: false,
              error:
                "Cloudinary server credentials (CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET / VITE_CLOUDINARY_CLOUD_NAME) not configured.",
            }),
            { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
          );
        }

        const folder = url.searchParams.get("folder") || "xora/videos";
        // Course media must be signed only for a logged-in, active X Channel creator.
        const courseUploadFolders = ["xora/courses/videos", "xora/courses/thumbnails"];
        if (folder.startsWith("xora/courses") && !courseUploadFolders.includes(folder)) {
          return new Response(JSON.stringify({ ok: false, error: "Invalid course media upload folder." }), {
            status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
          });
        }
        if (courseUploadFolders.includes(folder)) {
          const userId = await getAuthenticatedUserId(request);
          if (!userId) {
            return new Response(JSON.stringify({ ok: false, error: "Sign in before uploading course media." }), {
              status: 401, headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
            });
          }
          const creator = await getCreator(userId);
          if (!creator || creator.status !== "active") {
            return new Response(JSON.stringify({ ok: false, error: "Only active X Channel creators can upload course media." }), {
              status: 403, headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
            });
          }
        }
        const timestamp = Math.round(Date.now() / 1000);

        const params: Record<string, string | number> = { folder, timestamp };
        const sortedKeys = Object.keys(params).sort();
        const toSign = sortedKeys.map((k) => `${k}=${params[k]}`).join("&") + apiSecret;

        const crypto = await import("crypto");
        const signature = crypto.createHash("sha1").update(toSign).digest("hex");

        return new Response(
          JSON.stringify({
            ok: true,
            cloudName,
            apiKey,
            timestamp,
            folder,
            signature,
          }),
          { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Cloudinary signature error";
        return new Response(JSON.stringify({ ok: false, error: msg }), {
          status: 500,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
    }

    // YouTube Data API v3 Proxy endpoint (secure server-side discovery)
    if (url.pathname === "/api/youtube/search" && request.method === "GET") {
      try {
        let query = url.searchParams.get("q") || url.searchParams.get("query") || "";
        const limit = parseInt(url.searchParams.get("limit") || "12", 10);
        const feed = url.searchParams.get("feed") as "home" | "shorts" | "learn" | undefined;
        const order = (url.searchParams.get("order") || "relevance") as "date" | "relevance";

        if (!query.trim() && (feed === "shorts" || feed === "home")) {
          query =
            feed === "shorts"
              ? "shorts"
              : "horror fantasy supernatural movie";
        }

        if (!query.trim()) {
          return new Response(JSON.stringify({ ok: true, count: 0, candidates: [] }), {
            status: 200,
            headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
          });
        }

        const referer =
          request.headers.get("referer") || request.headers.get("origin") || undefined;

        const result = await executeYouTubeApiSearch(
          {
            query,
            limit,
            feed,
            order,
          },
          { referer },
        );

        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 400,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "YouTube search error";
        return new Response(JSON.stringify({ ok: false, count: 0, candidates: [], error: msg }), {
          status: 500,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
    }

    // Vimeo API Proxy endpoint (secure server-side multi-token discovery)
    if (url.pathname === "/api/vimeo/search" && request.method === "GET") {
      try {
        const query = url.searchParams.get("q") || url.searchParams.get("query") || "";
        const limit = parseInt(url.searchParams.get("limit") || "10", 10);
        const feed = url.searchParams.get("feed") as "home" | "shorts" | "learn" | undefined;

        if (!query.trim()) {
          return new Response(JSON.stringify({ ok: true, count: 0, candidates: [] }), {
            status: 200,
            headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
          });
        }

        const result = await executeVimeoApiSearch({
          query,
          limit,
          feed,
        });

        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 400,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Vimeo search error";
        return new Response(JSON.stringify({ ok: false, count: 0, candidates: [], error: msg }), {
          status: 500,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
    }

    // X-Series catalogue: preserve uploaded playback sources and enrich matching titles with TMDB metadata/artwork.
    if (url.pathname === "/api/xtv-series/items" && request.method === "GET") {
      try {
        const xseriesMedia = (await xseriesDbRead("mediaItems").catch(() => null)) as Record<
          string,
          XserisMediaItem
        > | null;

        const tones: Array<"clay" | "sage" | "ink" | "sand"> = ["clay", "sage", "ink", "sand"];
        const convertedXseries: XTvSeriesItem[] = Object.values(xseriesMedia || {})
          .filter((it) => it && (it.status === "approved" || it.status === "published" || !it.status))
          .map((it, idx) => {
            const primaryCat = (it.categories && it.categories[0]) || "Movies";
            return {
              id: it.id,
              title: it.title,
              description: it.description || "Curated X Series production.",
              genre: primaryCat,
              year: it.release_year || 2026,
              seasons: 1,
              episodesCount: 1,
              tag: primaryCat.toUpperCase(),
              tone: tones[idx % tones.length],
              // Never alter the supplied stream or the existing playback route.
              videoUrl: it.playback?.url || `/api/stream/embed/${encodeURIComponent(it.id)}`,
              thumbnailUrl: it.thumbnail_url || "",
              provider: "xseries",
              durationSeconds: it.duration || 5400,
              createdAt: it.created_at || new Date().toISOString(),
              categories: it.categories || [primaryCat],
            };
          });

        const genre = url.searchParams.get("genre");
        let filtered = convertedXseries;
        if (genre && genre !== "All") {
          const g = genre.toLowerCase();
          filtered = filtered.filter(
            (it) =>
              it.genre?.toLowerCase() === g ||
              it.tag?.toLowerCase() === g ||
              (it.categories && it.categories.some((c) => c.toLowerCase() === g || c.toLowerCase().includes(g))),
          );
        }
        filtered.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));

        const tmdbKey = process.env.TMDB_API_KEY;
        let tmdbMatched = 0;
        if (tmdbKey && filtered.length) {
          const normalize = (value: string) => value.toLowerCase()
            .normalize("NFKD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-z0-9]+/g, " ")
            .trim();
          const cache = new Map<string, any>();
          const candidates = filtered.slice(0, 60);
          let cursor = 0;
          const enrichWorker = async () => {
            while (cursor < candidates.length) {
              const item = candidates[cursor++];
              const title = (item.title || "").trim();
              if (!title || title.length < 2) continue;
              const cacheKey = normalize(title) + ":" + (item.year || "");
              let match = cache.get(cacheKey);
              if (match === undefined) {
                try {
                  const params = new URLSearchParams({
                    api_key: tmdbKey,
                    query: title,
                    include_adult: "false",
                    language: "en-US",
                  });
                  const response = await fetch(`https://api.themoviedb.org/3/search/multi?${params.toString()}`, {
                    headers: { Accept: "application/json" },
                    signal: AbortSignal.timeout(6500),
                  });
                  if (!response.ok) throw new Error(`TMDB search returned ${response.status}`);
                  const payload = await response.json() as { results?: Array<Record<string, any>> };
                  const wanted = normalize(title);
                  const results = (payload.results || []).filter((entry) =>
                    (entry.media_type === "movie" || entry.media_type === "tv") &&
                    (typeof entry.title === "string" || typeof entry.name === "string")
                  );
                  const ranked = results.map((entry) => {
                    const candidateTitle = normalize(String(entry.title || entry.name || ""));
                    const exact = candidateTitle === wanted;
                    const contains = candidateTitle && wanted && (candidateTitle.includes(wanted) || wanted.includes(candidateTitle));
                    const candidateYear = Number(String(entry.release_date || entry.first_air_date || "").slice(0, 4));
                    const sourceYear = Number(item.year || 0);
                    const yearDelta = candidateYear && sourceYear ? Math.abs(candidateYear - sourceYear) : 0;
                    const score = (exact ? 100 : contains ? 72 : 0) + (yearDelta === 0 ? 8 : yearDelta <= 1 ? 4 : yearDelta <= 3 ? 0 : -18);
                    return { entry, score, exact };
                  }).sort((a, b) => b.score - a.score);
                  const best = ranked[0];
                  // Conservative matching: exact title, or a very close title with a compatible year.
                  match = best && best.score >= 82 && best.entry.poster_path
                    ? {
                        id: best.entry.id,
                        mediaType: best.entry.media_type,
                        poster: `https://image.tmdb.org/t/p/w500${best.entry.poster_path}`,
                        overview: typeof best.entry.overview === "string" ? best.entry.overview : "",
                        rating: typeof best.entry.vote_average === "number" ? best.entry.vote_average : null,
                        releaseDate: best.entry.release_date || best.entry.first_air_date || null,
                      }
                    : null;
                } catch (error) {
                  console.warn("[X-Series TMDB] Metadata lookup skipped:", error instanceof Error ? error.message : error);
                  match = null;
                }
                cache.set(cacheKey, match);
              }
              if (match) {
                const enriched = item as XTvSeriesItem & { tmdb?: Record<string, unknown> };
                enriched.thumbnailUrl = match.poster;
                enriched.tmdb = match;
                tmdbMatched++;
              }
            }
          };
          await Promise.all(Array.from({ length: Math.min(4, candidates.length) }, () => enrichWorker()));
        }

        return new Response(JSON.stringify({
          ok: true,
          count: filtered.length,
          items: filtered,
          metadata: { provider: tmdbKey ? "tmdb" : "unconfigured", matched: tmdbMatched },
        }), {
          status: 200,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json", "Cache-Control": "public, max-age=60, stale-while-revalidate=300" },
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "XTv Series items error";
        return new Response(JSON.stringify({ ok: false, count: 0, items: [], error: msg }), {
          status: 500,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
    }

    if (
      url.pathname === "/api/xtv-series/run" &&
      (request.method === "POST" || request.method === "GET")
    ) {
      try {
        const result = await runXTvSeriesDiscovery();
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "XTv Series run error";
        return new Response(JSON.stringify({ ok: false, error: msg }), {
          status: 500,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
    }

    // Dedicated IPTV-org movie and series channel playlists power the X-Series live-channel shelves.
    // Keep these separate from the VOD catalogue and preserve the IPTV-org provider ID for playback.
    if (url.pathname === "/api/tv/channels" && request.method === "GET") {
      const category = (url.searchParams.get("category") || "").toLowerCase();
      const nativePlatform = url.searchParams.get("platform") === "native";
      if (category === "movies" || category === "series") {
        try {
          const result = await fetchIptvChannels({
            query: url.searchParams.get("q") || undefined,
            country: url.searchParams.get("country") || undefined,
            category,
            limit: Number(url.searchParams.get("limit") || "100"),
            platform: nativePlatform ? "native" : "web",
          });
          const channels = result.channels
            .map((channel) => ({
              ...channel,
              provider: "iptv-org" as const,
            }));
          return new Response(JSON.stringify({
            ok: result.ok,
            total: result.total,
            channels,
            ...(result.error ? { error: result.error } : {}),
          }), {
            status: result.ok ? 200 : 502,
            headers: { ...CORS_HEADERS, "Content-Type": "application/json", "Cache-Control": "public, max-age=300" },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : "IPTV channel catalogue error";
          return new Response(JSON.stringify({ ok: false, total: 0, channels: [], error: msg }), {
            status: 502,
            headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
          });
        }
      }
    }

    // IPTV Nexus is the primary catalogue. For an explicit ESPN search, supplement
    // it with IPTV-org's stream-checked public entries when Nexus has no match.
    if (url.pathname === "/api/tv/channels" && request.method === "GET") {
      try {
        const query = url.searchParams.get("q") || undefined;
        const nativePlatform = url.searchParams.get("platform") === "native";
        const country = url.searchParams.get("country") || undefined;
        const category = url.searchParams.get("category") || undefined;
        const limit = Number(url.searchParams.get("limit") || "30");
        const result = await fetchNexusChannels({
          query,
          country,
          category,
          limit,
          platform: nativePlatform ? "native" : "web",
        });
        const fallbackBrands = category?.toLowerCase() === "sports"
          ? ["ESPN", "SuperSport"]
          : query && /espn/i.test(query)
            ? ["ESPN"]
            : query && /supersport/i.test(query)
              ? ["SuperSport"]
              : [];
        const directoryFallbacks = await Promise.all(
          fallbackBrands.map((brand) =>
            fetchIptvChannels({ query: brand, limit: 100, platform: nativePlatform ? "native" : "web" }),
          ),
        );
        const directoryChannels = directoryFallbacks.flatMap((item) => item.channels);

        const merged = new Map<string, (typeof result.channels)[number] & { provider?: "iptv-org" }>();
        for (const channel of result.channels) merged.set(channel.id, channel);
        for (const channel of directoryChannels) {
          if (!fallbackBrands.some((brand) => channel.name.toLowerCase().includes(brand.toLowerCase()))) continue;
          if (country && channel.country !== country) continue;
          if (category && !channel.categories.some((item) => item.toLowerCase() === category.toLowerCase())) continue;
          if (!merged.has(channel.id)) {
            merged.set(channel.id, {
              id: channel.id,
              name: /wwe|wrestling/i.test(channel.name) ? "WWE Live TV" : channel.name,
              country: channel.country,
              categories: channel.categories.length ? channel.categories : ["sports"],
              logo: channel.logo,
              streamUrl: channel.streamUrl,
              quality: channel.quality || null,
              referrer: channel.referrer || null,
              userAgent: channel.userAgent || null,
              score: 0,
              provider: "iptv-org",
            });
          }
        }

        // Each provider has already selected a stream suitable for this platform.
        // Do not discard a channel merely because its native-best stream needs headers:
        // the provider-level selector can choose an alternate header-free stream.
        const channels = [...merged.values()].slice(0, limit);
        const ok = result.ok || channels.length > 0;
        return new Response(JSON.stringify({
          ok,
          total: Math.max(result.total, channels.length),
          channels,
          ...(!ok && result.error ? { error: result.error } : {}),
        }), {
          status: ok ? 200 : 502,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json", "Cache-Control": "public, max-age=300" },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "IPTV catalogue error";
        return new Response(JSON.stringify({ ok: false, total: 0, channels: [], error: msg }), {
          status: 502,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
    }

    if (url.pathname === "/api/tv/playback-feedback" && request.method === "POST") {
      try {
        const body = (await request.json()) as {
          provider?: string;
          channelId?: string;
          transport?: string;
        };
        if (body.transport === "proxy" && body.channelId) {
          const key = `local-hls-v1:${body.channelId}`;
          proxyPreferenceCache.set(key, Date.now() + PROXY_PREFERENCE_TTL_MS);
        }
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      } catch {
        return new Response(JSON.stringify({ ok: false }), {
          status: 400,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
    }

    // IPTV playback proxy: Nexus is used by main TV; IPTV-org remains available for existing Xora Kids/X-Series paths.
    // IPTV-org publishes per-stream Referer/User-Agent requirements in streams.json.
    if ((url.pathname === "/api/tv/stream" || url.pathname.startsWith("/api/tv/stream/")) && request.method === "GET") {
      try {
        const channelId = url.searchParams.get("channel");
        const requestedUrl = url.searchParams.get("url");
        const provider = url.searchParams.get("provider") || "iptv-org";
        const attempt = Math.max(0, Math.min(Number(url.searchParams.get("attempt") || "0"), 2));
        if (!channelId) {
          return new Response(JSON.stringify({ ok: false, error: "Channel is required." }), {
            status: 400,
            headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
          });
        }

        const fixedPlayback: Record<string, { streamUrl: string; referrer: string | null; userAgent: string }> = {
          "wwe-superstar-central": { streamUrl: "https://dpv6ceilvhyrw.cloudfront.net/playlist.m3u8", referrer: null, userAgent: "Mozilla/5.0" },
        };
        const resolveLocalPlayback = url.searchParams.get("resolve") === "1";
        const playback = resolveLocalPlayback
          ? null
          : fixedPlayback[channelId] ||
            (provider === "nexus"
              ? await (async () => {
                  const candidates = await getNexusPlaybackCandidates(channelId, 3);
                  // Do not silently repeat candidate zero for attempts 1 and 2.
                  // A missing ranked candidate is a real miss so LibVLC can move on.
                  if (candidates.length > 0) return candidates[attempt] || null;
                  if (attempt > 0) return null;
                  return await getNexusChannel(channelId).then((channel) =>
                    channel
                      ? {
                          streamUrl: channel.streamUrl,
                          referrer: channel.referrer,
                          userAgent: channel.userAgent,
                        }
                      : null,
                  );
                })()
              : await (async () => {
                  const candidates = await getIptvPlaybackCandidates(channelId);
                  // Each fallback attempt must advance to a different IPTV-org origin.
                  // Reusing getIptvPlaybackInfo here would select candidate zero every time.
                  if (candidates.length > 0) return candidates[attempt] || null;
                  if (attempt > 0) return null;
                  return await getIptvPlaybackInfo(channelId);
                })());
        // Resolve origin candidates for the Android LocalHlsProxy. Keep the Render media
        // relay as an emergency upstream fallback; LibVLC itself receives loopback URLs only.
        if (resolveLocalPlayback) {
          const candidates = fixedPlayback[channelId]
            ? [
                {
                  streamUrl: fixedPlayback[channelId].streamUrl,
                  referrer: fixedPlayback[channelId].referrer,
                  userAgent: fixedPlayback[channelId].userAgent,
                },
              ]
            : provider === "nexus"
              ? await getNexusPlaybackCandidates(channelId, 3)
              : await getIptvPlaybackCandidates(channelId);
          const proxyUrlFor = (candidateAttempt: number) => {
            const proxy = new URL("/api/tv/stream", url.origin);
            proxy.searchParams.set("provider", provider);
            proxy.searchParams.set("channel", channelId);
            proxy.searchParams.set("attempt", String(candidateAttempt));
            return proxy.toString();
          };
          const preferenceKey = `local-hls-v1:${channelId}`;
          // Drop a legacy hybrid-cache entry so pre-local-proxy failures do not force Render first.
          proxyPreferenceCache.delete(channelId);
          const proxyPreferenceExpiry = proxyPreferenceCache.get(preferenceKey) || 0;
          const rememberedProxy = proxyPreferenceExpiry > Date.now();
          if (!rememberedProxy && proxyPreferenceExpiry) {
            proxyPreferenceCache.delete(preferenceKey);
          }
          // LocalHlsProxy handles provider Referer/User-Agent requirements on-device,
          // so previously proxy-first channels may try their ranked origin candidates.
          // Keep the 15-minute preference only after a channel actually fell back to Render.
          const forceProxy = rememberedProxy;
          const directCandidates = forceProxy
            ? []
            : candidates
                .filter((candidate) => /^https?:\/\//i.test(candidate.streamUrl))
                .map((candidate) => ({
                  url: candidate.streamUrl,
                  headers: {
                    "User-Agent": candidate.userAgent || "Mozilla/5.0",
                    ...(candidate.referrer ? { Referer: candidate.referrer } : {}),
                  },
                }));
          const useProxyFirst = forceProxy || directCandidates.length === 0;
          const payload = useProxyFirst
            ? {
                mode: "proxy",
                url: proxyUrlFor(0),
                proxyUrl: proxyUrlFor(0),
                candidates: [],
                reason: rememberedProxy ? "recent-proxy-fallback" : "no-direct-candidate",
              }
            : {
                mode: "direct",
                // Keep the Capacitor entry URL HTTPS; every candidate origin is wrapped locally.
                url: proxyUrlFor(0),
                headers: directCandidates[0].headers,
                candidates: directCandidates,
                proxyUrl: proxyUrlFor(0),
                proxyFallbackUrls: [proxyUrlFor(1), proxyUrlFor(2)],
              };
          return new Response(JSON.stringify(payload), {
            status: 200,
            headers: {
              ...CORS_HEADERS,
              "Content-Type": "application/json",
              "Cache-Control": "no-store",
            },
          });
        }

        if (!playback) {
          return new Response(JSON.stringify({ ok: false, error: "IPTV channel not found." }), {
            status: 404,
            headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
          });
        }

        const target = requestedUrl || playback.streamUrl;
        let targetUrl: URL;
        try {
          targetUrl = new URL(target);
          if (!/^https?:$/.test(targetUrl.protocol)) throw new Error("Unsupported protocol");
        } catch {
          return new Response(JSON.stringify({ ok: false, error: "Invalid IPTV stream URL." }), {
            status: 400,
            headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
          });
        }

        const headers = new Headers({
          Accept: request.headers.get("accept") || "*/*",
          "User-Agent": playback.userAgent || "Mozilla/5.0",
        });
        if (playback.referrer) headers.set("Referer", playback.referrer);
        // Preserve byte-range requests for HLS segments and progressive streams.
        const range = request.headers.get("range");
        if (range) headers.set("Range", range);

        let upstream: Response;
        try {
          upstream = await fetch(targetUrl.toString(), { headers, signal: request.signal });
        } catch (error) {
          logPlutoWrestlingDiagnostic(channelId, {
            requestType: "upstream-fetch-error",
            requestedHost: targetUrl.hostname,
            errorType: error instanceof Error ? error.name : "UnknownError",
          });
          throw error;
        }

        const contentType = upstream.headers.get("content-type") || "";
        const finalHost = new URL(upstream.url || targetUrl.toString()).hostname;
        if (!upstream.ok) {
          logPlutoWrestlingDiagnostic(channelId, {
            requestType: "upstream-rejected",
            status: upstream.status,
            requestedHost: targetUrl.hostname,
            host: finalHost,
            contentType: contentType || "unknown",
            contentLength: upstream.headers.get("content-length"),
          });
          console.error("[IPTV Proxy] Upstream failed", channelId, upstream.status, targetUrl.hostname);
          return new Response(
            JSON.stringify({ ok: false, error: `Upstream returned HTTP ${upstream.status}` }),
            { status: [403, 451, 404, 410].includes(upstream.status) ? upstream.status : 502, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
          );
        }
        const isHls =
          /mpegurl/i.test(contentType) ||
          /\.m3u8(?:[?#]|$)/i.test(targetUrl.pathname + targetUrl.search);

        // Keep a lightweight server-side trace of playlist responses so a
        // native LibVLC buffering failure can be distinguished from a dead
        // upstream source or an unexpected content type.
        if (isHls) {
          console.info("[IPTV Proxy] Playlist response", {
            channelId,
            attempt,
            status: upstream.status,
            contentType: contentType || "unknown",
            requestedHost: targetUrl.hostname,
            host: finalHost,
          });
        }

        if (isHls) {
          // HLS manifests are small text documents. Reject abnormal responses
          // before reading/parsing them so a bad upstream cannot consume the
          // Live service's limited memory. Media segments follow the untouched
          // streaming/range path below.
          const MAX_HLS_PLAYLIST_BYTES = 1024 * 1024; // 1 MiB
          const declaredPlaylistLength = Number(upstream.headers.get("content-length") || 0);
          if (Number.isFinite(declaredPlaylistLength) && declaredPlaylistLength > MAX_HLS_PLAYLIST_BYTES) {
            console.warn("[IPTV Proxy] Rejected oversized HLS playlist", {
              channelId,
              contentLength: declaredPlaylistLength,
              limit: MAX_HLS_PLAYLIST_BYTES,
            });
            return new Response(JSON.stringify({ ok: false, error: "The channel returned an unusually large HLS playlist." }), {
              status: 502,
              headers: { ...CORS_HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store" },
            });
          }
          if (!upstream.body) {
            return new Response(JSON.stringify({ ok: false, error: "The channel returned an empty HLS playlist." }), {
              status: 502,
              headers: { ...CORS_HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store" },
            });
          }
          const playlistReader = upstream.body.getReader();
          const playlistChunks: Uint8Array[] = [];
          let playlistBytes = 0;
          try {
            while (true) {
              const { done, value } = await playlistReader.read();
              if (done) break;
              playlistBytes += value.byteLength;
              if (playlistBytes > MAX_HLS_PLAYLIST_BYTES) {
                await playlistReader.cancel("HLS playlist exceeded size limit").catch(() => {});
                return new Response(JSON.stringify({ ok: false, error: "The channel returned an unusually large HLS playlist." }), {
                  status: 502,
                  headers: { ...CORS_HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store" },
                });
              }
              playlistChunks.push(value);
            }
          } finally {
            playlistReader.releaseLock();
          }
          const playlistBuffer = new Uint8Array(playlistBytes);
          let playlistOffset = 0;
          for (const chunk of playlistChunks) {
            playlistBuffer.set(chunk, playlistOffset);
            playlistOffset += chunk.byteLength;
          }
          const body = new TextDecoder().decode(playlistBuffer);
          const playlistLines = body.split(/\r?\n/);
          const codecProfiles = [...body.matchAll(/CODECS="([^"]+)"/g)]
            .map((match) => match[1])
            .slice(0, 4);
          const resolutions = [...body.matchAll(/RESOLUTION=(\d+x\d+)/g)]
            .map((match) => match[1])
            .slice(0, 4);
          const keyMethods = (body.match(/#EXT-X-KEY:[^\r\n]*/g) || [])
            .map((line) => line.match(/METHOD=([^,]+)/)?.[1] || "unknown")
            .slice(0, 4);
          logPlutoWrestlingDiagnostic(channelId, {
            requestType: "playlist-structure",
            attempt,
            requestedHost: targetUrl.hostname,
            host: finalHost,
            status: upstream.status,
            contentType: contentType || "unknown",
            playlistType: body.includes("#EXT-X-STREAM-INF") ? "master" : "media",
            variantCount: (body.match(/#EXT-X-STREAM-INF:/g) || []).length,
            segmentCount: (body.match(/#EXTINF:/g) || []).length,
            codecProfiles,
            resolutions,
            keyMethods,
            mediaRenditionCount: (body.match(/#EXT-X-MEDIA:/g) || []).length,
            lineCount: playlistLines.length,
          });
          // Resolve relative media/variant URLs against the final upstream URL after redirects.
          const base = new URL(upstream.url || targetUrl.toString());
          const proxyUrl = (absolute: string) =>
            new URL(`/api/tv/stream?provider=${encodeURIComponent(provider)}&channel=${encodeURIComponent(channelId)}&attempt=${attempt}&url=${encodeURIComponent(absolute)}`, url.origin).toString();

          const rewritten = body
            .split(/\r?\n/)
            .map((line) => {
              const trimmed = line.trim();
              if (!trimmed) return line;

              if (trimmed.startsWith("#")) {
                return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => {
                  try {
                    return `URI="${proxyUrl(new URL(uri, base).toString())}"`;
                  } catch {
                    return `URI="${uri}"`;
                  }
                });
              }

              try {
                return proxyUrl(new URL(trimmed, base).toString());
              } catch {
                return line;
              }
            })
            .join("\n");

          return new Response(rewritten, {
            status: 200,
            headers: {
              ...CORS_HEADERS,
              "Content-Type": "application/vnd.apple.mpegurl",
              "Cache-Control": "no-store, no-cache, must-revalidate",
            },
          });
        }

        logPlutoWrestlingDiagnostic(channelId, {
          requestType: "media-object",
          attempt,
          requestedHost: targetUrl.hostname,
          host: finalHost,
          status: upstream.status,
          contentType: contentType || "unknown",
          contentLength: upstream.headers.get("content-length"),
          contentRange: upstream.headers.get("content-range"),
          acceptRanges: upstream.headers.get("accept-ranges"),
        });

        const responseHeaders = new Headers(CORS_HEADERS);
        responseHeaders.set("Content-Type", contentType || "application/octet-stream");
        responseHeaders.set("Cache-Control", "no-store, no-cache, must-revalidate");
        // Keep the upstream range response intact for players requesting partial media.
        for (const name of ["Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified"]) {
          const value = upstream.headers.get(name);
          if (value) responseHeaders.set(name, value);
        }
        return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "IPTV playback proxy error";
        console.error("[IPTV Proxy] Playback error:", msg);
        return new Response(JSON.stringify({ ok: false, error: msg }), {
          status: 502,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
    }

    // XoraTV EPG endpoint: IPTV-org published XMLTV first, then Nexus fallback.
    if (url.pathname === "/api/tv/guide" && request.method === "GET") {
      try {
        const channelId = url.searchParams.get("channel");
        const hours = Number(url.searchParams.get("hours") || "12");
        if (!channelId) {
          return new Response(JSON.stringify({ ok: false, programmes: [], error: "Channel is required." }), {
            status: 400,
            headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
          });
        }
        // Prefer IPTV-org's own channel-to-guide directory. Keep Nexus as a
        // fallback so existing non-IPTV-org channels retain their current guide path.
        const iptvOrgProgrammes = await getIptvOrgGuide(channelId, hours).catch((error) => {
          console.warn("[IPTV-org EPG] Guide lookup failed:", error instanceof Error ? error.message : "unknown error");
          return [];
        });
        const programmes = iptvOrgProgrammes.length > 0
          ? iptvOrgProgrammes
          : await getNexusGuide(channelId, hours);
        return new Response(JSON.stringify({ ok: true, channelId, programmes }), {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "Content-Type": "application/json",
            "Cache-Control": "public, max-age=300",
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "TV guide error";
        return new Response(JSON.stringify({ ok: false, programmes: [], error: msg }), {
          status: 502,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
    }

    // XTv playback endpoint. Resolves IPTV-org channels or X Series media streams
    if (
      (url.pathname === "/api/xtv-series/stream" ||
        url.pathname.startsWith("/api/xtv-series/stream/")) &&
      request.method === "GET"
    ) {
      try {
        const pathParam = url.pathname.startsWith("/api/xtv-series/stream/")
          ? decodeURIComponent(url.pathname.replace("/api/xtv-series/stream/", "").trim())
          : "";
        const rawId =
          pathParam || url.searchParams.get("channelId") || url.searchParams.get("id") || "";
        if (!rawId) {
          return new Response(JSON.stringify({ ok: false, error: "Missing channelId or id" }), {
            status: 400,
            headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
          });
        }

        // Check if this item is a known X Series media item
        let mediaItem = (await xseriesDbRead(`mediaItems/${rawId}`).catch(
          () => null,
        )) as XserisMediaItem | null;
        if (!mediaItem) {
          const allMedia = (await xseriesDbRead("mediaItems").catch(() => null)) as Record<
            string,
            XserisMediaItem
          > | null;
          if (allMedia) {
            mediaItem =
              Object.values(allMedia).find(
                (it) => it && (it.id === rawId || it.id?.toLowerCase() === rawId.toLowerCase()),
              ) || null;
          }
        }

        if (mediaItem) {
          const streamUrl =
            mediaItem.playback?.url || `/api/stream/embed/${encodeURIComponent(mediaItem.id)}`;
          const primaryCat = (mediaItem.categories && mediaItem.categories[0]) || "Movies";
          const tones: Array<"clay" | "sage" | "ink" | "sand"> = ["clay", "sage", "ink", "sand"];
          return new Response(
            JSON.stringify({
              ok: true,
              provider: mediaItem.source_provider || "xseries",
              channelId: rawId,
              streamUrl,
              item: {
                id: mediaItem.id,
                title: mediaItem.title,
                description: mediaItem.description || "",
                genre: primaryCat,
                seasons: 1,
                tag: (mediaItem.categories && mediaItem.categories[1]) || "Feature Cinema",
                tone: tones[0],
                videoUrl: streamUrl,
                thumbnailUrl: mediaItem.thumbnail_url || "",
                provider: "xseries",
                durationSeconds: mediaItem.duration || 5400,
                createdAt: mediaItem.created_at || new Date().toISOString(),
                categories: mediaItem.categories || [primaryCat],
              },
            }),
            {
              status: 200,
              headers: {
                ...CORS_HEADERS,
                "Content-Type": "application/json",
                "Cache-Control": "private, max-age=60",
              },
            },
          );
        }

        const channelId = rawId.replace(/^iptv_/, "");
        const streamUrl = await getIptvStreamUrl(channelId);
        if (!streamUrl) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: "XTv could not resolve a playable stream for this channel.",
              provider: "iptv-org",
              channelId,
            }),
            { status: 404, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ ok: true, provider: "iptv-org", channelId, streamUrl }), {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "Content-Type": "application/json",
            "Cache-Control": "private, max-age=60",
          },
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "XTv stream resolution error";
        return new Response(JSON.stringify({ ok: false, error: msg, provider: "iptv-org" }), {
          status: 502,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
    }

    // Automated Discovery Job (Cron / Webhook / On-Demand endpoint)
    if (
      url.pathname === "/api/discovery/run" &&
      (request.method === "POST" || request.method === "GET")
    ) {
      try {
        const secret = process.env.DISCOVERY_SECRET;
        const authHeader =
          request.headers.get("x-discovery-secret") ||
          request.headers.get("authorization") ||
          url.searchParams.get("secret");

        if (secret && secret.trim() !== "") {
          const cleanAuth = authHeader?.replace(/^Bearer\s+/i, "").trim();
          if (cleanAuth !== secret.trim()) {
            return new Response(
              JSON.stringify({ ok: false, error: "Unauthorized: Invalid discovery secret" }),
              {
                status: 401,
                headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
              },
            );
          }
        }

        const summary = await runFullAutomatedDiscovery();
        return new Response(
          JSON.stringify({ ok: true, summary, timestamp: new Date().toISOString() }),
          {
            status: 200,
            headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
          },
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Discovery execution error";
        console.error("[Discovery Endpoint] Error:", err);
        return new Response(JSON.stringify({ ok: false, error: msg }), {
          status: 500,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
    }

    // Sparkle Hub Supabase Storage bridge: videos are stored outside Render disk.
    if (url.pathname.startsWith("/api/storage/sparkle/")) {
      const storageRes = await handleSparkleStorageRoute(request, url);
      if (storageRes) return storageRes;
    }

    // Content video upload: FFmpeg -> Cloudinary -> Supabase metadata
    if (url.pathname === "/api/content/video-upload" && request.method === "POST") {
      return await handleContentVideoUpload(request);
    }

    // Render file upload API
    if (url.pathname === "/api/upload" && request.method === "POST") {
      return await handleUpload(request);
    }

    // Render video, poster, and avatar streaming
    if (
      url.pathname.startsWith("/videos/") ||
      url.pathname.startsWith("/posters/") ||
      url.pathname.startsWith("/avatars/")
    ) {
      const streamResponse = await handleMediaStreaming(request, url);
      if (streamResponse) {
        return streamResponse;
      }
    }

    // Fall back to TanStack Start SSR handler
    try {
      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      return await normalizeCatastrophicSsrResponse(response);
    } catch (error) {
      console.error("[SSR] Error handling request:", error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },
};
