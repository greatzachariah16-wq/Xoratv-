import { useCallback, useEffect, useRef, useState } from "react";
import {
  addNativeVlcListener,
  closeNativeVlc,
  openNativeVlc,
  isNativeVlcPlatform,
  updateNativeVlcBounds,
  toggleNativeVlcPlayback,
} from "@/lib/native-vlc";
import {
  Gauge,
  Heart,
  Info,
  Share2,
  Maximize2,
  Minimize2,
  Loader2,
  Play,
  Smartphone,
  Volume2,
  VolumeX,
  X,
  Tv,
} from "lucide-react";
import { resolveMediaUrl, useSignedUrl } from "@/lib/media";
import { getOriginalVideoUrl, get240pDeliveryUrl } from "@/lib/cloudinary";
import { duration as fmtDuration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { parseEmbedInfo } from "@/integrations/providers/embed";
import { trackEvent } from "@/lib/events";
import type { FeedType } from "@/integrations/firebase/types";
import {
  recordPlaybackConsumption,
  getOptimizedImageUrlWithConfig,
  useDataSaver,
} from "@/lib/data-saver";
import { useAuth } from "@/hooks/useAuth";
import { generateDeviceFingerprint } from "@/lib/fraud/fingerprint";
import { useOrientation } from "@/hooks/useOrientation";
import { ProviderEmbedPlayer } from "./ProviderEmbedPlayer";
import { CinemaLoader } from "./CinemaLoader";
import {
  markPlaybackStartup,
  recordPlaybackTelemetry,
  startPlaybackTelemetry,
} from "@/lib/playback-telemetry";

const CINEMA_STARTUP_CONFIRMATION_MS = 120_000;
const CINEMA_RECOVERY_INTERVAL_MS = 5_000;

type Props = {
  mediaPath?: string | null;
  posterPath?: string | null;
  /** Direct https URL for externally hosted (discovered) videos. */
  externalUrl?: string | null;
  /** Direct https thumbnail URL for externally hosted videos. */
  externalPoster?: string | null;
  source?: string | null;
  streamUrl?: string | null;
  /** Android-only proxied URL for LibVLC; web playback keeps using streamUrl. */
  nativeStreamUrl?: string | null;
  /** Use the shared native LibVLC surface for supported non-live streams. */
  nativeVlc?: boolean;
  /** Send the original media URL straight to LibVLC w...[truncated]