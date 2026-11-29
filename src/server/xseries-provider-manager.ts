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
const CINEPRO_COLD_START_BUDGET_MS = 90_000;
const CINEPRO_ATTEMPT_TIMEOUT_MS = 10_000;
const CINEPRO_RETRY_DELAY_MS = 4_000;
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
    return { state: status >= 200 && status < 400 ? "awake" : "waking", status, elapsedMs: Date.now() - startedAt };
  } catch {
    return { state: "waking", elapsedMs: Date.now() - startedAt };
  }
}

/** One globally named Durable Object coordinates every CinePro warm request. */
export class CineproWakeCoordinator {
  private inFlight = false;
  private readyUntil = 0;
  private lastResult: "waking" | "unconfigured" = "waking";
  private lastStatus: number | undefined;
  private lastElapsedMs = 0;

  constructor(
    private readonly state: { waitUntil(promise: Promise<unknown>): void },
    private readonly env: ProviderEnv,
  ) {}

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
      this.inFlight = true;
      const operation = this.wakeUntilReady().finally(() => { this.inFlight = false; });
      // The wake operation survives individual browser poll timeouts/navigation.
      this.state.waitUntil(operation);
    }
    return Response.json({
      state: this.lastResult,
      status: this.lastStatus,
      elapsedMs: this.lastElapsedMs,
      retryAfterMs: CINEPRO_PROBE_INTERVAL_MS,
    }, { headers: { "Cache-Control": "no-store" } });
  }

  private async wakeUntilReady(): Promise<void> {
    const startedAt = Date.now();
    const deadline = startedAt + CINEPRO_PROBE_WINDOW_MS;
    this.lastResult = "waking";
    while (Date.now() < deadline) {
      const result = await probeCineproAwakeDirect(this.env);
      this.lastStatus = result.status;
      this.lastElapsedMs = Date.now() - startedAt;
      if (result.state === "awake") {
        this.readyUntil = Date.now() + 15_000;
        return;
      }
      if (result.state === "unconfigured") {
        this.lastResult = "unconfigured";
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(CINEPRO_PROBE_INTERVAL_MS, remaining)));
    }
    this.lastElapsedMs = Date.now() - startedAt;
  }
}

export async function probeCineproAwake(
  env: ProviderEnv,
): Promise<{ state: "awake" | "waking" | "unconfigured"; status?: number; elapsedMs: number; cached?: boolean; retryAfterMs?: number }> {
  const coordinator = env.CINEPRO_WAKE_COORDINATOR;
  if (!coordinator) return probeCineproAwakeDirect(env);
  try {
    const id = coordinator.idFromName("cinepro-core");
    const response = await coordinator.get(id).fetch(new Request("https://cinepro-wake-coordinator/probe"));
    if (!response.ok) return probeCineproAwakeDirect(env);
    return await response.json() as {
      state: "awake" | "waking" | "unconfigured"; status?: number; elapsedMs: number; cached?: boolean; retryAfterMs?: number;
    };
  } catch {
    return probeCineproAwakeDirect(env);
  }
}

function embedUrl(provider: "twoembed" | "cinesrc" | "bingeapi" | "vidsrc", lookup: XSeriesLookup): string {
  const id = String(lookup.tmdbId);
  if (provider === "twoembed") {
    return lookup.mediaKind === "movie"
      ? `https://www.2embed.cc/embed/${id}`
      : `https://www.2embed.cc/embedtv/${id}&s=${lookup.season}&e=${lookup.episode}`;
  }
  if (provider === "cinesrc") {
    return lookup.mediaKind === "movie"
      ? `https://cinesrc.st/embed/movie/${id}`
      : `https://cinesrc.st/embed/tv/${id}?s=${lookup.season}&e=${lookup.episode}`;
  }
  if (provider === "bingeapi") {
    return lookup.mediaKind === "movie"
      ? `https://bingeapi.st/embed/movie/${id}`
      : `https://bingeapi.st/embed/tv/${id}/${lookup.season}/${lookup.episode}`;
  }
  return lookup.mediaKind === "movie"
    ? `https://vidsrc.sh/embed/movie/${id}`
    : `https://vidsrc.sh/embed/tv/${id}/${lookup.season}/${lookup.episode}`;
}

const cineproAdapter: XSeriesProviderAdapter<ProviderEnv> = {
  id: "cinepro",
  priority: 1,
  isEnabled: (env) => Boolean(env.CINEPRO_API_BASE_URL?.trim()),
  async resolve(lookup, env) {
    const base = secureUrl(env.CINEPRO_API_BASE_URL || "");
    if (!base) return { status: "unavailable", reason: "not-supported" };
    const endpoint = lookup.mediaKind === "movie"
      ? `/v1/movies/${lookup.tmdbId}`
      : `/v1/tv/${lookup.tmdbId}/seasons/${lookup.season}/episodes/${lookup.episode}`;
    const requestUrl = new URL(endpoint, base);
    requestUrl.searchParams.set("platform", lookup.platform === "native" ? "native" : "web");
    try {
      const waitMode = lookup.waitForColdStart === true;
      const deadline = waitMode ? Date.now() + CINEPRO_COLD_START_BUDGET_MS : 0;
      let response: Response | null = null;

      if (!waitMode) {
        response = await fetch(requestUrl, {
          headers: { Accept: "application/json", "Cache-Control": "no-cache" },
          signal: timeoutSignal(CINEPRO_FAST_TIMEOUT_MS),
        });
      } else {
        // Probe the real, title-specific resolver endpoint repeatedly. A generic
        // health/root HTTP 200 must never release playback or trigger fallback.
        while (Date.now() < deadline) {
          const remainingMs = deadline - Date.now();
          try {
            response = await fetch(requestUrl, {
              headers: { Accept: "application/json", "Cache-Control": "no-cache" },
              signal: timeoutSignal(Math.min(CINEPRO_ATTEMPT_TIMEOUT_MS, remainingMs)),
            });
          } catch {
            response = null;
            if (deadline - Date.now() <= 0) break;
            await new Promise((resolve) => setTimeout(resolve, Math.min(CINEPRO_RETRY_DELAY_MS, deadline - Date.now())));
            continue;
          }
          if (![502, 503, 504].includes(response.status)) break;
          await response.body?.cancel().catch(() => undefined);
          response = null;
          if (deadline - Date.now() <= 0) break;
          await new Promise((resolve) => setTimeout(resolve, Math.min(CINEPRO_RETRY_DELAY_MS, deadline - Date.now())));
        }
      }

      if (!response) return { status: "unavailable", reason: "provider-unreachable" };
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        return { status: "unavailable", reason: "not-found" };
      }
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => undefined);
        return { status: "error", reason: "unauthorized" };
      }
      if (response.status === 429) {
        await response.body?.cancel().catch(() => undefined);
        return { status: "error", reason: "rate-limited" };
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return { status: "unavailable", reason: "provider-unreachable" };
      }

      const data = await response.json() as {
        sources?: Array<{ url?: unknown; type?: unknown; streamable?: unknown; headers?: unknown; quality?: unknown }>;
      };
      if (!Array.isArray(data.sources)) return { status: "error", reason: "invalid-response" };
      const candidates = data.sources
        .map((item) => {
          if (item.streamable === false) return null;
          const url = secureUrl(item.url, base);
          const type = String(item.type || "").toLowerCase();
          if (!url) return null;
          const headers = item.headers && typeof item.headers === "object"
            ? Object.fromEntries(Object.entries(item.headers as Record<string, unknown>)
                .filter((entry): entry is [string, string] => typeof entry[1] === "string"))
            : undefined;
          if (type === "embed") return { kind: "embed" as const, url };
          if (type === "hls" || type === "m3u8") return { kind: "direct-hls" as const, url, mimeType: "application/vnd.apple.mpegurl", ...(headers ? { headers } : {}) };
          if (type === "dash" || type === "mpd") return { kind: "direct-dash" as const, url, mimeType: "application/dash+xml", ...(headers ? { headers } : {}) };
          if (["mp4", "mkv", "webm", "http", "file", "video"].includes(type)) return { kind: "direct-file" as const, url, mimeType: type === "mp4" ? "video/mp4" : undefined, ...(headers ? { headers } : {}) };
          return null;
        })
        .filter((item): item is NonNullable<typeof item> => Boolean(item));
      // Prefer direct media so the Play gesture starts playback without waiting
      // for an embedded provider UI to initialize (restored from e564968).
      const rankedCandidates = [...candidates].sort((left, right) =>
        Number(left.kind === "embed") - Number(right.kind === "embed"),
      );
      const source = rankedCandidates[0];
      return source
        ? { status: "available", source }
        : { status: "unavailable", reason: "not-found" };
    } catch {
      return { status: "unavailable", reason: "provider-unreachable" };
    }
  },
};

const vidsrcAdapter: XSeriesProviderAdapter<ProviderEnv> = {
  id: "vidsrc",
  priority: 2,
  isEnabled: () => true,
  async resolve(lookup) {
    const infoPath = lookup.mediaKind === "movie"
      ? `https://vidsrc.sh/info/movie/${lookup.tmdbId}.json`
      : `https://vidsrc.sh/info/tv/${lookup.tmdbId}/${lookup.season}/${lookup.episode}.json`;
    try {
      const response = await fetch(infoPath, { headers: { Accept: "application/json" }, signal: timeoutSignal() });
      if (response.status === 404) return { status: "unavailable", reason: "not-found" };
      if (response.status === 429) return { status: "error", reason: "rate-limited" };
      if (response.ok) {
        const data = await response.json() as { status_code?: number; embed_url_tmdb?: unknown };
        if (data.status_code === 404) return { status: "unavailable", reason: "not-found" };
        const infoEmbed = secureUrl(data.embed_url_tmdb);
        if (infoEmbed) return probeEmbed(infoEmbed);
      }
    } catch {
      // The info endpoint is optional; continue with the provider's standard embed route.
    }
    return probeEmbed(embedUrl("vidsrc", lookup));
  },
};

const twoembedAdapter: XSeriesProviderAdapter<ProviderEnv> = {
  id: "twoembed",
  priority: 3,
  isEnabled: () => true,
  resolve: (lookup) => probeEmbed(embedUrl("twoembed", lookup)),
};

const cinesrcAdapter: XSeriesProviderAdapter<ProviderEnv> = {
  id: "cinesrc",
  priority: 4,
  isEnabled: () => true,
  resolve: (lookup) => probeEmbed(embedUrl("cinesrc", lookup)),
};

const bingeapiAdapter: XSeriesProviderAdapter<ProviderEnv> = {
  id: "bingeapi",
  priority: 5,
  isEnabled: () => true,
  resolve: (lookup) => probeEmbed(embedUrl("bingeapi", lookup)),
};

export const XSERIES_PROVIDER_ADAPTERS: readonly XSeriesProviderAdapter<ProviderEnv>[] = [
  cineproAdapter,
  vidsrcAdapter,
  twoembedAdapter,
  cinesrcAdapter,
  bingeapiAdapter,
];

/** Resolve in priority order, advancing when a provider is unavailable. */
export async function resolveXSeriesWithFallback<Env extends ProviderEnv>(
  lookup: XSeriesLookup,
  env: Env,
  adapters: readonly XSeriesProviderAdapter<Env>[] = XSERIES_PROVIDER_ADAPTERS as readonly XSeriesProviderAdapter<Env>[],
  excludedProviders: readonly XSeriesProviderId[] = [],
  onlyProviders?: readonly XSeriesProviderId[],
): Promise<XSeriesResolution> {
  const excluded = new Set(excludedProviders);
  const selected = onlyProviders ? new Set(onlyProviders) : null;
  const ordered = [...adapters]
    .filter((adapter) => adapter.isEnabled(env) && !excluded.has(adapter.id) && (!selected || selected.has(adapter.id)))
    .sort((a, b) => a.priority - b.priority);
  const attempts: XSeriesProviderAttempt[] = [];

  for (const adapter of ordered) {
    let result: XSeriesProviderResult;
    try {
      result = await adapter.resolve(lookup, env);
    } catch {
      result = { status: "error", reason: "provider-error" };
    }
    attempts.push({
      provider: adapter.id,
      status: result.status,
      ...(result.status === "unavailable" || result.status === "error" ? { reason: result.reason } : {}),
    });
    if (result.status === "available") {
      return { playback: { provider: adapter.id, source: result.source }, attempts };
    }
    // Continue through the remaining providers on outages and no-match results.
  }
  return { playback: null, attempts };
}
