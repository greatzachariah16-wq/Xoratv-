/**
 * IPTV Nexus provider for XoraTV Live TV.
 *
 * Nexus is a free, static, CDN-served IPTV index built on IPTV-org. It adds
 * stream health scoring and a channel-matched XMLTV EPG, which is what XoraTV
 * needs for a NOW / NEXT / upcoming TV experience.
 */

const NEXUS_BASE = "https://dearbulut.github.io/iptv";
const CHANNELS_TTL_MS = 10 * 60 * 1000;
const GUIDE_TTL_MS = 30 * 60 * 1000;

type NexusStream = {
  url?: string;
  title?: string;
  quality?: string | null;
  rank?: number;
  referrer?: string | null;
  user_agent?: string | null;
  health?: { status?: string; score?: number };
};

type NexusChannel = {
  id: string;
  name: string;
  country?: string | null;
  categories?: string[];
  languages?: string[];
  logo?: string | null;
  score?: number;
  online?: boolean;
  best_quality?: string | null;
  streams?: NexusStream[];
};

export type NexusTvChannel = {
  id: string;
  name: string;
  country?: string;
  categories: string[];
  logo?: string;
  streamUrl: string;
  quality?: string | null;
  referrer?: string | null;
  userAgent?: string | null;
  score?: number;
};

export type NexusProgramme = {
  id: string;
  channelId: string;
  title: string;
  description?: string;
  start: string;
  stop: string;
  isLive: boolean;
};

let channelsCache: { channels: NexusChannel[]; expiresAt: number } | null = null;
let channelsLoading: Promise<NexusChannel[]> | null = null;
const guideCache = new Map<string, { xml: string; expiresAt: number }>();

function decodeXml(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .trim();
}

function xmlTag(block: string, tag: string): string {
  const match = block.match(
    new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">", "i"),
  );
  return match ...[truncated]