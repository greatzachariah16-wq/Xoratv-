/**
 * XSeries provider registry and ordered fallback resolver.
 *
 * CinePro Core is a self-hosted OMSS endpoint configured with
 * CINEPRO_API_BASE_URL. The other providers expose iframe embeds; they are
 * deliberately represented as embeds rather than mislabeled as direct media.
 */

export type XSeriesProviderId = "cinepro" | "vidsrc" | "twoembed" | "cinesrc" | "bingeapi";
export type XSeriesMediaKind = "movie" | "episode";

export interface XSeriesLookup {
  tmdbId: number;
  mediaKind: XSeriesMediaKind;
  title: string;
  releaseYear?: number;
  season?: number;
  episode?: number;
  platform?: "web" | "native";
  waitForColdStart?: boolean;
}

export type XSeriesPlaybackSource =
  | { kind: "direct-hls" | "direct-dash" | "direct-file"; url: string; mimeType?: string; headers?: Record<string, string> }
  | { kind: "embed"; url: string };

export type XSeriesProviderResult =
  | { status: "available"; source: XSeriesPlaybackSource }
  | { status: "unavailable"; reason?: "not-found" | "not-supported" | "provider-unreachable" }
  | { status: "error"; reason: "unauthorized" | "rate-limited" | "provider-error" | "invalid-response" };

export interface XSeriesProviderAdapter<Env = Record<string, unknown>> {
  id: XSeriesProviderId;
  priority: number;
  isEnabled(env: Env): boolean;
  resolve(lookup: XSeriesLookup, env: Env): Promise<XSeriesProviderResult>;
}

export interface XSeriesResolvedPlayback {
  provider: XSeriesProviderId;
  source: XSeriesPlaybackSource;
}

export interface XSeriesProviderAttempt {
  provider: XSeriesProviderId;
  status: XSeriesProviderResult["status"];
  reason?: string;
}

export interface XSeriesResolution {
  playback: XSeriesResolvedPlayback | null;
  attempts: XSeriesProviderAttempt[];
}

export interface CineproWakeNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

export type ProviderEnv = {
  CINEPRO_API_BASE_URL?: string;
  CINEPRO_WAKE_COORDINATOR?: CineproWakeNamespace;
};

const timeoutSignal = (milliseconds = 9000) => AbortSignal.timeout(milliseconds);

// Fast mode preserves quick automatic fallback; wait mode budgets extra time for
// a suspended Render instance to wake before CinePro is marked unreachable.
const CINEPRO_FAST_TIMEOUT_MS = 8000;
const CINEPRO_COLD_START_BUDGET_MS = 75000;
const CINEPRO_ATTEMPT_TIMEOUT_MS = 40000;
const CINEPRO_RETRY_DELAY_MS = 2500;
const CINEPRO_MIN_RETRY_BUDGET_MS = 5000;
const CINEPRO_PROBE_TIMEOUT_MS = 6000;

function secureUrl(value: unknown, base?: string): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = new URL(value, base);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

async function probeEmbed(url: string): Promise<XSeriesProviderResult> {
  try {
    let response = await fetch(url, { method: "HEAD", signal: timeoutSignal() });
    // Some hosts reject HEAD but permit a lightweight GET. A 403 is not
    // evidence that the iframe is playable, so retry it once and only accept
    // a successful final response.
    if (response.status === 403 || response.status === 405 || response.status === 501) {
      response = await fetch(url, {
        method: "GET",
        headers: { Range: "bytes=0-0" },
        signal: timeoutSignal(),
      });
      await response.body?.cancel();
    }
    if (response.status === 404 || response.status === 410) {
      return { status: "unavailable", reason: "not-found" };
    }
    if (response.status === 429) return { status: "error", reason: "rate-limited" };
    if (response.status === 401 || response.status === 403) return { status: "error", reason: "unauthorized" };
    return response.ok
      ? { status: "available", source: { kind: "embed", url } }
      : { status: "unavailable", reason: "provider-unreachable" };
  } catch {
    return { status: "unavailable", reason: "provider-unreachable" };
  }
}

const CINEPRO_PROBE_WINDOW_MS = 90_000;
const CINEPRO_PROBE_INTERVAL_MS = 4_000;

async function probeCineproAwakeDirect(
  env: ProviderEnv,
): Promise<{ state: "awake" | "waking" | "unconfigured"; status?: number; elapsedMs: number }> {
  const startedAt = Date.now();
  const base = secureUrl(env.CINEPRO_API_BASE_URL || "");
  if (!base) return { state: "unconfigured", elapsedMs: Date.now() - startedAt };

  try {
    const signal = AbortSignal.timeout(CINEPRO_PROBE_TIMEOUT_MS);
    let response = await fetch(new URL("/v1/health", base), {
      method: "GET", headers: { Accept: "application/json", "Cache-Control": "no-cache" }, signal,
    });
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      response = await fetch(new URL("/", base), {
        method: "GET", headers: { Accept: "application/json", "Cache-Control": "no-cache" }, signal,
      });
    }
    const status = response.status;
    await response.body?.cancel().catch(() => undefined);
    return {
      // A 404/401/403 proves only that an HTTP server answered, not that
      // CinePro's API is ready to serve title-resolution requests.
      state: status >= 200 && status < 400 ? "awake" : "waking",
      status,
      elapsedMs: Date.now() - startedAt,
    };
  } catch {
    return { state: "waking", elapsedMs: Date.now() - startedAt };
  }
}

/**
 * A Durable Object provides one coordinator globally for the CinePro service.
 * Concurrent warm requests share one 90-second readiness operation instead of
 * each request independently probing Render.
 */
export class CineproWakeCoordinator {
  private inFlight: Promise<Response> | null = null;
  private readyUntil = 0;

  constructor(_state: unknown, private readonly env: ProviderEnv) {}

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
    if (!this.env.CINEPRO_API_BASE_URL?.trim()) {
      return Response.json({ state: "unconfigured", elapsedMs: 0 });
    }
    if (Date.now() < this.readyUntil) {
      return Response.json({ state: "awake", cached: true, elapsedMs: 0 }, {
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (!this.inFlight) {
      this.inFlight = this.wakeUntilReady().finally(() => { this.inFlight = null; });
    }
    return (await this.inFlight).clone();
  }

  private async wakeUntilReady(): Promise<Response> {
    const startedAt = Date.now();
    const deadline = startedAt + CINEPRO_PROBE_WINDOW_MS;
    let lastStatus: number | undefined;
    let lastState: "awake" | "waking" | "unconfigured" = "waking";

    while (Date.now() < deadline) {
      const result = await probeCineproAwakeDirect(this.env);
      lastState = result.state;
      lastStatus = result.status;
      if (result.state === "awake") {
        this.readyUntil = Date.now() + 15_000;
        return Response.json({
          state: "awake", status: lastStatus, elapsedMs: Date.now() - startedAt,
        }, { headers: { "Cache-Control": "no-store" } });
      }
      if (result.state === "unconfigured") {
        return Response.json({ state: "unconfigured", elapsedMs: Date.now() - startedAt }, {
          headers: { "Cache-Control": "no-store" },
        });
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(CINEPRO_PROBE_INTERVAL_MS, remaining)));
    }

    return Response.json({
      state: lastState === "awake" ? "awake" : "waking",
      status: lastStatus,
      elapsedMs: Date.now() - startedAt,
      retryAfterMs: CINEPRO_PROBE_INTERVAL_MS,
    }, { headers: { "Cache-Control": "no-store" } });
  }
}

export async function probeCineproAwake(
  env: ProviderEnv,
): Promise<{ state: "awake" | "waking" | "unconfigured"; status?: number; elapsedMs: number; cached?: boolean; retryAfterMs?: number }> {
  const coordinator = env.CINEPRO_WAKE_COORDINATOR;
  if (!coordinator) return probeCineproAwakeDirect(env);
  try {
    const id = coordinator.idFromName("cinepro-core");
    const response = await coordinator.get(id).fetch("https://cinepro-wake-coordinator/probe");
    if (!response.ok) return probeCineproAwakeDirect(env);
    return await response.json() as {
      state: "awake" | "waking" | "unconfigured"; status?: number; elapsedMs: number; cached?: boolean; retryAfterMs?: number;
    };
  } catch {
    // Fail open to the existing direct probe if the coordination binding is
    // temporarily unavailable; playback resolution itself remains unchanged.
    return probeCineproAwakeDirect(env);
  }
}

