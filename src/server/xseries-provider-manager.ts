/**
 * XSeries provider registry and ordered fallback resolver.
 *
 * CinePro Core is a self-hosted OMSS endpoint configured with
 * CINEPRO_API_BASE_URL. The other providers expose iframe embeds; they are
 * deliberately represented as embeds rather than mislabeled as direct media.
 */

export type XSeriesProviderId = "twoembed" | "cinesrc" | "bingeapi";
export type XSeriesMediaKind = "movie" | "episode";

export interface XSeriesLookup {
  tmdbId: number;
  mediaKind: XSeriesMediaKind;
  title: string;
  releaseYear?: number;
  season?: number;
  episode?: number;
  platform?: "web" | "native";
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

export type ProviderEnv = Record<string, unknown>;

const timeoutSignal = (milliseconds = 9000) => AbortSignal.timeout(milliseconds);

// Fast mode preserves quick automatic fallback; wait mode budgets extra time for
// a suspended Render instance to wake before CinePro is marked unreachable.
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

/** Resolve only through the three retained, user-approved providers in priority order. */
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
    // Continue through the remaining retained providers on outages and no-match results.
  }
  return { playback: null, attempts };
}
