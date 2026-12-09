import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, Check, ChevronDown, ChevronRight, Copy, MousePointer2, Pause, Play, RefreshCw, Search, X } from "lucide-react";
import { commerceFetch } from "@/lib/commerce";
import { toast as notify } from "sonner";
import { copyText } from "@/components/xora/ui/clipboard";
import { ActionButton } from "@/components/xora/ui/ActionButton";
import { Collapsible, CollapsibleTrigger } from "@/components/ui/collapsible";
import { GG_STATUS, GG_DESCRIPTION, GG_NEXT_STEP, ago as ggAgo } from "@/components/xora/golden-goose-ui";
import { StatusChip } from "@/components/xora/golden-goose-status-chip";

type InspectorMode = "creator" | "admin";
type CallbackRow = {
  id: string;
  kind?: "click" | "callback";
  rowId?: number;
  entryType?: string | null;
  requestId?: string | null;
  time: string;
  status: string;
  diagnosticCode?: string | null;
  event: string | null;
  clickId: string | null;
  shortClickId: string;
  partnerEventId: string | null;
  profit: number | string | null;
  offer: string | null;
  creatorName?: string | null;
  creatorId?: string | null;
};
type ClickActivityDetail = {
  ok: true;
  click: Record<string, unknown>;
  callbacks: CallbackDetail[];
  timeline: Array<{ kind: string; time: string; status: string; event?: string }>;
  adminActions?: Array<{ actionId: string; action: string; amountMinor: number | null; reason?: string; note?: string; time: string | null }>;
};
type CallbackActivityDetail = { ok: true; detail: CallbackDetail };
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
    creatorCommissionMinor?: number;
    releasedMinor?: number;
    pendingMinor?: number;
    onHoldMinor?: number;
    entryType?: string | null;
    userAgent?: string | null;
    country?: string | null;
    referrer?: string | null;
    outboundUrl?: string | null;
    requestEvidence?: { method: string; path: string; query: Record<string, string>; headers: Record<string, string>; response: { status: number; text: string }; time: string | null };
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
  ["clicked", "Opened"],
  ["converted", "Sale confirmed · awaiting release"],
  ["pending", "Lead received · waiting for confirmation"],
  ["needs_review", "Under review"],
  ["unmatched", "Unmatched"],
  ["duplicate", "Duplicate (ignored)"],
] as const;
const ranges = ["1h", "24h", "7d"] as const;
const statusLabel = (s: string) =>
  ({
    clicked: "Opened",
    pending: "Lead received · waiting for confirmation",
    converted: "Sale confirmed · awaiting release",
    held: "On hold",
    cancelled: "Cancelled",
    needs_review: "Under review",
    forfeited: "Not eligible",
    duplicate: "Duplicate (ignored)",
    unmatched: "Unmatched",
    recorded: "Recorded",
    received: "Received",
    processing_error: "Under review",
  } as Record<string, string>)[s] || s.replaceAll("_", " ");
const money = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return "—";
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
export function GoldenGooseCallbackInspector({
  mode,
  focusClickId,
  directLink,
  initialStatus = "all",
  commissionPercent: commissionPercentProp = 25,
}: {
  mode: InspectorMode;
  focusClickId?: string;
  directLink?: string;
  initialStatus?: string;
  commissionPercent?: number;
}) {
  const isCreator = mode === "creator";
  const commissionPercent = commissionPercentProp ?? 25;
  const [status, setStatus] = useState(initialStatus);
  const [eventFilter, setEventFilter] = useState("all");
  const [range, setRange] = useState<(typeof ranges)[number]>("24h");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [activeTab, setActiveTab] = useState<"request" | "response" | "normalized">("request");
  const [paused, setPaused] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [manualCopyText, setManualCopyText] = useState("");
  const [copiedLabel, setCopiedLabel] = useState("");
  const [adminReason, setAdminReason] = useState("");
  const [manualProfit, setManualProfit] = useState("");
  const [adminBusy, setAdminBusy] = useState(false);
  const [freshIds, setFreshIds] = useState<Set<string>>(new Set());
  const previousIds = useRef<Set<string> | null>(null);
  const lastFocusId = useRef("");
  const [lastUpdated, setLastUpdated] = useState(Date.now());
  const [clock, setClock] = useState(Date.now());
  const [kind, setKind] = useState("all");
  const [moreFilters, setMoreFilters] = useState(false);
  const [entryType, setEntryType] = useState("all");
  const [scrolledDown, setScrolledDown] = useState(false);
  const [justUpdated, setJustUpdated] = useState(false);
  const [newestClicksOpen, setNewestClicksOpen] = useState(true);
  const [olderClicksOpen, setOlderClicksOpen] = useState(false);
  const [callbacksOpen, setCallbacksOpen] = useState(true);
  const [activityRecordsOpen, setActivityRecordsOpen] = useState(false);
  const activityRecordsContentId = useId();
  const detailCloseRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const queryString = new URLSearchParams({
    status,
    event: eventFilter,
    q: search,
    range,
    kind,
  }).toString();
  const listQuery = useQuery({
    queryKey: ["golden-goose", "callback-inspector", mode, status, range, search, kind, eventFilter],
    queryFn: () =>
      commerceFetch<{
        ok: true;
        rows: CallbackRow[];
        counts: Record<string, number>;
        receiverHealth?: { lastCallbackAt: string | null; processingErrors24h: number };
        creatorTotals?: Array<{ creator_id: string; creator_name: string; received: number; leads?: number; converted: number; released_minor?: number; pending_minor?: number; on_hold_minor?: number; reports?: number }>;
      }>(
        (mode === "admin" ? "/api/gg/admin/activity" : "/api/gg/creator-activity") +
          "?" +
          queryString,
      ),
    refetchInterval: () =>
      !paused && typeof document !== "undefined" && document.visibilityState === "visible"
        ? 5000
        : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  });
  const selectedClickId = selectedId.startsWith("click:") ? selectedId.slice(6) : "";
  const selectedCallbackId = selectedId.startsWith("callback:") ? selectedId.slice(9) : selectedId;
  const detailQuery = useQuery<ClickActivityDetail | CallbackActivityDetail>({
    queryKey: ["golden-goose", "activity-detail", selectedId],
    queryFn: () => selectedClickId
      ? commerceFetch<ClickActivityDetail>("/api/gg/clicks/" + encodeURIComponent(selectedClickId))
      : commerceFetch<CallbackActivityDetail>(
          "/api/gg/callbacks/" + encodeURIComponent(selectedCallbackId),
        ),
    enabled: Boolean(selectedId),
  });
  useEffect(() => {
    setMounted(true);
  }, []);
  useEffect(() => {
    if (listQuery.dataUpdatedAt) setLastUpdated(listQuery.dataUpdatedAt);
  }, [listQuery.dataUpdatedAt]);
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!selectedId) return;
    const previousOverflow = document.body.style.overflow;
    const lockPageScroll = window.matchMedia("(max-width: 767px)").matches;
    if (lockPageScroll) document.body.style.overflow = "hidden";
    detailCloseRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setSelectedId(""); return; }
      if (event.key === "Tab") {
        const dialog = document.querySelector<HTMLElement>("[data-gg-detail-dialog]");
        const focusable = dialog ? Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],input:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')) : [];
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      if (lockPageScroll) document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [selectedId]);
  const rows = useMemo(() => listQuery.data?.rows || [], [listQuery.data?.rows]);
  useEffect(() => {
    const current = new Set(rows.map((row) => row.id));
    const previous = previousIds.current;
    previousIds.current = current;
    if (previous) {
      const added = new Set([...current].filter((id) => !previous.has(id)));
      if (added.size) {
        setFreshIds(added);
        const timer = window.setTimeout(() => setFreshIds(new Set()), 6000);
        const firstNewClick = rows.find((row) => added.has(row.id) && row.kind === "click");
        if (firstNewClick?.clickId) {
          const id = firstNewClick.clickId;
          notify.info("New click · " + id.slice(0, 8) + "…" + id.slice(-4), {
            action: { label: "Copy", onClick: () => void copy(id, "Click ID") },
          });
        }
        return () => window.clearTimeout(timer);
      }
    }
  }, [rows]);
  useEffect(() => {
    if (!focusClickId || lastFocusId.current === focusClickId) return;
    lastFocusId.current = focusClickId;
    setSearch(focusClickId);
  }, [focusClickId]);
  useEffect(() => {
    if (!focusClickId) return;
    const match = rows.find((row) => row.clickId === focusClickId);
    if (match && selectedId !== match.id) setSelectedId(match.id);
  }, [focusClickId, rows, selectedId]);
  const summary = listQuery.data?.counts || {};
  const clickDetail = selectedClickId && detailQuery.data && "click" in detailQuery.data
    ? detailQuery.data
    : null;
  const callbackDetailData = detailQuery.data && "detail" in detailQuery.data
    ? detailQuery.data.detail
    : null;
  const clickRecord = clickDetail?.click as Record<string, unknown> | undefined;
  const clickRequest = (clickRecord?.requestEvidence || {}) as Record<string, unknown>;
  const detail: CallbackDetail | undefined = callbackDetailData || (clickRecord ? {
    id: "click:" + String(clickRecord.click_id),
    requestId: "",
    kind: "click",
    rowId: 0,
    time: String(clickRecord.created_at || ""),
    status: String(clickRecord.status || "clicked"),
    event: null,
    clickId: String(clickRecord.click_id || ""),
    shortClickId: String(clickRecord.click_id || ""),
    partnerEventId: null,
    profit: null,
    offer: String(clickRecord.offer_title || clickRecord.offer_key || ""),
    method: String(clickRequest.method || "GET"),
    contentType: null,
    requestPath: String(clickRequest.path || "/gg/direct/"),
    rawQueryString: null,
    query: (clickRequest.query as Record<string, string>) || {},
    headers: (clickRequest.headers as Record<string, string>) || {},
    rawBody: "",
    rawBodyTruncated: false,
    normalized: {
      clickId: String(clickRecord.click_id || ""), entryType: String(clickRecord.entry_type || ""),
      status: String(clickRecord.status || "clicked"), openedAt: String(clickRecord.created_at || ""),
      referrer: String(clickRecord.referrer || ""), outboundUrl: String(clickRecord.outboundUrl || ""),
    },
    rawFields: {},
    unknownFields: [],
    diagnosticCode: "click_created",
    diagnosticMessage: "The visitor opened this promotion link. No partner callback has arrived yet.",
    response: (clickRequest.response as { status: number; text: string }) || { status: 302, text: "302 redirect recorded" },
    click: {
      clickId: String(clickRecord.click_id || ""),
      creatorId: String(clickRecord.creator_id || ""),
      creatorName: String(clickRecord.creator_name || ""),
      offer: String(clickRecord.offer_title || clickRecord.offer_key || ""),
      createdAt: String(clickRecord.created_at || ""),
      status: String(clickRecord.status || "clicked"),
      payoutMinor: Number(clickRecord.payout_minor || 0),
      currency: String(clickRecord.currency || "USD"),
      creatorCommissionMinor: Number(clickRecord.creatorCommissionMinor || 0),
      releasedMinor: Number(clickRecord.released_minor || 0),
      pendingMinor: Math.max(0, Number(clickRecord.creatorCommissionMinor || 0) - Number(clickRecord.released_minor || 0)),
      onHoldMinor: Number(clickRecord.hold_flag || 0) === 1 ? Math.max(0, Number(clickRecord.creatorCommissionMinor || 0) - Number(clickRecord.released_minor || 0)) : 0,
      entryType: String(clickRecord.entry_type || ""),
      userAgent: String(clickRecord.user_agent || ""),
      country: String(clickRecord.country || ""),
      referrer: String(clickRecord.referrer || ""),
      outboundUrl: String(clickRecord.outboundUrl || ""),
    },
    timeline: [
      ...(clickDetail?.callbacks.map((callback) => ({
        requestId: callback.requestId,
        time: callback.time,
        event: callback.event || "",
        status: callback.status,
        code: callback.diagnosticCode,
        responseStatus: callback.response.status,
        responseText: callback.response.text,
      })) || []),
      ...(clickDetail?.adminActions?.map((action) => ({
        requestId: action.actionId,
        time: action.time || "",
        event: "Admin " + action.action,
        status: "recorded",
        code: action.action,
        responseStatus: 200,
        responseText: mode === "admin" ? action.reason || action.note || "Saved to audit log" : "Action recorded",
      })) || []),
    ],
  } : undefined);
  async function reprocessStoredCallback() {
    if (mode !== "admin" || !detail?.requestId || !adminReason.trim() || !(Number(manualProfit) > 0)) return;
    setAdminBusy(true);
    try {
      await commerceFetch("/api/gg/admin/reprocess/" + encodeURIComponent(detail.requestId), {
        method: "POST",
        body: JSON.stringify({ profit: manualProfit, event: "redeem", reason: adminReason.trim() }),
      });
      notify.success("Stored callback reprocessed.");
      setAdminReason("");
      setManualProfit("");
      await Promise.all([detailQuery.refetch(), listQuery.refetch()]);
    } catch (error) {
      notify.error(error instanceof Error ? error.message : "Could not reprocess this callback.");
    } finally {
      setAdminBusy(false);
    }
  }
  async function runEarningsAction(action: string) {
    const clickId = detail?.click?.clickId || detail?.clickId || "";
    if (mode !== "admin" || !clickId) return;
    if (["hold", "unhold", "forfeit", "reverse", "note", "credit"].includes(action) && !adminReason.trim()) {
      notify.error("Enter a reason before saving this action.");
      return;
    }
    setAdminBusy(true);
    try {
      await commerceFetch("/api/gg/admin/earnings/" + encodeURIComponent(clickId), {
        method: "POST",
        body: JSON.stringify({
          action,
          reason: adminReason.trim(),
          note: action === "note" ? adminReason.trim() : undefined,
          profitMinor: action === "credit" ? Math.round(Number(manualProfit) * 100) : undefined,
          releaseNow: false,
        }),
      });
      notify.success("Earnings action saved.");
      setAdminReason("");
      setManualProfit("");
      await Promise.all([detailQuery.refetch(), listQuery.refetch()]);
    } catch (error) {
      notify.error(error instanceof Error ? error.message : "Could not save the earnings action.");
    } finally {
      setAdminBusy(false);
    }
  }
  async function copy(value: string, label: string) {
    const copied = await copyText(value);
    if (copied) {
      setCopiedLabel(label);
      window.setTimeout(() => setCopiedLabel(""), 1800);
      notify.success(label + " copied");
    } else {
      setManualCopyText(value);
      notify.error("Copy failed. Press and hold to copy manually.");
    }
  }
  function curlFor(d: CallbackDetail) {
    const queryString = d.rawQueryString || Object.entries(d.query || {})
      .map(([key, value]) => key + "=" + value)
      .join("&");
    const url =
      location.origin +
      (d.requestPath || "/api/webhooks/goldengoose") +
      (queryString ? "?" + queryString : "");
    const body = d.rawBody ? " --data-raw " + JSON.stringify(d.rawBody) : "";
    const headers = Object.entries(d.headers || {})
      .map(([key, value]) => " -H " + JSON.stringify(key + ": " + value))
      .join("");
    return (
      "curl --globoff -X " +
      (d.method || "GET") +
      " " +
      JSON.stringify(url) +
      headers +
      (d.contentType ? " -H " + JSON.stringify("content-type: " + d.contentType) : "") +
      body
    );
  }
  function evidence(d: CallbackDetail) {
    const commission = Number(d.click?.creatorCommissionMinor || 0);
    return [
      d.kind === "click" ? "Click evidence" : "Callback evidence",
      "Status: " + statusLabel(d.status),
      "Received: " + (d.time || "Unknown"),
      "Event: " + (d.event || "Not specified"),
      "Partner event ID: " + (d.partnerEventId || "Not supplied"),
      "Diagnostic code: " + (d.diagnosticCode || "Not supplied"),
      "Our response: HTTP " + d.response.status + " " + d.response.text,
      "Entry type: " + (d.click?.entryType || "Unknown"),
      "Click ID: " + (d.click?.clickId || d.clickId || "unmatched"),
      "Creator: " + (d.click?.creatorName || d.creatorName || "Unknown"),
      "Offer: " + (d.click?.offer || d.offer || "Unknown"),
      "Click time: " + (d.click?.createdAt || "Unknown"),
      "Outbound URL: " + (d.click?.outboundUrl || "Not available"),
      ...d.timeline.map(
        (t) =>
          t.time + " | " + (t.event || "sale") + " | " + statusLabel(t.status) + " | " + t.code + " | HTTP " + t.responseStatus,
      ),
      "Profit: " + money(d.profit),
      "Creator commission (25%): " + money(commission / 100),
    ].join("\n");
  }
  const tiles = [
    ["clicks", "Clicks"],
    ["callbacks", "Callbacks"],
    ["converted", "Converted"],
    ["pending", "Pending"],
    ["needs_review", "Needs review"],
    ...(mode === "admin" ? [["unmatched", "Unmatched"] as const] : []),
  ] as const;
  const filteredRows = rows.filter((row) => entryType === "all" || row.kind === "callback" || row.entryType === entryType);
  const selectedIndex = rows.findIndex((row) => row.id === selectedId);
  const newerRow = selectedIndex > 0 ? rows[selectedIndex - 1] : null;
  const olderRow = selectedIndex >= 0 && selectedIndex < rows.length - 1 ? rows[selectedIndex + 1] : null;
  const renderActivityRows = (activityRows: CallbackRow[]) => (
    <div aria-live="polite" className="divide-y divide-border">
            {activityRows.map((row) => (
              <div
                key={row.id}
                className={
                  "flex items-center gap-1.5 border-b border-border px-2 py-1.5 transition-colors sm:gap-2 sm:px-3 " +
                  (selectedId === row.id ? "bg-primary/[.08]" : freshIds.has(row.id) ? "bg-primary/[.04]" : "hover:bg-secondary/70")
                }
              >
                <ActionButton
                  type="button"
                  title={new Date(row.time).toLocaleString()}
                  onClick={() => {
                    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
                    setSelectedId(row.id);
                    setActiveTab("request");
                  }}
                  className="flex min-w-0 flex-1 items-start gap-2 rounded-lg px-1 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:items-center"
                >
                  <span className="flex shrink-0 items-center gap-1.5 pt-0">
                    <span className={"size-2 rounded-full " + (row.status === "converted" ? "bg-emerald-500" : row.status === "needs_review" ? "bg-amber-500" : row.status === "unmatched" ? "bg-rose-500" : "bg-sky-500")} />
                    <span className="text-[#5E4D42]">{row.kind === "click" ? <MousePointer2 size={14} /> : <ArrowDown size={14} />}</span>
                  </span>
                  <span className="min-w-0 flex-1 overflow-hidden">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-[11px] font-semibold text-foreground">{row.kind === "click" ? "Click" : isCreator ? row.status === "converted" ? "Sale" : row.status === "pending" ? "Lead" : "Callback" : "Callback" + (row.event ? " · " + row.event : "")}</span>
                      {isCreator ? <StatusChip status={row.status} /> : <span className="rounded-md bg-muted px-1.5 py-0.5 text-[9px] font-semibold text-foreground">{statusLabel(row.status)}</span>}
                      {mode === "admin" ? <span className="text-[9px] text-[#5E4D42]">{row.diagnosticCode || row.status}</span> : null}
                      {freshIds.has(row.id) ? <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[9px] font-semibold text-primary">New</span> : null}
                    </span>
                    <span className="mt-0.5 flex min-w-0 items-center gap-2">
                      <code className="min-w-0 flex-1 truncate text-left font-mono text-[10px] text-[#5E4D42]">{row.clickId || row.partnerEventId || "No click ID"}</code>
                    </span>
                    <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-medium text-[#705B4E] sm:text-[11px]">
                      <span className="max-w-[220px] truncate">{row.offer || "Unknown offer"}</span>
                      <span className="shrink-0">{row.entryType === "direct" ? "Direct link" : row.entryType === "share_page" ? "Share page" : isCreator ? "" : "Partner callback"}</span>
                      {mode === "admin" && row.creatorName ? <span className="max-w-[180px] truncate">{row.creatorName}</span> : null}
                      <span className="shrink-0 sm:hidden">{mounted ? ggAgo(row.time, clock) : "—"}</span>
                    </span>
                  </span>
                  <span className="hidden shrink-0 items-center gap-3 sm:flex">
                    <span className="min-w-[64px] text-right">
                      {row.kind === "callback" ? <span className="block text-xs font-semibold tabular-nums text-foreground">{money(row.profit)}</span> : null}
                      <span className="mt-0.5 block text-[10px] tabular-nums text-[#705B4E]">{mounted ? ggAgo(row.time, clock) : "—"}</span>
                    </span>
                    <ChevronRight size={14} className="shrink-0 text-[#5E4D42]" />
                  </span>
                </ActionButton>
                {row.clickId ? (
                  <ActionButton
                    type="button"
                    aria-label="Copy click ID"
                    title="Copy click ID"
                    onClick={() => void copy(row.clickId || "", "Click ID")}
                    className="size-8 shrink-0 rounded-lg border border-border bg-background text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    {copiedLabel === "Click ID" ? <Check size={13} /> : <Copy size={13} />}
                  </ActionButton>
                ) : null}
              </div>
            ))}
    </div>
  );
  const clickRows = filteredRows.filter((row) => row.kind === "click");
  const callbackRows = filteredRows.filter((row) => row.kind !== "click");
  const newestClickRows = clickRows.filter((row) => {
    const timestamp = Date.parse(row.time);
    return Number.isFinite(timestamp) && Date.now() - timestamp <= 24 * 60 * 60 * 1000;
  });
  const olderClickRows = clickRows.filter((row) => {
    const timestamp = Date.parse(row.time);
    return !Number.isFinite(timestamp) || Date.now() - timestamp > 24 * 60 * 60 * 1000;
  });
  const panel = (
    <div className="min-w-0 space-y-4">
      <div className={"flex h-14 flex-nowrap items-center justify-between gap-2 " + (isCreator ? "gap-3" : "")}>
        <div>
          <div className="flex items-center gap-2">
            <span className="relative flex size-2">
              <span
                className={
                  "absolute inline-flex size-full rounded-full " +
                  (paused ? "bg-stone-300" : "animate-ping bg-emerald-400 opacity-60")
                }
              ></span>
              <span
                className={
                  "relative inline-flex size-2 rounded-full " +
                  (paused ? "bg-stone-400" : "bg-emerald-500")
                }
              ></span>
            </span>
            <span className="text-xs font-semibold uppercase tracking-[.16em] text-primary">
              Live activity
            </span>
            <span className="text-xs text-[#5E4D42]">
              Updated {mounted ? ggAgo(new Date(lastUpdated).toISOString(), clock) : "just now"}
            </span>
          </div>
          <h2 className="mt-1 truncate text-base font-semibold tracking-tight text-foreground sm:text-xl">
            {isCreator ? "Event stream" : "Golden Goose event stream"}
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <ActionButton
            type="button"
            onClick={() => setPaused((x) => !x)}
            aria-label={paused ? "Resume live updates" : "Pause live updates"} className={"inline-flex shrink-0 items-center justify-center gap-1 rounded-xl border border-border bg-surface px-2 text-xs font-semibold text-[#5E4D42] " + (isCreator ? "size-11" : "size-10")}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />} {paused ? "Resume" : "Pause"}
          </ActionButton>
          <ActionButton
            type="button"
            disabled={listQuery.isFetching || detailQuery.isFetching}
            onClick={async () => {
              const retry = async () => {
                const results = await Promise.all([listQuery.refetch(), ...(selectedId ? [detailQuery.refetch()] : [])]);
                if (results.some((result) => result.isError)) throw new Error("Refresh failed");
                setJustUpdated(true);
                window.setTimeout(() => setJustUpdated(false), 1500);
                notify.success("Updated just now");
              };
              try { await retry(); }
              catch { notify.error("Refresh failed.", { action: { label: "Retry", onClick: () => void retry() } }); }
            }}
            aria-label="Refresh activity" className={"inline-flex items-center gap-2 rounded-full border border-border bg-surface px-3 text-xs font-semibold text-[#5E4D42] " + (isCreator ? "size-11 justify-center rounded-2xl px-2" : "h-11")}
          >
            <RefreshCw size={14} className={listQuery.isFetching ? "animate-spin" : ""} />
            {justUpdated ? "Updated just now" : "Refresh"}
          </ActionButton>
        </div>
      </div>
      <div className={"sticky top-0 z-30 -mx-1 flex gap-2 overflow-x-auto px-1 py-2 backdrop-blur " + (isCreator ? "bg-[#FFFDF9]/95" : "border-y border-border bg-surface/95")}>
        {tiles.map(([key, label]) => (
          <ActionButton
            key={key}
            type="button"
            aria-pressed={(key === "clicks" || key === "callbacks" ? kind === (key === "clicks" ? "click" : "callback") : status === key)}
            onClick={() => { if (key === "clicks" || key === "callbacks") { setKind(key === "clicks" ? "click" : "callback"); setStatus("all"); } else { setKind("all"); setStatus(key); } }}
            className={
              (isCreator ? "h-16 min-w-[98px] shrink-0 rounded-[18px] border px-3 py-2 text-left transition " : "min-w-[76px] shrink-0 rounded-xl border px-3 py-2 text-left transition ") +
              ((key === "clicks" || key === "callbacks" ? kind === (key === "clicks" ? "click" : "callback") : status === key)
                ? (isCreator ? "border-2 border-[#A65337] bg-[#FFF4EA]" : "border-primary bg-primary/10")
                : (isCreator ? "border border-[#E8D9CD] bg-[#FFFDF9]" : "border-border bg-surface"))
            }
          >
            <span className="block whitespace-nowrap text-[11px] font-semibold text-[#705B4E]">{label}</span>
            <span className="mt-0.5 block text-lg font-semibold tabular-nums text-foreground">
              {summary[key] || 0}
            </span>
          </ActionButton>
        ))}
      </div>
      <div className="space-y-3 rounded-2xl border border-border bg-surface p-3 sm:p-4">
        <label className="flex h-12 items-center gap-2 rounded-xl border border-border bg-muted/30 px-3">
          <Search size={16} className="text-[#705B4E]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Paste a click ID"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[#705B4E]"
          />
        </label>
        <div className="flex flex-wrap gap-2">
          {(isCreator ? [["all", "All"], ["clicked", "Opened"], ["pending", "Lead received"], ["converted", "Sale confirmed"], ["needs_review", "Under review"], ["duplicate", "Duplicate"]] as const : statuses.filter(([value]) => value !== "all")).map(([value, label]) => (
            <ActionButton
              key={value}
              type="button"
              aria-pressed={status === value && kind === "all"}
              onClick={() => { setKind("all"); setStatus(value); }}
              className={
                (isCreator ? "h-11 shrink-0 rounded-full border px-4 text-[13px] font-semibold " : "min-h-11 rounded-full border px-3 text-xs font-semibold ") +
                (status === value
                  ? (isCreator ? "border-[#A65337] bg-[#A65337] text-[#FFFDF9]" : "border-primary bg-primary text-primary-foreground")
                  : (isCreator ? "border-[#E8D9CD] bg-[#FFFDF9] text-[#5E4D42]" : "border-border bg-surface text-[#5E4D42]"))
              }
            >
              {label}
            </ActionButton>
          ))}
        </div>
        <div className="flex gap-2">
          {ranges.map((value) => (
            <ActionButton
              key={value}
              type="button"
              aria-pressed={range === value}
              onClick={() => setRange(value)}
              className={
                "min-h-10 rounded-full px-4 text-xs font-semibold " +
                (range === value ? "bg-primary/10 text-primary" : "bg-muted/30 text-[#705B4E]")
              }
            >
              {value}
            </ActionButton>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <ActionButton type="button" aria-expanded={moreFilters} onClick={() => setMoreFilters((value) => !value)} className="min-h-11 rounded-full border border-border px-3 text-xs font-semibold">Filters</ActionButton>
        </div>
        {moreFilters ? <>
          <button type="button" aria-label="Close filters" onClick={() => setMoreFilters(false)} className="fixed inset-0 z-[85] bg-black/30 md:hidden" />
          <div className="fixed inset-x-0 bottom-0 z-[90] space-y-4 rounded-t-3xl border border-border bg-surface p-5 pb-[calc(env(safe-area-inset-bottom)+24px)] shadow-2xl md:static md:rounded-2xl md:p-3 md:shadow-none">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Activity filters</h3>
              <ActionButton type="button" onClick={() => setMoreFilters(false)} className="grid size-11 place-items-center rounded-full border border-border" aria-label="Close filters"><X size={16} /></ActionButton>
            </div>
            <div className="flex flex-wrap gap-2">
              <span className="self-center pr-1 text-xs text-[#5E4D42]">Event</span>
              {["all", "subs", "redeem", "rebill", "unsubs", "hold"].map((value) => (
                <ActionButton key={value} type="button" aria-pressed={eventFilter === value} onClick={() => setEventFilter(value)}
                  className={"min-h-11 rounded-full border px-3 text-xs font-semibold " + (eventFilter === value ? "border-primary bg-primary/10 text-primary" : "border-border bg-surface text-[#705B4E]")}>
                  {value === "all" ? "All events" : value}
                </ActionButton>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <span className="self-center pr-1 text-xs text-[#5E4D42]">Entry type</span>
              {["all", "direct", "share_page"].map((value) => (
                <ActionButton key={value} type="button" aria-pressed={entryType === value} onClick={() => setEntryType(value)}
                  className={"min-h-11 rounded-full border px-3 text-xs font-semibold " + (entryType === value ? "border-primary bg-primary/10 text-primary" : "border-border bg-surface text-[#705B4E]")}>
                  {value === "all" ? "All entries" : value === "share_page" ? "Share page" : "Direct"}
                </ActionButton>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <span className="self-center pr-1 text-xs text-[#5E4D42]">Date range</span>
              {ranges.map((value) => <ActionButton key={value} type="button" aria-pressed={range === value} onClick={() => setRange(value)} className={"min-h-11 rounded-full border px-3 text-xs " + (range === value ? "border-primary bg-primary/10 text-primary" : "border-border bg-background text-[#5E4D42]")}>{value}</ActionButton>)}
            </div>
            <ActionButton type="button" onClick={() => setMoreFilters(false)} className="min-h-11 w-full rounded-xl bg-primary text-sm font-semibold text-primary-foreground">Apply filters</ActionButton>
          </div>
        </> : null}
      </div>
      <div
        ref={streamRef}
        className={
          isCreator
            ? "mt-3 min-w-0 overflow-hidden " +
              (activityRecordsOpen
                ? "rounded-[28px] border border-[#E8D9CD] bg-[#FFFDF9] shadow-[0_22px_44px_-34px_rgba(55,37,27,.5)]"
                : "min-h-11 rounded-[18px] border border-[#E8D9CD] bg-[#FFFDF9]")
            : "overflow-hidden rounded-2xl border border-border bg-surface"
        }
      >
        {isCreator ? (
          <Collapsible open={activityRecordsOpen} onOpenChange={setActivityRecordsOpen}>
            <CollapsibleTrigger asChild>
              <button
                type="button"
                aria-expanded={activityRecordsOpen}
                aria-controls={activityRecordsContentId}
                id={activityRecordsContentId + "-trigger"}
                className={
                  "flex min-h-11 w-full min-w-0 items-center justify-between gap-2 text-left text-xs font-semibold text-[#35271F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#A65337] " +
                  (activityRecordsOpen
                    ? "border-b border-[#E8D9CD] px-4 py-3"
                    : "rounded-[18px] border border-[#E8D9CD] bg-[#FFFDF9] px-3 py-2")
                }
              >
                <span className="min-w-0 flex-1 truncate whitespace-nowrap">
                  Activity records · {filteredRows.length.toLocaleString()} events
                </span>
                <ChevronDown
                  size={16}
                  aria-hidden="true"
                  className={"shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none " + (activityRecordsOpen ? "rotate-180" : "")}
                />
              </button>
            </CollapsibleTrigger>
            <div
              id={activityRecordsContentId}
              role="region"
              aria-labelledby={activityRecordsContentId + "-trigger"}
              inert={!activityRecordsOpen}
              className="grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
              style={{ gridTemplateRows: activityRecordsOpen ? "1fr" : "0fr" }}
            >
              <div className="min-h-0 overflow-hidden">
                <div className="flex items-center justify-end gap-2 px-4 pt-2">
                  {listQuery.isFetching ? <span className="text-xs text-[#5E4D42]">Refreshing…</span> : null}
                  {freshIds.size > 0 && scrolledDown ? <ActionButton type="button" onClick={() => streamRef.current?.scrollTo({ top: 0, behavior: "smooth" })} className="sticky top-14 z-20 rounded-full bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground">{freshIds.size} new · Back to top</ActionButton> : null}
                </div>
                {listQuery.isLoading ? (
                  <div className="space-y-2 p-4">{[1, 2, 3, 4].map((n) => <div key={n} className="h-14 animate-pulse rounded-xl bg-muted" />)}</div>
                ) : listQuery.isError ? (
                  <div className="p-8 text-center text-sm text-destructive">Activity could not be loaded. <ActionButton type="button" onClick={() => void listQuery.refetch()} className="min-h-11 rounded-xl bg-primary px-4 text-xs font-semibold text-primary-foreground">Try again</ActionButton></div>
                ) : filteredRows.length === 0 ? (
                  <div className="p-10 text-center"><p className="text-sm font-semibold text-foreground">No activity in this view</p><p className="mt-1 text-xs text-[#5E4D42]">Open your link to create the first click.</p>{directLink ? <ActionButton variant="primary" onClick={() => void copy(directLink, "Direct link")} className="mt-3">Copy direct link</ActionButton> : null}</div>
                ) : (
                  <div className="space-y-2 p-3 sm:p-4">
                    <section className="overflow-hidden rounded-[18px] border border-[#E8D9CD] bg-[#FFFDF9]">
                      <button type="button" aria-expanded={newestClicksOpen} onClick={() => setNewestClicksOpen((open) => !open)} className="flex min-h-10 w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-[13px] font-semibold leading-5 text-[#49372D] hover:bg-[#FCF4ED] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#A65337]">
                        <span className="min-w-0">Newest clicks <span className="ml-1 text-[11px] font-medium text-[#705B4E]">({newestClickRows.length} · last 24 hours)</span></span><ChevronRight size={16} className={"shrink-0 transition-transform " + (newestClicksOpen ? "rotate-90" : "")} />
                      </button>
                      {newestClicksOpen ? (newestClickRows.length ? renderActivityRows(newestClickRows) : <p className="border-t border-[#E8D9CD] px-3.5 py-3 text-xs text-[#705B4E]">No clicks recorded in the last 24 hours.</p>) : null}
                    </section>
                    <section className="overflow-hidden rounded-[18px] border border-[#E8D9CD] bg-[#FFFDF9]">
                      <button type="button" aria-expanded={olderClicksOpen} onClick={() => setOlderClicksOpen((open) => !open)} className="flex min-h-10 w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-[13px] font-semibold leading-5 text-[#49372D] hover:bg-[#FCF4ED] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#A65337]">
                        <span className="min-w-0">Older clicks <span className="ml-1 text-[11px] font-medium text-[#705B4E]">({olderClickRows.length} · older than 24 hours)</span></span><ChevronRight size={16} className={"shrink-0 transition-transform " + (olderClicksOpen ? "rotate-90" : "")} />
                      </button>
                      {olderClicksOpen ? (olderClickRows.length ? renderActivityRows(olderClickRows) : <p className="border-t border-[#E8D9CD] px-3.5 py-3 text-xs text-[#705B4E]">No older clicks in this date range. Choose 7d to include earlier clicks.</p>) : null}
                    </section>
                    <section className="overflow-hidden rounded-[18px] border border-[#E8D9CD] bg-[#FFFDF9]">
                      <button type="button" aria-expanded={callbacksOpen} onClick={() => setCallbacksOpen((open) => !open)} className="flex min-h-10 w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-[13px] font-semibold leading-5 text-[#49372D] hover:bg-[#FCF4ED] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#A65337]">
                        <span className="min-w-0">Partner callbacks <span className="ml-1 text-[11px] font-medium text-[#705B4E]">({callbackRows.length})</span></span><ChevronRight size={16} className={"shrink-0 transition-transform " + (callbacksOpen ? "rotate-90" : "")} />
                      </button>
                      {callbacksOpen ? (callbackRows.length ? renderActivityRows(callbackRows) : <p className="border-t border-[#E8D9CD] px-3.5 py-3 text-xs text-[#705B4E]">No partner callbacks in this date range.</p>) : null}
                    </section>
                  </div>
                )}
              </div>
            </div>
          </Collapsible>
        ) : (
          <>
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <p className="text-xs font-semibold text-foreground">Activity records <span className="font-normal text-[#5E4D42]">· {filteredRows.length} events</span></p>
              {listQuery.isFetching && <span className="text-xs text-[#5E4D42]">Refreshing…</span>}
              {freshIds.size > 0 && scrolledDown ? <ActionButton type="button" onClick={() => streamRef.current?.scrollTo({ top: 0, behavior: "smooth" })} className="sticky top-14 z-20 rounded-full bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground">{freshIds.size} new · Back to top</ActionButton> : null}
            </div>
            {listQuery.isLoading ? (
              <div className="space-y-2 p-4">{[1, 2, 3, 4].map((n) => <div key={n} className="h-14 animate-pulse rounded-xl bg-muted" />)}</div>
            ) : listQuery.isError ? (
              <div className="p-8 text-center text-sm text-destructive">Activity could not be loaded. <ActionButton type="button" onClick={() => void listQuery.refetch()} className="min-h-11 rounded-xl bg-primary px-4 text-xs font-semibold text-primary-foreground">Try again</ActionButton></div>
            ) : filteredRows.length === 0 ? (
              <div className="p-10 text-center"><p className="text-sm font-semibold text-foreground">No activity in this view</p><p className="mt-1 text-xs text-[#5E4D42]">Open your link to create the first click.</p>{directLink ? <ActionButton variant="primary" onClick={() => void copy(directLink, "Direct link")} className="mt-3">Copy direct link</ActionButton> : null}</div>
            ) : renderActivityRows(filteredRows)}
          </>
        )}
      </div>
      {isCreator ? (
        <div className="flex min-h-11 w-full items-center justify-between gap-2 rounded-[18px] border border-[#E8D9CD] bg-[#FFFDF9] px-3 py-2">
          <span className="min-w-0 flex-1 text-[11px] leading-4 text-[#5E4D42]">
            {range === "7d" ? "Showing activity from the last 7 days" : "Looking for an earlier click or sale?"}
          </span>
          <button
            type="button"
            disabled={range === "7d"}
            onClick={() => setRange("7d")}
            className="inline-flex min-h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-xl border border-[#A65337] bg-[#A65337] px-3 py-2 text-[11px] font-semibold leading-4 text-white transition hover:bg-[#8F432D] disabled:border-[#E8D9CD] disabled:bg-[#F4ECE5] disabled:text-[#5E4D42] disabled:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A65337] focus-visible:ring-offset-2"
          >
            {range === "7d" ? "7-day view active" : "Show older events"}
          </button>
        </div>
      ) : null}
      {mode === "admin" && listQuery.data?.creatorTotals?.length ? (
        <div className="rounded-2xl border border-border bg-surface p-4">
          <h3 className="text-xs font-semibold text-foreground">Creator totals</h3>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {listQuery.data.creatorTotals.map((c) => (
              <div key={c.creator_id} className="rounded-xl bg-muted/30 p-3">
                <p className="truncate text-xs font-semibold text-foreground">{c.creator_name}</p>
                <p className="mt-1 text-xs text-[#705B4E]">
                  {c.received} clicks · {c.leads || 0} leads · {c.converted} sales · {c.reports || 0} reports
                </p>
                <p className="mt-2 text-xs text-[#5E4D42]">
                  Released {money(Number(c.released_minor || 0) / 100)} · Pending {money(Number(c.pending_minor || 0) / 100)} · On hold {money(Number(c.on_hold_minor || 0) / 100)}
                </p>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
  return (
    <section className={"relative min-w-0 " + (selectedId ? "md:pr-[50vw]" : "")}>
      <div className="min-w-0">{panel}</div>
      {selectedId && mounted ? createPortal(
        <div
          className="fixed inset-0 z-[80] flex items-end justify-center bg-black/35 md:pointer-events-none md:items-stretch md:justify-end md:bg-transparent"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSelectedId("");
          }}
        >
          <aside data-gg-detail-dialog role="dialog" aria-modal="true" aria-label="Activity detail" className={"pointer-events-auto flex w-full max-w-2xl flex-col overflow-hidden border border-border bg-surface shadow-2xl " + (isCreator ? "max-h-[92vh] rounded-t-[28px] border-[#E8D9CD] bg-[#FFFDF9] md:my-3 md:mr-3 md:h-[calc(100vh-24px)] md:max-h-none md:w-[48vw] md:max-w-[760px] md:rounded-[28px]" : "max-h-[88vh] rounded-t-3xl md:my-3 md:mr-3 md:h-[calc(100vh-24px)] md:max-h-none md:w-[48vw] md:max-w-[760px] md:rounded-3xl")}>
            <div className="flex items-start justify-between gap-3 border-b border-border p-4 sm:p-5">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[.16em] text-primary">
                  {isCreator ? "CLICK DETAIL" : "Request detail"}
                </p>
                <h3 className="mt-1 text-lg font-semibold text-foreground">{detail ? (isCreator ? GG_STATUS[detail.status as keyof typeof GG_STATUS]?.label || detail.status.replaceAll("_", " ") : statusLabel(detail.status)) : (isCreator ? "Loading…" : "Loading callback…")}</h3>
                {detail && !isCreator ? (
                  <p className="mt-1 text-xs text-[#5E4D42]">{detail.diagnosticMessage}</p>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <ActionButton size="sm" disabled={!newerRow} onClick={() => newerRow && setSelectedId(newerRow.id)}>Previous</ActionButton>
                <ActionButton size="sm" disabled={!olderRow} onClick={() => olderRow && setSelectedId(olderRow.id)}>Next</ActionButton>
              <ActionButton
                ref={detailCloseRef}
                type="button"
                onClick={() => setSelectedId("")}
                className="grid size-11 shrink-0 place-items-center rounded-full bg-muted text-foreground"
                aria-label="Close detail"
              >
                <X size={18} />
              </ActionButton>
              </div>
            </div>
            {detailQuery.isLoading ? (
              <div className="space-y-3 p-5">
                <div className="h-20 animate-pulse rounded-xl bg-muted" />
                <div className="h-40 animate-pulse rounded-xl bg-muted" />
              </div>
            ) : detailQuery.isError || !detail ? (
              <div className="p-6 text-sm text-rose-700">{isCreator ? "Could not load this event detail." : "Could not load this callback detail."}</div>
            ) : (
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain pb-[calc(env(safe-area-inset-bottom)+20px)] p-3 sm:p-5">
                <div className="rounded-2xl border border-border bg-muted/30 p-4">
                  <p className="text-sm font-semibold text-foreground">{isCreator ? (GG_STATUS[detail.status as keyof typeof GG_STATUS]?.label || detail.status.replaceAll("_", " ")) : (detail.status === "clicked" ? "Clicked · No callback yet" : detail.status === "converted" ? "Sale recorded" : detail.status === "pending" ? "Lead pending" : detail.status === "unmatched" ? "Click not matched" : detail.status === "duplicate" ? "Duplicate callback" : detail.status === "needs_review" ? "Review required" : "Callback received")}</p>
                  <p className="mt-1 text-xs leading-5 text-stone-600">
                    {isCreator ? GG_DESCRIPTION[detail.status] || "We are processing this event. No action is needed from you." : detail.diagnosticMessage}
                  </p>
                  <p className="mt-2 text-xs font-semibold text-primary">
                    Next step:{" "}
                    {isCreator ? GG_NEXT_STEP[detail.status] || "No action needed." : detail.status === "unmatched" ? "Compare this exact P1 with Golden Goose P1 statistics." : detail.status === "needs_review" ? "Review the original request values before reconciling." : detail.status === "pending" ? "Wait for the confirmed sale callback." : "Reconcile this event against the partner report."}
                  </p>
                </div>
                <div className="rounded-2xl border border-border bg-surface p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-[#5E4D42]">
                      Full click ID
                    </span>
                    <ActionButton
                      type="button"
                      onClick={() => void copy(detail.clickId || "", "Click ID")}
                      className="inline-flex min-h-11 items-center gap-2 rounded-full bg-muted px-3 text-xs font-semibold text-primary"
                    >
                      <Copy size={14} />
                      {copiedLabel === "Click ID" ? "Copied" : "Copy"}
                    </ActionButton>
                  </div>
                  <p className="mt-2 break-all font-mono text-xs text-foreground">
                    {detail.clickId || "No matched click ID"}
                  </p>
                </div>
                <div className="rounded-2xl border border-border bg-surface p-4">
                  <h4 className="text-xs font-semibold text-foreground">Click details</h4>
                  <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs">
                    <dt className="text-[#5E4D42]">Created</dt><dd className="text-right">{detail.click?.createdAt ? new Date(detail.click.createdAt).toLocaleString() : "—"}</dd>
                    <dt className="text-[#5E4D42]">UTC</dt><dd className="text-right">{detail.click?.createdAt || "—"}</dd>
                    <dt className="text-[#5E4D42]">Offer</dt><dd className="text-right">{detail.click?.offer || detail.offer || "—"}</dd>
                    <dt className="text-[#5E4D42]">Entry</dt><dd className="text-right">{detail.click?.entryType === "direct" ? "Direct link" : detail.click?.entryType === "share_page" ? "Share page" : "—"}</dd>
                    {mode === "admin" ? <><dt className="text-[#5E4D42]">Creator</dt><dd className="text-right">{detail.click?.creatorName || "—"}</dd><dt className="text-[#5E4D42]">User agent</dt><dd className="break-all text-right">{detail.click?.userAgent || "—"}</dd><dt className="text-[#5E4D42]">Country</dt><dd className="text-right">{detail.click?.country || "—"}</dd></> : null}
                    <dt className="text-[#5E4D42]">Referrer</dt><dd className="break-all text-right">{detail.click?.referrer || "—"}</dd>
                  </dl>
                  {detail.click?.outboundUrl ? <div className="mt-3 rounded-xl border border-border bg-background p-3"><p className="text-xs font-semibold">Golden Goose destination</p><code className="mt-2 block break-all text-xs">{detail.click.outboundUrl}</code><ActionButton type="button" onClick={() => void copy(detail.click?.outboundUrl || "", "Destination URL")} className="mt-2 min-h-11 rounded-xl border border-border px-3 text-xs font-semibold"><Copy size={13} className="mr-1 inline" />{copiedLabel === "Destination URL" ? "Copied" : "Copy URL"}</ActionButton></div> : null}
                </div>
                <div className="rounded-2xl border border-border bg-surface p-4">
                  <h4 className="text-xs font-semibold text-foreground">{isCreator ? "What happened" : "Click timeline"}</h4>
                  <ol className="mt-3 space-y-3 border-l border-border pl-4">
                    {detail.click && (
                      <li className="relative text-xs">
                        <span className="absolute -left-[21px] top-1 size-2 rounded-full bg-primary" />
                        <p className="font-semibold text-foreground">Click created</p>
                        <p className="mt-0.5 text-[#705B4E]">{detail.click.createdAt}</p>
                      </li>
                    )}
                    {detail.timeline.map((t) => (
                      <li key={t.requestId} className="relative text-xs">
                        <span className="absolute -left-[21px] top-1 size-2 rounded-full bg-emerald-500" />
                        <p className="font-semibold text-foreground">
                          {t.event || "Sale"} · {statusLabel(t.status)}
                        </p>
                        <p className="mt-0.5 text-[#705B4E]">
                          {isCreator ? `${t.time} · ${GG_STATUS[t.status as keyof typeof GG_STATUS]?.label || t.status}` : `${t.time} · HTTP ${t.responseStatus} ${t.responseText}`}
                        </p>
                      </li>
                    ))}
                  </ol>
                </div>
                <div className="rounded-2xl border border-border bg-surface p-4">
                  <h4 className="text-xs font-semibold text-foreground">{isCreator ? "Earnings for this click" : "Earnings"}</h4>
                  <div className="mt-3 flex items-center justify-between text-xs">
                    <span className="text-[#705B4E]">Partner profit</span>
                    <b>{money(detail.kind === "click" ? Number(detail.click?.payoutMinor || 0) / 100 : detail.profit)}</b>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-xs">
                    <span className="text-[#705B4E]">{commissionPercent}% commission total</span>
                    <b>{money(Number(detail.click?.creatorCommissionMinor || 0) / 100)}</b>
                  </div>
                  {detail.kind === "click" ? <>
                    <div className="mt-2 flex items-center justify-between text-xs">
                      <span className="text-[#705B4E]">Released · available</span>
                      <b className="text-emerald-700">{money(Number(detail.click?.releasedMinor || 0) / 100)}</b>
                    </div>
                    <div className="mt-2 flex items-center justify-between text-xs">
                      <span className="text-[#705B4E]">Pending</span>
                      <b>{money(Number(detail.click?.pendingMinor || 0) / 100)}</b>
                    </div>
                    <div className="mt-2 flex items-center justify-between text-xs">
                      <span className="text-[#705B4E]">On hold</span>
                      <b>{money(Number(detail.click?.onHoldMinor || 0) / 100)}</b>
                    </div>
                  </> : null}
                  <p className="mt-2 text-xs text-[#5E4D42]">
                    State: {statusLabel(detail.status)} · USD
                  </p>
                </div>
                {mode === "admin" && detail.click?.clickId ? (
                  <div className="rounded-2xl border border-border bg-surface p-4">
                    <h4 className="text-xs font-semibold text-foreground">Admin earnings actions</h4>
                    <label className="mt-3 block text-xs text-[#5E4D42]" htmlFor="gg-admin-reason">Reason / note</label>
                    <textarea id="gg-admin-reason" value={adminReason} onChange={(event) => setAdminReason(event.target.value)} rows={2} className="mt-1 min-h-11 w-full rounded-xl border border-border bg-background p-3 text-xs" placeholder="Required for holds, forfeits, reversals and notes" />
                    <div className="mt-3 flex flex-wrap gap-2">
                      <ActionButton disabled={adminBusy} onClick={() => void runEarningsAction("release")} className="min-h-11 rounded-xl px-3 text-xs">Release eligible</ActionButton>
                      <ActionButton disabled={adminBusy || !adminReason.trim()} onClick={() => void runEarningsAction("hold")} className="min-h-11 rounded-xl px-3 text-xs">Hold</ActionButton>
                      <ActionButton disabled={adminBusy || !adminReason.trim()} onClick={() => void runEarningsAction("unhold")} className="min-h-11 rounded-xl px-3 text-xs">Unhold</ActionButton>
                      <ActionButton disabled={adminBusy || !adminReason.trim()} onClick={() => void runEarningsAction("forfeit")} className="min-h-11 rounded-xl px-3 text-xs">Forfeit unreleased</ActionButton>
                      <ActionButton disabled={adminBusy || !adminReason.trim()} onClick={() => void runEarningsAction("note")} className="min-h-11 rounded-xl px-3 text-xs">Add note</ActionButton>
                    </div>
                    {detail.kind === "callback" && detail.status === "needs_review" ? (
                      <ActionButton disabled={adminBusy || !adminReason.trim() || !(Number(manualProfit) > 0)} onClick={() => void reprocessStoredCallback()} className="mt-3 min-h-11 w-full rounded-xl px-3 text-xs">Reprocess stored callback</ActionButton>
                    ) : null}
                    <label className="mt-3 block text-xs text-[#5E4D42]" htmlFor="gg-manual-profit">Manual USD profit</label>
                    <div className="mt-1 flex flex-wrap gap-2">
                      <input id="gg-manual-profit" type="number" min="0.01" step="0.01" value={manualProfit} onChange={(event) => setManualProfit(event.target.value)} className="min-h-11 min-w-0 flex-1 rounded-xl border border-border bg-background px-3 text-xs" placeholder="0.00" />
                      <ActionButton disabled={adminBusy || !adminReason.trim() || !(Number(manualProfit) > 0)} onClick={() => void runEarningsAction("credit")} className="min-h-11 rounded-xl px-3 text-xs">Manual credit</ActionButton>
                    </div>
                  </div>
                ) : null}
                <details open={!isCreator} className={isCreator ? "rounded-2xl border border-[#E8D9CD] bg-[#FCF8F3] p-4" : "contents"}>
                  <summary className={isCreator ? "min-h-11 cursor-pointer list-none py-2 text-xs font-semibold text-[#7E513D] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#BD8061]" : "hidden"}>
                    Technical details (optional)
                    <span className="ml-2 text-[10px] font-normal text-[#9A887C]">Request, response and tracking fields</span>
                  </summary>
                  <div className="mt-3 space-y-3">
                <div className="flex flex-wrap gap-2">
                  {(["request", "response", "normalized"] as const).map((t) => (
                    <ActionButton
                      key={t}
                      type="button"
                      onClick={() => setActiveTab(t)}
                      className={
                        "min-h-10 rounded-full px-4 text-xs font-semibold capitalize " +
                        (activeTab === t
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-[#5E4D42]")
                      }
                    >
                      {t}
                    </ActionButton>
                  ))}
                </div>
                <div className="overflow-hidden rounded-2xl border border-border bg-foreground text-background">
                  <div className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
                    <span className="text-xs font-semibold">
                      {activeTab === "request"
                        ? "Original request"
                        : activeTab === "response"
                          ? "Xora response · HTTP " + detail.response.status
                          : "Normalized fields"}
                    </span>
                    <ActionButton
                      type="button"
                      onClick={() =>
                        void copy(
                          JSON.stringify(
                            activeTab === "request"
                              ? {
                                  method: detail.method,
                                  path: detail.requestPath,
                                  query: detail.query,
                                  headers: detail.headers,
                                  time: detail.click?.createdAt || null,
                                  rawBody: detail.rawBody,
                                }
                              : activeTab === "response"
                                ? detail.response
                                : detail.normalized,
                            null,
                            2,
                          ),
                          "JSON",
                        )
                      }
                      className="inline-flex min-h-11 items-center gap-2 rounded-full bg-surface/10 px-3 text-xs"
                    >
                      <Copy size={13} />
                      {copiedLabel === "JSON" ? "Copied" : "Copy JSON"}
                    </ActionButton>
                  </div>
                  {activeTab === "request" ? (
                    <div className="space-y-4 p-4">
                      <div className="rounded-xl border border-white/10 bg-black/20 p-3">
                        <p className="font-mono text-xs font-semibold">GET {detail.requestPath}</p>
                        <p className="mt-1 text-xs text-primary-foreground/70">
                          {detail.kind === "click" ? "Click time: " : "Received: "}
                          {detail.click?.createdAt || detail.time || "Unknown"}
                        </p>
                      </div>
                      <div>
                        <p className="mb-2 text-xs font-semibold text-primary-foreground/70">Query parameters</p>
                        <div className="overflow-hidden rounded-xl border border-white/10">
                          {Object.entries(detail.query).length ? (
                            Object.entries(detail.query).map(([key, value]) => (
                              <div
                                key={key}
                                className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3 py-2 last:border-0"
                              >
                                <code className="text-xs">{key}</code>
                                <span className="break-all text-xs text-primary-foreground/80">{value}</span>
                                {detail.unknownFields.includes(key) ? (
                                  <span className="rounded-full bg-amber-300/15 px-2 py-1 text-xs text-amber-200">
                                    Unknown parameter
                                  </span>
                                ) : null}
                              </div>
                            ))
                          ) : (
                            <p className="p-3 text-xs text-primary-foreground/50">No query parameters</p>
                          )}
                        </div>
                      </div>
                      <div>
                        <p className="mb-2 text-xs font-semibold text-primary-foreground/70">Headers</p>
                        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-black/20 p-3 font-mono text-xs leading-5">
                          {JSON.stringify(detail.headers, null, 2)}
                        </pre>
                      </div>
                      <div>
                        <p className="mb-2 text-xs font-semibold text-primary-foreground/70">
                          Raw body {detail.rawBodyTruncated ? "· truncated" : ""}
                        </p>
                        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-black/20 p-3 font-mono text-xs leading-5">
                          {detail.rawBody || "Empty request body"}
                        </pre>
                      </div>
                    </div>
                  ) : activeTab === "response" ? (
                    <div className="space-y-3 p-4">
                      <div className="inline-flex items-center gap-2 rounded-full bg-emerald-400/15 px-3 py-1.5 text-xs font-semibold text-emerald-200">
                        HTTP {detail.response.status} · {detail.response.text}
                      </div>
                      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-black/20 p-3 font-mono text-xs leading-5">
                        {JSON.stringify(detail.response, null, 2)}
                      </pre>
                    </div>
                  ) : (
                    <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all p-4 font-mono text-xs leading-5">
                      {JSON.stringify(detail.normalized, null, 2)}
                    </pre>
                  )}
                </div>
                  </div>
                </details>
                <div className="flex flex-wrap gap-2">
                  <ActionButton
                    type="button"
                    onClick={() => void copy(curlFor(detail), "cURL")}
                    className="inline-flex min-h-11 items-center gap-2 rounded-full border border-border bg-surface px-4 text-xs font-semibold text-[#5E4D42]"
                  >
                    <Copy size={14} />
                    {copiedLabel === "cURL" ? "Copied" : "Copy as cURL"}
                  </ActionButton>
                  {mode === "admin" && (
                    <ActionButton
                      type="button"
                      onClick={() => void copy(evidence(detail), "Evidence")}
                      className="inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-4 text-xs font-semibold text-primary-foreground"
                    >
                      <Copy size={14} />
                      {copiedLabel === "Evidence" ? "Copied" : "Copy evidence"}
                    </ActionButton>
                  )}
                </div>
              </div>
            )}
          </aside>
        </div>,
        document.body,
      ) : null}
      {manualCopyText && mounted ? createPortal((
        <div role="dialog" aria-modal="true" aria-label="Copy text manually" className="fixed inset-0 z-[1000] grid place-items-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-5 shadow-2xl">
            <h3 className="text-sm font-semibold text-foreground">Press and hold to copy</h3>
            <textarea readOnly autoFocus value={manualCopyText} onFocus={(event) => event.currentTarget.select()} className="mt-3 min-h-28 w-full rounded-xl border border-border bg-background p-3 font-mono text-xs text-foreground" />
            <ActionButton type="button" onClick={() => setManualCopyText("")} className="mt-3 min-h-11 rounded-xl bg-primary px-4 text-xs font-semibold text-primary-foreground">Close</ActionButton>
          </div>
        </div>
      ), document.body) : null}
    </section>
  );
}
