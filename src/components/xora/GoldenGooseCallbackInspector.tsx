import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronRight, Clock3, Copy, Pause, Play, RefreshCw, Search, X } from "lucide-react";
import { commerceFetch } from "@/lib/commerce";

type InspectorMode = "creator" | "admin";
type CallbackRow = {
  id: string;
  time: string;
  status: string;
  event: string | null;
  clickId: string | null;
  shortClickId: string;
  partnerEventId: string | null;
  profit: number | string | null;
  offer: string | null;
  creatorName?: string | null;
  creatorId?: string | null;
};
type CallbackDetail = CallbackRow & {
  requestId: string;
  method: string;
  contentType: string | null;
  requestPath: string;
  rawQueryString: string | null;
  query: Record<string, string>;
  headers: Record<string, string>;
  rawBody: string;
  rawBodyTruncated: boolean;
  normalized: Record<string, unknown>;
  rawFields: Record<string, string>;
  unknownFields: string[];
  diagnosticCode: string;
  diagnosticMessage: string;
  response: { status: number; text: string };
  click: null | {
    clickId: string;
    creatorId: string;
    creatorName: string;
    offer: string;
    createdAt: string;
    status: string;
    payoutMinor: number;
    currency: string;
  };
  timeline: Array<{
    requestId: string;
    time: string;
    event: string;
    status: string;
    code: string;
    responseStatus: number;
    responseText: string;
  }>;
};
const statuses = [
  ["all", "All"],
  ["converted", "Converted"],
  ["pending", "Pending"],
  ["needs_review", "Needs review"],
  ["unmatched", "Unmatched"],
  ["duplicate", "Duplicate"],
] as const;
const ranges = ["1h", "24h", "7d"] as const;
const statusLabel = (s: string) =>
  (
    ({
      converted: "Converted",
      pending: "Pending",
      needs_review: "Needs review",
      unmatched: "Unmatched",
      duplicate: "Duplicate",
      cancelled: "Cancelled",
      recorded: "Recorded",
    }) as Record<string, string>...[truncated]