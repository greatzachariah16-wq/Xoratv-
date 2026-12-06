import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Capacitor } from "@capacitor/core";
import { Network } from "@capacitor/network";
import {
  ArrowRight,
  CalendarClock,
  Clock3,
  Crown,
  Globe2,
  Radio,
  RefreshCw,
  Search,
  WifiOff,
  Heart,
  Share2,
  RotateCw,
} from "lucide-react";
import { AppShell } from "@/components/xora/AppShell";
import {
  LiveChannelEmptyStage,
  NativeVideoPlayer,
  VideoPlayer,
} from "@/components/xora/VideoPlayer";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { CpxLiveTvGate } from "@/components/commerce/CpxLiveTvGate";
import {
  formatMetadataLabel,
  getChannelCountryCode,
  getChannelDisplayName,
  getChannelQuality,
  getCountryFlag,
  getCountryName,
} from "@/components/xora/XSportsComponents";
import {
  isNativeVlcPlatform,
  resolveNativeVlcPlayback,
  type NativeVlcCandidate,
} from "@/lib/native-vlc";
import { usePlayerPrefs } from "@/hooks/usePlayerPrefs";
import { getCountryRankedGroups } from "@/lib/country-ranking";
import { useLandscapeMode } from "@/hooks/useOrientation";
import "@/styles/tv-live.css";

type Channel = {
  id: string;
  name: string;
  logo?: string;
  country?: string;
  categories: string[];
  streamUrl: string;
  quality?: string | null;
  labels: string[];
  score?: number;
  provider?: "nexus" | "iptv-org";
  userAgent?: string;
  referrer?: string;
};

type Programme = {
  id: string;
  title: string;
  description?: string;
  start: string;
  stop: string;
  isLive: boolean;
};

type CachedChannelList = {
  savedAt: number;
  channels: Channel[];
};

const CACHE_DB = "xoratv-live-tv";
const CACHE_STORE = "channel-lists";
const CACHE_VERSION = 1;

function cacheKey(query: string, category: string) {
  return query || category ? "filtered:" + category + ":" + query.trim...[truncated]