import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  Plus,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { commerceFetch } from "@/lib/commerce";
import { GoldenGooseCallbackInspector } from "@/components/xora/GoldenGooseCallbackInspector";
type Offer = { offerKey: string; title: string; campaignCode: string; active: boolean };
type Click = {
  click_id: string;
  offer_key: string;
  status: string;
  created_at: string;
  payout_minor?: number | null;
  currency?: string;
  offer_title?: string | null;
  is_share_seed?: number;
};
type Diagnostic = {
  requestId: string;
  receivedAt: string;
  diagnosticCode: string;
  diagnosticMessage: string;
  processingStatus: string;
  clickId: string;
  eventType: string | null;
  offerId: string | null;
  partnerEventId: string | null;
  unknownParameters: string[];
  rawFields: Record<string, string>;
  normalizedFields: Record<string, unknown>;
  rawBodyTruncated?: boolean;
};
type Dashboard = {
  ok: true;
  stats: {
    clicks: number;
    verifiedConversions: number;
    creatorCommissionPercent: number;
    payableCommissionMinor: number;
  };
  recent: Click[];
  postbackDiagnostics?: Diagnostic[];
  callbackInboxSummary?: { received: number; needsReview: number };
};
const issueStatuses = new Set(["needs_review", "unmatched", "pending_payout"]);
const usd = (minor: number) =>
  "$" +
  (Math.max(0, Number(minor || 0)) / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
export function GoldenGoosePanel() {
  const [offerKey, setOfferKey] = useState("");
  const [shareUrl, setShareUrl] = useState("");
  const [directUrl, setDirectUrl] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState("");
  const [cli...[truncated]