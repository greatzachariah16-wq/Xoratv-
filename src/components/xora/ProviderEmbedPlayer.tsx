import React, { useCallback, useEffect, useRef, useState } from "react";
import { Play, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { trackEvent } from "@/lib/events";
import { useDataSaver } from "@/lib/data-saver";
import { useAuth } from "@/hooks/useAuth";
import { generateDeviceFingerprint } from "@/lib/fraud/fingerprint";
import type { FeedType } from "@/integrations/firebase/types";

export interface ProviderEmbedPlayerProps {
  embedUrl: string;
  title: string;
  vertical?: boolean;
  autoPlay?: boolean;
  className?: string;
  postId?: string | null;
  authorId?: string | null;
  genre?: string | null;
  feed?: FeedType;
  onClose?: () => void;
  /** Clean, YouTube-controls-only presentation used by the Watch route. */
  cinemaMode?: boolean;
  externalPoster?: string | null;
  onPlaybackError?: () => void;
  /** Intercept the Watch poster's first Play tap for browser orientation. */
  onBeforeFirstPlay?: (playerElement: HTMLElement) => Promise<boolean>;
}

type CinemaProvider = "vidsrc" | "cinesrc" | "bingeapi" | "twoembed" | "youtube" | "vimeo" | "other";

function getCinemaProvider(value: string): CinemaProvider {
  try {
    const host = new URL(value).hostname.toLowerCase();
    if (host.includes("vidsrc")) return "vidsrc";
    if (host.includes("cinesrc")) return "cinesrc";
    if (host.includes("bingeapi")) return "bingeapi";
    if (host.includes("2embed")) return "twoembed";
    if (host.includes("youtube") || host.includes("youtu.be")) return "youtube";
    if (host.includes("vimeo")) return "vimeo";
  } catch {
    // Invalid or relative iframe URLs use the generic fallback.
  }
  return "other";
}

function postCinemaPlaybackCommand(
  target: Window,
  targetOrigin: string,
  provider: CinemaProvider,
  action: "play" | "pause" | "mute" | "unmute",
) {
  if (!targetOrigin || targetOrigin === "null") return;
  const send = (message: unknown) => target.postMessage(message, targetOrigin);

  switch (provider) {
    case "vidsrc":
      send({ player: true, action });
      break;
    case "cinesrc":
      send({
        type: "cinesrc:command",
        command: action === "mute" || action === "unmute" ? "setMuted" : action,
        args: action === "mute" || action === "unmute" ? [action === "mute"] : [],
      });
      break;
    case "bingeapi":
      send({ source: "bingeapi_player_command", command: action });
      break;
    case "youtube":
      send(JSON.stringify({
        event: "command",
        func: action === "play" ? "playVideo" : action === "pause" ? "pauseVideo" : action === "mute" ? "mute" : "unMute",
        args: [],
      }));
      break;
    case "vimeo":
      send(JSON.stringify(
        action === "mute" || action === "unmute"
          ? { method: "setVolume", value: action === "mute" ? 0 : 1 }
          : { method: action },
      ));
      break;
    default:
      // TwoEmbed and unknown embeds receive autoplay through their URL only.
      // Do not send undocumented commands to providers that have no verified API.
      break;
  }
}

export function ProviderEmbedPlayer({
  embedUrl,
  title,
  vertical,
  autoPlay,
  className,
  postId,
  authorId,
  genre,
  feed,
  onClose,
  cinemaMode = false,
  externalPoster,
  onPlaybackError,
  onBeforeFirstPlay,
}: ProviderEmbedPlayerProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const playCommandTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const iframeLoadedRef = useRef(false);
  const playerContainerRef = useRef<HTMLDivElement>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(Boolean(autoPlay));
  const [hasStarted, setHasStarted] = useState<boolean>(Boolean(autoPlay));
  const [thumbnailFailed, setThumbnailFailed] = useState(false);
  const [isClient, setIsClient] = useState<boolean>(false);
  const [currentOrigin, setCurrentOrigin] = useState("");
  const [playerClosed, setPlayerClosed] = useState(false);
  const [embedError, setEmbedError] = useState<number | null>(null);
  const [embedLoading, setEmbedLoading] = useState(false);
  const [cinemaPhase, setCinemaPhase] = useState<"poster" | "preparing" | "ready" | "playing">(autoPlay ? "playing" : "poster");
  const [thumbnailIndex, setThumbnailIndex] = useState(0);
  const cinemaPhaseRef = useRef<"poster" | "preparing" | "ready" | "playing">(autoPlay ? "playing" : "poster");
  const preparationTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const preparationStartedRef = useRef(false);

  const updateCinemaPhase = useCallback((phase: "poster" | "preparing" | "ready" | "playing") => {
    cinemaPhaseRef.current = phase;
    setCinemaPhase(phase);
  }, []);
  const clearProviderPlayRetries = useCallback(() => {
    playCommandTimersRef.current.forEach((timer) => clearTimeout(timer));
    playCommandTimersRef.current = [];
  }, []);
  const { user } = useAuth();

  const embedSessionRef = useRef<{ sessionId: string; nonce: string; devId: string } | null>(null);
  const embedActiveSecondsRef = useRef<number>(0);
  const embedLastClaimedSecondsRef = useRef<number>(0);

  useEffect(() => {
    setIsClient(true);
    setCurrentOrigin(window.location.origin);
  }, []);

  useEffect(() => {
    setPlayerClosed(false);
    setHasStarted(Boolean(autoPlay));
    setIsPlaying(Boolean(autoPlay));
    setThumbnailFailed(false);
    setEmbedError(null);
    setEmbedLoading(false);
    iframeLoadedRef.current = false;
    updateCinemaPhase(autoPlay ? "playing" : "poster");
    preparationStartedRef.current = false;
    if (preparationTimeoutRef.current) clearTimeout(preparationTimeoutRef.current);
    preparationTimeoutRef.current = null;
    setThumbnailIndex(0);
  }, [embedUrl, autoPlay, updateCinemaPhase]);

  useEffect(() => {
    if (!isClient) return;

    const handleEmbedMessage = (event: MessageEvent) => {
      const iframe = iframeRef.current;
      if (!iframe || event.source !== iframe.contentWindow) return;

      let expectedOrigin = "";
      try {
        expectedOrigin = new URL(iframe.src).origin;
      } catch {
        return;
      }
      // Ignore messages from unrelated frames and unexpected origins.
      if (event.origin !== expectedOrigin) return;

      let parsed: unknown = event.data;
      if (typeof parsed === "string") {
        try { parsed = JSON.parse(parsed); } catch { return; }
      }
      if (!parsed || typeof parsed !== "object") return;
      const data = parsed as Record<string, unknown>;
      const nested = data.data && typeof data.data === "object"
        ? data.data as Record<string, unknown>
        : undefined;

      const eventName = String(
        data.event ?? data.type ?? data.action ?? data.name ?? data.status ?? "",
      ).toLowerCase();
      const nestedEvent = String(nested?.event ?? nested?.type ?? "").toLowerCase();
      const providerSource = String(data.source ?? nested?.source ?? "").toLowerCase();
      const playerStatus = String(
        nested?.player_status ?? data.player_status ?? nested?.status ?? data.status ?? "",
      ).toLowerCase();
      const normalized = nestedEvent || eventName;
      const provider = getCinemaProvider(iframe.src);
      const isPlayingEvent =
        (normalized.includes("play") && !normalized.includes("pause")) ||
        playerStatus === "playing" || data.info === 1;
      const isPausedEvent =
        normalized.includes("pause") || normalized.includes("ended") ||
        playerStatus === "paused" || data.info === 0 || data.info === 2;

      // iframe load is not readiness. Only provider-originated player/media
      // events can advance the XoraTV handshake.
      const isCinemaPreparation = cinemaMode && cinemaPhaseRef.current === "preparing";
      const isCineSrcReady = normalized.includes("loadedmetadata");
      const isBingeReady =
        providerSource === "bingeapi_player" &&
        (["ready", "play", "time", "duration"].includes(normalized));
      const isVidSrcReady =
        (normalized.includes("player_event") || providerSource.includes("vidsrc")) &&
        playerStatus === "playing";
      const isYoutubeReady =
        normalized.includes("onstatechange") && Number(data.info) === 1;
      const isVimeoReady = normalized === "play" || normalized === "loaded";
      const providerReady =
        (provider === "cinesrc" && isCineSrcReady) ||
        (provider === "bingeapi" && isBingeReady) ||
        (provider === "vidsrc" && isVidSrcReady) ||
        (provider === "youtube" && isYoutubeReady) ||
        (provider === "vimeo" && isVimeoReady);

      if (isCinemaPreparation && providerReady) {
        clearProviderPlayRetries();
        if (preparationTimeoutRef.current) clearTimeout(preparationTimeoutRef.current);
        preparationTimeoutRef.current = null;
        // Stage-two Play is only a probe. Stop it as soon as the provider
        // confirms readiness; the third XoraTV tap is the actual Play action.
        try {
          const targetOrigin = new URL(iframe.src).origin;
          postCinemaPlaybackCommand(iframe.contentWindow!, targetOrigin, provider, "pause");
        } catch {
          // The branded ready state remains available; the final Play tap retries.
        }
        setIsPlaying(false);
        setEmbedLoading(false);
        updateCinemaPhase("ready");
      } else if (
        isCinemaPreparation &&
        isPlayingEvent &&
        ["vidsrc", "cinesrc", "bingeapi", "youtube", "vimeo"].includes(provider)
      ) {
        // Some providers report "playing" rather than a distinct ready event.
        // Pause immediately and keep the provider UI covered by XoraTV.
        try {
          const targetOrigin = new URL(iframe.src).origin;
          postCinemaPlaybackCommand(iframe.contentWindow!, targetOrigin, provider, "pause");
        } catch {
          // Ignore a transient cross-frame dispatch failure.
        }
        clearProviderPlayRetries();
        if (preparationTimeoutRef.current) clearTimeout(preparationTimeoutRef.current);
        preparationTimeoutRef.current = null;
        setIsPlaying(false);
        setEmbedLoading(false);
        updateCinemaPhase("ready");
      } else if (isPlayingEvent && (!cinemaMode || cinemaPhaseRef.current === "playing")) {
        setIsPlaying(true);
        setEmbedLoading(false);
      } else if (isPausedEvent) {
        setIsPlaying(false);
      }

      if (
        (data.event === "onError" && [101, 150].includes(Number(data.info))) ||
        normalized.includes("error")
      ) {
        setEmbedError(Number(data.info) || 1);
        setEmbedLoading(false);
        setIsPlaying(false);
        if (cinemaMode) onPlaybackError?.();
      }
    };
    window.addEventListener("message", handleEmbedMessage);
    return () => window.removeEventListener("message", handleEmbedMessage);
  }, [isClient, cinemaMode, onPlaybackError, clearProviderPlayRetries, updateCinemaPhase]);

  useEffect(() => {
    if (postId && isClient) {
      trackEvent({
        type: "view_start",
        postId,
        authorId,
        genre,
        feed,
      });
      const timer = setTimeout(() => {
        trackEvent({
          type: "view_3s",
          postId,
          authorId,
          genre,
          feed,
        });
      }, 3000);
      return () => clearTimeout(timer);
    }
  }, [postId, authorId, genre, feed, isClient]);

  useEffect(() => {
    if (!isClient) return;
    window.dispatchEvent(new CustomEvent("xora:watch-playback-state", { detail: { playing: isPlaying } }));
  }, [isClient, isPlaying]);

  useEffect(() => {
    if (!isClient || !isPlaying || !user || !postId) {
      return;
    }

    let isCancelled = false;
    let heartbeatInterval: NodeJS.Timeout | null = null;
    let secondsTicker: NodeJS.Timeout | null = null;

    const initEmbedSession = async () => {
      try {
        const fp = await generateDeviceFingerprint();
        const devId = fp.fingerprintId;

        const startRes = await fetch("/api/engagement/start-session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            userId: user.id,
            videoId: postId,
            deviceFingerprintId: devId,
          }),
        });

        if (startRes.ok && !isCancelled) {
          const sData = await startRes.json();
          if (sData?.ok && sData?.sessionId) {
            embedSessionRef.current = {
              sessionId: sData.sessionId,
              nonce: sData.nonce,
              devId,
            };
            window.dispatchEvent(new CustomEvent("xora:engagement-updated"));
          }
        }

        secondsTicker = setInterval(() => {
          embedActiveSecondsRef.current += 1;
        }, 1000);

        heartbeatInterval = setInterval(async () => {
          if (!embedSessionRef.current || isCancelled) return;
          const currentPlayed = embedActiveSecondsRef.current;
          const delta = currentPlayed - embedLastClaimedSecondsRef.current;

          if (delta >= 10) {
            const session = embedSessionRef.current;
            try {
              const res = await fetch("/api/engagement/heartbeat", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  sessionId: session.sessionId,
                  nonce: session.nonce,
                  accountId: user.id,
                  deviceFingerprintId: session.devId,
                  currentPlaybackSeconds: currentPlayed,
                  claimedDeltaSeconds: delta,
                  videoDurationSeconds: 7200,
                }),
              });
              if (res.ok) {
                const json = await res.json();
                if (json?.ok && json?.validationResult?.isValid) {
                  session.nonce = json.validationResult.nextNonce;
                  embedLastClaimedSecondsRef.current = currentPlayed;
                  window.dispatchEvent(new CustomEvent("xora:engagement-updated"));
                }
              }
            } catch {
              // ignore transient network error
            }
          }
        }, 10000);
      } catch (err) {
        console.warn("[EmbedPlayer] Engagement tracking init warning:", err);
      }
    };

    initEmbedSession();

    return () => {
      isCancelled = true;
      if (heartbeatInterval) clearInterval(heartbeatInterval);
      if (secondsTicker) clearInterval(secondsTicker);

      const session = embedSessionRef.current;
      const currentPlayed = embedActiveSecondsRef.current;
      const delta = currentPlayed - embedLastClaimedSecondsRef.current;

      if (session && delta >= 2 && user) {
        fetch("/api/engagement/heartbeat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId: session.sessionId,
            nonce: session.nonce,
            accountId: user.id,
            deviceFingerprintId: session.devId,
            currentPlaybackSeconds: currentPlayed,
            claimedDeltaSeconds: delta,
            videoDurationSeconds: 7200,
            isPause: true,
          }),
        })
          .then((res) => {
            if (res.ok) {
              embedLastClaimedSecondsRef.current = currentPlayed;
              window.dispatchEvent(new CustomEvent("xora:engagement-updated"));
            }
          })
          .catch(() => {});
      }
    };
  }, [isClient, isPlaying, user, postId]);

  const youtubeVideoId = embedUrl.includes("youtube")
    ? embedUrl.match(/\/embed\/([\w-]{11})/)?.[1]
    : null;
  const { config: dataSaver } = useDataSaver();
  const youtubeWatchUrl = youtubeVideoId ? `https://www.youtube.com/watch?v=${youtubeVideoId}` : null;
  const thumbnailCandidates = youtubeVideoId ? [
    `https://img.youtube.com/vi/${youtubeVideoId}/maxresdefault.jpg`,
    `https://img.youtube.com/vi/${youtubeVideoId}/sddefault.jpg`,
    `https://img.youtube.com/vi/${youtubeVideoId}/mqdefault.jpg`,
  ] : [];
  let embedSrc = embedUrl;
  if (cinemaMode && youtubeVideoId) {
    embedSrc = `https://www.youtube-nocookie.com/embed/${youtubeVideoId}?autoplay=0&playsinline=1&rel=0&controls=1&enablejsapi=1${currentOrigin ? `&origin=${encodeURIComponent(currentOrigin)}` : ""}`;
  }
  if (!(cinemaMode && youtubeVideoId) && !embedSrc.includes("enablejsapi=1") && !embedSrc.includes("/api/stream/embed/")) {
    embedSrc += (embedSrc.includes("?") ? "&" : "?") + "enablejsapi=1";
  }
  if (!(cinemaMode && youtubeVideoId) && currentOrigin && !embedSrc.includes("origin=") && !embedSrc.includes("/api/stream/embed/")) {
    embedSrc += `&origin=${encodeURIComponent(currentOrigin)}`;
  }
  if (embedSrc.includes("vimeo.com")) {
    if (!/[?&]api=1(?:&|$)/.test(embedSrc)) embedSrc += "&api=1";
    if (!/[?&]player_id=/.test(embedSrc)) embedSrc += "&player_id=xora-cinema-player";
  }
  if (!cinemaMode && dataSaver.maxBitrateKbps <= 667) {
    if (embedSrc.includes("youtube.com") || embedSrc.includes("youtube-nocookie.com")) {
      if (!embedSrc.includes("vq="))
        embedSrc +=
          (embedSrc.includes("?") ? "&" : "?") + "vq=medium&playsinline=1&modestbranding=1";
    } else if (embedSrc.includes("vimeo.com")) {
      if (!embedSrc.includes("quality="))
        embedSrc += (embedSrc.includes("?") ? "&" : "?") + "quality=360p&dnt=1";
    }
  }
  if (!cinemaMode) {
    if (hasStarted) {
      if (embedSrc.includes("autoplay=0")) {
        embedSrc = embedSrc.replace("autoplay=0", "autoplay=1");
      } else if (!embedSrc.includes("autoplay=1")) {
        embedSrc += (embedSrc.includes("?") ? "&" : "?") + "autoplay=1";
      }
    } else if (embedSrc.includes("autoplay=1")) {
      embedSrc = embedSrc.replace("autoplay=1", "autoplay=0");
    } else if (!embedSrc.includes("autoplay=0")) {
      embedSrc += (embedSrc.includes("?") ? "&" : "?") + "autoplay=0";
    }
  } else if (!embedSrc.includes("autoplay=0")) {
    // Keep all cinematic providers paused until XoraTV's third tap.
    embedSrc += (embedSrc.includes("?") ? "&" : "?") + "autoplay=0";
  }

  const togglePlayState = useCallback(
    () => {
      const iframe = iframeRef.current;
      if (!iframe || !iframe.contentWindow) return;

      const nextPlaying = !isPlaying;
      setIsPlaying(nextPlaying);

      try {
        const targetWindow = iframe.contentWindow;
        const targetOrigin = new URL(iframe.src).origin;
        postCinemaPlaybackCommand(
          targetWindow,
          targetOrigin,
          getCinemaProvider(iframe.src),
          nextPlaying ? "play" : "pause",
        );
      } catch (err) {
        console.warn("[EmbedPlayer] Provider playback dispatch notice:", err);
      }
    },
    [isPlaying],
  );

  const sendAutomaticProviderPlay = useCallback(() => {
    const iframe = iframeRef.current;
    if (!cinemaMode || cinemaPhaseRef.current !== "preparing" || !iframe?.contentWindow) return;
    let targetOrigin = "";
    try {
      targetOrigin = new URL(iframe.src).origin;
    } catch {
      return;
    }
    const provider = getCinemaProvider(iframe.src);
    if (provider === "twoembed" || provider === "other") return;
    // Keep the stage-two probe silent while XoraTV waits for the media-ready event.
    postCinemaPlaybackCommand(iframe.contentWindow, targetOrigin, provider, "mute");
    postCinemaPlaybackCommand(iframe.contentWindow, targetOrigin, provider, "play");
  }, [cinemaMode]);

  useEffect(() => {
    clearProviderPlayRetries();
    if (!cinemaMode || cinemaPhase !== "preparing" || !hasStarted) return;
    preparationStartedRef.current = false;
    // Retry the provider's documented Play command only while XoraTV's
    // branded preparation screen remains in front of the iframe.
    const retryDelays = [0, 350, 900, 1800, 3000];
    playCommandTimersRef.current = retryDelays.map((delay) =>
      setTimeout(() => {
        if (iframeLoadedRef.current && cinemaPhaseRef.current === "preparing") {
          preparationStartedRef.current = true;
          sendAutomaticProviderPlay();
        }
      }, delay),
    );
    preparationTimeoutRef.current = setTimeout(() => {
      if (cinemaPhaseRef.current !== "preparing") return;
      clearProviderPlayRetries();
      setEmbedLoading(false);
      setEmbedError(2);
      onPlaybackError?.();
    }, 22000);
    return () => {
      clearProviderPlayRetries();
      if (preparationTimeoutRef.current) clearTimeout(preparationTimeoutRef.current);
      preparationTimeoutRef.current = null;
    };
  }, [cinemaMode, cinemaPhase, hasStarted, embedUrl, clearProviderPlayRetries, sendAutomaticProviderPlay, onPlaybackError]);

  useEffect(() => {
    if (!cinemaMode) return;
    const handleExternalToggle = () => togglePlayState();
    window.addEventListener("xora:watch-playback-toggle", handleExternalToggle);
    return () => window.removeEventListener("xora:watch-playback-toggle", handleExternalToggle);
  }, [cinemaMode, togglePlayState]);

  return (
    <div
      ref={playerContainerRef}
      className={cn(
        "group relative overflow-hidden bg-black flex items-center justify-center select-none",
        vertical
          ? "aspect-[9/16] max-h-[85vh] mx-auto w-full max-w-sm rounded-2xl"
          : cinemaMode ? "h-full w-full rounded-none" : "aspect-video w-full h-full rounded-2xl md:rounded-3xl",
        className,
      )}
    >
      {!cinemaMode ? <div className="pointer-events-none absolute left-3 top-3 z-20 max-w-[calc(100%-4.5rem)]">
        <span className="block max-w-full truncate rounded-full border border-white/25 bg-black/65 px-2.5 py-1 text-[10px] font-bold tracking-wide text-white backdrop-blur-md">
          4K HD
        </span>
      </div> : null}

      {!cinemaMode && !playerClosed ? (
        <button
          type="button"
          onClick={() => {
            setIsPlaying(false);
            setPlayerClosed(true);
            onClose?.();
          }}
          aria-label="Close player"
          title="Close player"
          className="absolute right-3 top-3 z-40 grid size-11 place-items-center rounded-full border border-white/20 bg-black/80 text-white shadow-lg backdrop-blur-md transition hover:bg-black"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      ) : null}
      {!cinemaMode && playerClosed ? (
        <div className="absolute inset-0 z-30 grid place-items-center bg-black p-4 text-center text-white">
          <div>
            <p className="font-semibold">Player closed</p>
            <button
              type="button"
              onClick={() => setPlayerClosed(false)}
              className="mt-3 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-xs font-semibold hover:bg-white/15"
            >
              Reopen player
            </button>
          </div>
        </div>
      ) : embedError && cinemaMode ? (
        <div className="absolute inset-0 grid place-items-center bg-[#1E1713] p-5 text-center text-white">
          <div className="max-w-xs">
            <p className="text-base font-semibold">This video can’t play here</p>
            <p className="mt-2 text-sm leading-6 text-white/70">The video owner has disabled playback on other websites. You can continue on YouTube.</p>
            {youtubeWatchUrl ? <a href={youtubeWatchUrl} target="_blank" rel="noopener noreferrer" className="mt-5 inline-flex min-h-11 items-center justify-center rounded-full bg-gradient-to-r from-[#C0583A] to-[#9C3F27] px-5 text-sm font-semibold text-white">Open on YouTube</a> : null}
          </div>
        </div>
      ) : !hasStarted ? (
        <div className="absolute inset-0 overflow-hidden bg-[#14100E]">
          {youtubeVideoId && !thumbnailFailed && thumbnailCandidates[thumbnailIndex] ? (
            <img
              src={thumbnailCandidates[thumbnailIndex]}
              alt=""
              width={1280}
              height={720}
              loading="lazy"
              onLoad={(event) => {
                if (event.currentTarget.naturalWidth >= 640) return;
                if (thumbnailIndex < thumbnailCandidates.length - 1) setThumbnailIndex((index) => index + 1);
                else setThumbnailFailed(true);
              }}
              onError={() => {
                if (thumbnailIndex < thumbnailCandidates.length - 1) setThumbnailIndex((index) => index + 1);
                else setThumbnailFailed(true);
              }}
              className="h-full w-full object-cover"
              style={{ aspectRatio: "16 / 9" }}
            />
          ) : !youtubeVideoId && externalPoster ? (
            <img src={externalPoster} alt="" className="h-full w-full object-cover" loading="eager" />
          ) : (
            <div className="h-full w-full bg-gradient-to-br from-[#5A382B] via-[#2A1F1A] to-[#17120F]" />
          )}
          {!cinemaMode ? <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/75 to-transparent" /> : null}
          <button
            type="button"
            onClick={async (event) => {
              if (cinemaMode && onBeforeFirstPlay) {
                const handled = await onBeforeFirstPlay(playerContainerRef.current ?? event.currentTarget);
                if (handled) return;
              }
              setEmbedError(null);
              setEmbedLoading(true);
              setHasStarted(true);
              setIsPlaying(false);
              iframeLoadedRef.current = false;
              preparationStartedRef.current = false;
              if (cinemaMode) updateCinemaPhase("preparing");
            }}
            aria-label="Play video"
            className="press absolute inset-0 grid place-items-center"
          >
            <span className={cn("grid place-items-center rounded-full text-white shadow-[0_12px_34px_rgba(0,0,0,.45)]", cinemaMode ? "size-[76px] bg-gradient-to-br from-[#C0583A] to-[#9C3F27]" : "size-16 border border-white/45 bg-white/20 backdrop-blur-xl")}>
              <Play className="ml-1 size-7 fill-current" aria-hidden="true" />
            </span>
          </button>
        </div>
      ) : isClient ? (
        <iframe
          ref={iframeRef}
          src={embedSrc}
          title={title}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          sandbox={cinemaMode ? "allow-scripts allow-same-origin allow-forms allow-presentation" : undefined}
          allowFullScreen
          loading="eager"
          referrerPolicy="strict-origin-when-cross-origin"
          className={cn(
            "h-full w-full border-0 pointer-events-auto",
            cinemaMode ? "rounded-none" : "rounded-2xl",
            cinemaMode && cinemaPhase !== "playing" && "opacity-0",
          )}
          onError={() => {
            if (cinemaMode) {
              setEmbedLoading(false);
              onPlaybackError?.();
            }
          }}
          onLoad={() => {
            if (cinemaMode) {
              // A frame load only means the document arrived. Keep the
              // branded cover in place until a provider event confirms ready.
              iframeLoadedRef.current = true;
              if (cinemaPhaseRef.current === "preparing" && !preparationStartedRef.current) {
                preparationStartedRef.current = true;
                sendAutomaticProviderPlay();
              }
            }
            const target = iframeRef.current?.contentWindow;
            if (target && cinemaMode && youtubeVideoId) {
              const targetOrigin = new URL(iframeRef.current!.src).origin;
              target.postMessage(JSON.stringify({ event: "command", func: "addEventListener", args: ["onStateChange"] }), targetOrigin);
              target.postMessage(JSON.stringify({ event: "command", func: "addEventListener", args: ["onError"] }), targetOrigin);
            }
          }}
        />
      ) : (
        <div className="h-full w-full flex items-center justify-center bg-black/90 text-xs text-white/40">
          Loading Cinema Player...
        </div>
      )}

      {cinemaMode && hasStarted && cinemaPhase === "preparing" && !embedError ? (
        <div className="absolute inset-0 z-30 grid place-items-center bg-[#17120F] px-6 text-center text-white" role="status" aria-label="Preparing video">
          <div className="flex max-w-sm flex-col items-center">
            <span className="mb-5 grid size-14 place-items-center rounded-2xl border border-white/15 bg-white/[0.06] text-sm font-black tracking-[0.18em] text-[#F1B19B]">X</span>
            <span className="mb-3 size-8 animate-spin rounded-full border-[3px] border-white/15 border-t-[#C0583A]" />
            <p className="text-xs font-extrabold tracking-[0.28em] text-[#E7A18A]">XORATV CINEMA</p>
            <p className="mt-2 text-sm text-white/70">Preparing your video…</p>
          </div>
        </div>
      ) : null}

      {cinemaMode && hasStarted && cinemaPhase === "ready" && !embedError ? (
        <div className="absolute inset-0 z-30 grid place-items-center bg-[#17120F] px-6 text-center text-white">
          <div className="flex max-w-sm flex-col items-center">
            <span className="mb-5 grid size-14 place-items-center rounded-2xl border border-[#C0583A]/50 bg-[#C0583A]/15 text-sm font-black tracking-[0.18em] text-[#F1B19B]">X</span>
            <p className="text-xs font-extrabold tracking-[0.28em] text-[#E7A18A]">XORATV CINEMA</p>
            <h3 className="mt-3 text-xl font-semibold">Your video is ready</h3>
            <p className="mt-2 text-sm text-white/65">Tap Play to begin watching.</p>
            <button
              type="button"
              onClick={() => {
                const iframe = iframeRef.current;
                if (!iframe?.contentWindow) return;
                try {
                  const targetOrigin = new URL(iframe.src).origin;
                  const provider = getCinemaProvider(iframe.src);
                  postCinemaPlaybackCommand(iframe.contentWindow, targetOrigin, provider, "unmute");
                  postCinemaPlaybackCommand(iframe.contentWindow, targetOrigin, provider, "play");
                  setIsPlaying(true);
                  setEmbedLoading(false);
                  updateCinemaPhase("playing");
                } catch {
                  setEmbedError(2);
                  onPlaybackError?.();
                }
              }}
              className="mt-6 inline-flex min-h-12 items-center gap-2 rounded-full bg-gradient-to-r from-[#C0583A] to-[#9C3F27] px-7 text-sm font-bold text-white shadow-[0_10px_28px_rgba(156,63,39,.3)] transition active:scale-[.98]"
            >
              <Play className="size-4 fill-current" /> Play
            </button>
          </div>
        </div>
      ) : null}

      {!cinemaMode && !playerClosed && hasStarted && !isPlaying ? (
        <button
          type="button"
          onClick={(event) => { event.stopPropagation(); togglePlayState(); }}
          aria-label="Play video"
          className="press absolute inset-0 z-30 grid place-items-center bg-black/10"
        >
          <span className="grid size-14 place-items-center rounded-full border border-white/40 bg-[rgba(255,253,250,0.25)] text-white shadow-lg backdrop-blur-[12px]">
            <Play className="ml-0.5 size-6 fill-current" aria-hidden="true" />
          </span>
        </button>
      ) : null}
    </div>
  );
}
