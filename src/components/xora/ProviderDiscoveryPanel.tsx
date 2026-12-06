import { useState, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Search,
  Loader2,
  CheckCircle2,
  Globe,
  Play,
  ExternalLink,
  Waves,
  Compass,
  Send,
  AlertCircle,
  RefreshCw,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import {
  searchAllProvidersWithStatus,
  saveCandidatesBatchToRtdb,
  getCrawlerCandidatesFromRtdb,
  publishCandidate,
  removeCrawlerCandidate,
  type ProviderCandidate,
  type ProviderType,
  type ProviderExecutionStatus,
} from "@/integrations/providers";
import type { FeedType } from "@/integrations/firebase/types";
import { duration as fmtDuration } from "@/lib/format";
import { Button } from "@/components/ui/button";

const QUICK_QUERIES = [
  { label: "Deep Sea", query: "deep sea", provider: "noaa" as const },
  { label: "ROV Exploration", query: "rov exploration dive", provider: "noaa" as const },
  { label: "Hydrothermal Vents", query: "hydrothermal vent", provider: "noaa" as const },
  { label: "Marine Life", query: "marine life cusk eel squid", provider: "noaa" as const },
  { label: "Deep Corals", query: "deep sea coral sponge", provider: "noaa" as const },
  { label: "Shipwrecks", query: "shipwreck exploration", provider: "noaa" as const },
  {
    label: "Science & Nature",
    query: "deep sea science documentary",
    provider: "youtube" as const,
  },
];

export function ProviderDiscoveryPanel() {
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("deep sea exploration");
  const [selectedProviders, setSelectedProviders] = useState<ProviderType[]>([
    "noaa",
    "youtube",
    "vimeo",
  ]);
  const [targetFeed, setTargetFeed] = useState<FeedType>("home");
  const [searching, setSearching] = useState(false);
  const [candidates, setCandidates] = useState<ProviderCandidate[]>([]);
  const [providerStatuses, setProviderStatuses] = useState<ProviderExecutionStatus[]>([]);
  const [publishingId, setPublishingId] = useState<string...[truncated]