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
    }) as Record<string, string>
  )[s] || s.replaceAll("_", " ");
const money = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return "—";
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const ago = (value: string) => {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return seconds + "s ago";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m ago";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "h ago";
  return Math.floor(seconds / 86400) + "d ago";
};
export function GoldenGooseCallbackInspector({
  mode,
  focusClickId,
}: {
  mode: InspectorMode;
  focusClickId?: string;
}) {
  const [status, setStatus] = useState("all");
  const [eventFilter, setEventFilter] = useState("all");
  const [range, setRange] = useState<(typeof ranges)[number]>("24h");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [activeTab, setActiveTab] = useState<"request" | "response" | "normalized">("request");
  const [paused, setPaused] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [toast, setToast] = useState("");
  const [freshIds, setFreshIds] = useState<Set<string>>(new Set());
  const previousIds = useRef<Set<string> | null>(null);
  const [lastUpdated, setLastUpdated] = useState(Date.now());
  const queryString = new URLSearchParams({
    status,
    event: eventFilter,
    q: search,
    range,
  }).toString();
  const listQuery = useQuery({
    queryKey: ["golden-goose", "callback-inspector", mode, status, range, search],
    queryFn: () =>
      commerceFetch<{
        ok: true;
        rows: CallbackRow[];
        summary?: Record<string, number>;
        creatorTotals?: Array<{
          creator_id: string;
          creator_name: string;
          received: number;
          converted: number;
        }>;
      }>(
        (mode === "admin" ? "/api/gg/admin/callbacks" : "/api/gg/creator-callbacks") +
          "?" +
          queryString,
      ),
    refetchInterval: () =>
      !paused && typeof document !== "undefined" && document.visibilityState === "visible"
        ? 15000
        : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  });
  const detailQuery = useQuery({
    queryKey: ["golden-goose", "callback-detail", selectedId],
    queryFn: () =>
      commerceFetch<{ ok: true; detail: CallbackDetail }>(
        "/api/gg/callbacks/" + encodeURIComponent(selectedId),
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
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);
  const rows = useMemo(() => listQuery.data?.rows || [], [listQuery.data?.rows]);
  useEffect(() => {
    const current = new Set(rows.map((row) => row.id));
    const previous = previousIds.current;
    previousIds.current = current;
    if (previous) {
      const added = new Set([...current].filter((id) => !previous.has(id)));
      if (added.size) {
        setFreshIds(added);
        const timer = window.setTimeout(() => setFreshIds(new Set()), 3200);
        return () => window.clearTimeout(timer);
      }
    }
  }, [rows]);
  useEffect(() => {
    if (focusClickId) {
      setSearch(focusClickId);
      const match = rows.find((row) => row.clickId === focusClickId);
      if (match) setSelectedId(match.id);
    }
  }, [focusClickId, rows]);
  const summary = useMemo(() => {
    if (mode === "creator" && listQuery.data?.summary) return listQuery.data.summary;
    return {
      received: rows.length,
      converted: rows.filter((x) => x.status === "converted").length,
      pending: rows.filter((x) => x.status === "pending").length,
      needs_review: rows.filter((x) => x.status === "needs_review").length,
      unmatched: rows.filter((x) => x.status === "unmatched").length,
    };
  }, [mode, listQuery.data, rows]);
  const detail = detailQuery.data?.detail;
  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setToast(label + " copied");
    } catch {
      setToast("Could not copy. Check clipboard permission.");
    }
  }
  function curlFor(d: CallbackDetail) {
    const url =
      location.origin +
      (d.requestPath || "/api/webhooks/goldengoose") +
      (d.rawQueryString ? "?" + d.rawQueryString : "");
    const body = d.rawBody ? " --data-raw " + JSON.stringify(d.rawBody) : "";
    return (
      "curl -X " +
      (d.method || "GET") +
      " " +
      JSON.stringify(url) +
      (d.contentType ? " -H " + JSON.stringify("content-type: " + d.contentType) : "") +
      body
    );
  }
  function evidence(d: CallbackDetail) {
    const commission = Math.round(Number(d.profit || 0) * 100 * 0.25);
    return [
      "Golden Goose callback evidence",
      "Click ID: " + (d.click?.clickId || d.clickId || "unmatched"),
      "Creator: " + (d.click?.creatorName || d.creatorName || "Unknown"),
      "Offer: " + (d.click?.offer || d.offer || "Unknown"),
      "Click time: " + (d.click?.createdAt || "Unknown"),
      ...d.timeline.map(
        (t) =>
          t.time + " | " + (t.event || "sale") + " | " + t.status + " | HTTP " + t.responseStatus,
      ),
      "Profit: " + money(d.profit),
      "Creator commission (25%): " + money(commission / 100),
    ].join("\n");
  }
  const tiles = [
    ["received", "Received"],
    ["converted", "Converted"],
    ["pending", "Pending"],
    ["needs_review", "Needs review"],
    ["unmatched", "Unmatched"],
  ] as const;
  const filteredRows = rows;
  const panel = (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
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
            <span className="text-xs font-semibold uppercase tracking-[.16em] text-[#a84f31]">
              Callback inspector
            </span>
            <span className="text-[11px] text-stone-500">
              updated {mounted ? ago(new Date(lastUpdated).toISOString()) : "just now"}
            </span>
          </div>
          <h2 className="mt-1 text-xl font-semibold tracking-tight text-[#30231e]">
            Partner event stream
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPaused((x) => !x)}
            className="inline-flex h-11 items-center gap-2 rounded-full border border-[#e9ddd4] bg-white px-3 text-xs font-semibold text-[#624f45]"
          >
            {paused ? <Play size={14} /> : <Pause size={14} />} {paused ? "Resume" : "Pause"}
          </button>
          <button
            type="button"
            onClick={() => {
              void listQuery.refetch();
              if (selectedId) void detailQuery.refetch();
            }}
            className="inline-flex h-11 items-center gap-2 rounded-full border border-[#e9ddd4] bg-white px-3 text-xs font-semibold text-[#624f45]"
          >
            <RefreshCw size={14} className={listQuery.isFetching ? "animate-spin" : ""} />
            Refresh
          </button>
        </div>
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {tiles.map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setStatus(key === "received" ? "all" : key)}
            className={
              "min-w-[112px] flex-1 rounded-2xl border px-3 py-3 text-left transition " +
              (status === (key === "received" ? "all" : key)
                ? "border-[#b65332] bg-[#fff3ec]"
                : "border-[#eee3db] bg-white")
            }
          >
            <span className="block whitespace-nowrap text-[11px] text-stone-500">{label}</span>
            <span className="mt-1 block text-2xl font-semibold tabular-nums text-[#30231e]">
              {summary[key] || 0}
            </span>
          </button>
        ))}
      </div>
      <div className="space-y-3 rounded-2xl border border-[#eadfd7] bg-white p-3 sm:p-4">
        <label className="flex h-12 items-center gap-2 rounded-xl border border-[#eadfd7] bg-[#fcf8f4] px-3">
          <Search size={16} className="text-stone-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Paste a click ID or partner event ID"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-stone-400"
          />
        </label>
        <div className="flex flex-wrap gap-2">
          {statuses.map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setStatus(value)}
              className={
                "min-h-11 rounded-full border px-3 text-xs font-semibold " +
                (status === value
                  ? "border-[#ae5131] bg-[#ae5131] text-white"
                  : "border-[#eadfd7] bg-white text-[#69564c]")
              }
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          {ranges.map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setRange(value)}
              className={
                "min-h-10 rounded-full px-4 text-xs font-semibold " +
                (range === value ? "bg-[#f0dfd4] text-[#8f432a]" : "bg-[#f8f3ef] text-stone-500")
              }
            >
              {value}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="self-center pr-1 text-[11px] text-stone-400">Event</span>
          {["all", "subs", "redeem", "rebill", "unsubs", "hold"].map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setEventFilter(value)}
              className={
                "min-h-10 rounded-full border px-3 text-xs font-semibold " +
                (eventFilter === value
                  ? "border-[#ad5232] bg-[#f6e7de] text-[#8f432a]"
                  : "border-[#eadfd7] bg-white text-stone-500")
              }
            >
              {value === "all" ? "All events" : value}
            </button>
          ))}
        </div>
      </div>
      <div className="overflow-hidden rounded-2xl border border-[#eadfd7] bg-white">
        <div className="flex items-center justify-between border-b border-[#f0e8e2] px-4 py-3">
          <p className="text-xs font-semibold text-[#4b382f]">
            Newest first{" "}
            <span className="font-normal text-stone-400">· {filteredRows.length} events</span>
          </p>
          {listQuery.isFetching && <span className="text-[11px] text-stone-400">Refreshing…</span>}
        </div>
        {listQuery.isLoading ? (
          <div className="space-y-2 p-4">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-14 animate-pulse rounded-xl bg-[#f7f1ec]" />
            ))}
          </div>
        ) : listQuery.isError ? (
          <div className="p-8 text-center text-sm text-rose-700">
            Callback activity could not be loaded.{" "}
            <button onClick={() => void listQuery.refetch()} className="underline">
              Try again
            </button>
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-semibold text-[#4b382f]">No callbacks in this view</p>
            <p className="mt-1 text-xs text-stone-500">
              New partner requests will appear here when received.
            </p>
          </div>
        ) : (
          <div aria-live="polite" className="divide-y divide-[#f2eae4]">
            {filteredRows.map((row) => (
              <button
                type="button"
                key={row.id}
                onClick={() => {
                  setSelectedId(row.id);
                  setActiveTab("request");
                }}
                className={
                  "flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-[#fcf7f3] " +
                  (selectedId === row.id
                    ? "bg-[#fff5ef]"
                    : freshIds.has(row.id)
                      ? "bg-emerald-50/70"
                      : "")
                }
              >
                <span
                  className={
                    "size-2 shrink-0 rounded-full " +
                    (row.status === "converted"
                      ? "bg-emerald-500"
                      : row.status === "needs_review"
                        ? "bg-amber-500"
                        : row.status === "unmatched"
                          ? "bg-rose-500"
                          : row.status === "duplicate"
                            ? "bg-stone-400"
                            : "bg-sky-500")
                  }
                ></span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold capitalize text-[#46352d]">
                      {statusLabel(row.status)}
                    </span>
                    {row.event && (
                      <span className="rounded-md bg-[#f4ebe5] px-2 py-0.5 text-xs font-semibold uppercase text-[#8e5038]">
                        {row.event}
                      </span>
                    )}
                    {mode === "admin" && row.creatorName && (
                      <span className="text-[10px] text-stone-500">{row.creatorName}</span>
                    )}
                  </span>
                  <span className="mt-1 block truncate font-mono text-[11px] text-stone-500">
                    {row.shortClickId || row.partnerEventId || "No click ID"}{" "}
                    <span className="font-sans">· {row.offer || "Unknown offer"}</span>
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block text-xs font-semibold tabular-nums text-[#3f3029]">
                    {money(row.profit)}
                  </span>
                  <span className="mt-1 block text-[10px] text-stone-400">
                    {mounted ? ago(row.time) : "—"}
                  </span>
                </span>
                <ChevronRight size={15} className="shrink-0 text-stone-300" />
              </button>
            ))}
          </div>
        )}
      </div>
      {mode === "admin" && listQuery.data?.creatorTotals?.length ? (
        <div className="rounded-2xl border border-[#eadfd7] bg-white p-4">
          <h3 className="text-xs font-semibold text-[#4b382f]">Creator totals</h3>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {listQuery.data.creatorTotals.map((c) => (
              <div key={c.creator_id} className="rounded-xl bg-[#faf5f0] p-3">
                <p className="truncate text-xs font-semibold text-[#4b382f]">{c.creator_name}</p>
                <p className="mt-1 text-[11px] text-stone-500">
                  {c.received} received · {c.converted} converted
                </p>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
  return (
    <section className="relative min-w-0">
      {mode === "admin" ? panel : <div className="w-full">{panel}</div>}
      {selectedId && (
        <div
          className="fixed inset-0 z-[80] flex items-end justify-center bg-black/35 md:items-stretch md:justify-end"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSelectedId("");
          }}
        >
          <aside className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-[#eadfd7] bg-[#fffdfb] shadow-2xl md:my-3 md:mr-3 md:h-[calc(100vh-24px)] md:max-h-none md:rounded-3xl">
            <div className="flex items-start justify-between gap-3 border-b border-[#eee4dc] p-4 sm:p-5">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-[.16em] text-[#a84f31]">
                  Request detail
                </p>
                <h3 className="mt-1 text-lg font-semibold text-[#30231e]">
                  {detail ? statusLabel(detail.status) : "Loading callback…"}
                </h3>
                {detail && (
                  <p className="mt-1 text-xs text-stone-500">{detail.diagnosticMessage}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setSelectedId("")}
                className="grid size-11 shrink-0 place-items-center rounded-full bg-[#f5eee8] text-[#5d493e]"
                aria-label="Close detail"
              >
                <X size={18} />
              </button>
            </div>
            {detailQuery.isLoading ? (
              <div className="space-y-3 p-5">
                <div className="h-20 animate-pulse rounded-xl bg-[#f4ede7]" />
                <div className="h-40 animate-pulse rounded-xl bg-[#f4ede7]" />
              </div>
            ) : detailQuery.isError || !detail ? (
              <div className="p-6 text-sm text-rose-700">Could not load this callback detail.</div>
            ) : (
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
                <div className="rounded-2xl border border-[#eadfd7] bg-[#fcf7f2] p-4">
                  <p className="text-sm font-semibold text-[#44332b]">
                    {detail.status === "converted"
                      ? "Sale recorded"
                      : detail.status === "pending"
                        ? "Lead pending"
                        : detail.status === "unmatched"
                          ? "Click not matched"
                          : detail.status === "duplicate"
                            ? "Duplicate callback"
                            : detail.status === "needs_review"
                              ? "Review required"
                              : "Callback received"}
                  </p>
                  <p className="mt-1 text-xs leading-5 text-stone-600">
                    {detail.diagnosticMessage}
                  </p>
                  <p className="mt-2 text-[11px] font-semibold text-[#9a4a2e]">
                    Next step:{" "}
                    {detail.status === "unmatched"
                      ? "Compare this exact P1 with Golden Goose P1 statistics."
                      : detail.status === "needs_review"
                        ? "Review the original request values before reconciling."
                        : detail.status === "pending"
                          ? "Wait for the confirmed sale callback."
                          : "Reconcile this event against the partner report."}
                  </p>
                </div>
                <div className="rounded-2xl border border-[#eadfd7] bg-white p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                      Full click ID
                    </span>
                    <button
                      type="button"
                      onClick={() => void copy(detail.clickId || "", "Click ID")}
                      className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[#f5eee8] px-3 text-xs font-semibold text-[#8d442c]"
                    >
                      <Copy size={14} />
                      Copy
                    </button>
                  </div>
                  <p className="mt-2 break-all font-mono text-xs text-[#3f3029]">
                    {detail.clickId || "No matched click ID"}
                  </p>
                </div>
                <div className="rounded-2xl border border-[#eadfd7] bg-white p-4">
                  <h4 className="text-xs font-semibold text-[#4b382f]">Click timeline</h4>
                  <ol className="mt-3 space-y-3 border-l border-[#e7d6ca] pl-4">
                    {detail.click && (
                      <li className="relative text-xs">
                        <span className="absolute -left-[21px] top-1 size-2 rounded-full bg-[#b65a38]" />
                        <p className="font-semibold text-[#49372e]">Click created</p>
                        <p className="mt-0.5 text-stone-500">{detail.click.createdAt}</p>
                      </li>
                    )}
                    {detail.timeline.map((t) => (
                      <li key={t.requestId} className="relative text-xs">
                        <span className="absolute -left-[21px] top-1 size-2 rounded-full bg-emerald-500" />
                        <p className="font-semibold text-[#49372e]">
                          {t.event || "Sale"} · {statusLabel(t.status)}
                        </p>
                        <p className="mt-0.5 text-stone-500">
                          {t.time} · HTTP {t.responseStatus} {t.responseText}
                        </p>
                      </li>
                    ))}
                  </ol>
                </div>
                <div className="rounded-2xl border border-[#eadfd7] bg-white p-4">
                  <h4 className="text-xs font-semibold text-[#4b382f]">Earnings</h4>
                  <div className="mt-3 flex items-center justify-between text-xs">
                    <span className="text-stone-500">Partner profit</span>
                    <b>{money(detail.profit)}</b>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-xs">
                    <span className="text-stone-500">25% creator commission</span>
                    <b className="text-emerald-700">
                      {money(Math.round(Number(detail.profit || 0) * 100 * 0.25) / 100)}
                    </b>
                  </div>
                  <p className="mt-2 text-[11px] text-stone-500">
                    State: {statusLabel(detail.status)} · USD
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {(["request", "response", "normalized"] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setActiveTab(t)}
                      className={
                        "min-h-10 rounded-full px-4 text-xs font-semibold capitalize " +
                        (activeTab === t
                          ? "bg-[#ad5232] text-white"
                          : "bg-[#f3ebe5] text-[#68544a]")
                      }
                    >
                      {t}
                    </button>
                  ))}
                </div>
                <div className="overflow-hidden rounded-2xl border border-[#eadfd7] bg-[#251e1a] text-[#f7eee8]">
                  <div className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
                    <span className="text-xs font-semibold">
                      {activeTab === "request"
                        ? "Original request"
                        : activeTab === "response"
                          ? "Xora response · HTTP " + detail.response.status
                          : "Normalized fields"}
                    </span>
                    <button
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
                      className="inline-flex min-h-11 items-center gap-2 rounded-full bg-white/10 px-3 text-xs"
                    >
                      <Copy size={13} />
                      Copy JSON
                    </button>
                  </div>
                  {activeTab === "request" ? (
                    <div className="space-y-4 p-4">
                      <div>
                        <p className="mb-2 text-xs font-semibold text-white/70">Query parameters</p>
                        <div className="overflow-hidden rounded-xl border border-white/10">
                          {Object.entries(detail.query).length ? (
                            Object.entries(detail.query).map(([key, value]) => (
                              <div
                                key={key}
                                className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3 py-2 last:border-0"
                              >
                                <code className="text-xs">{key}</code>
                                <span className="break-all text-xs text-white/80">{value}</span>
                                {detail.unknownFields.includes(key) ? (
                                  <span className="rounded-full bg-amber-300/15 px-2 py-1 text-xs text-amber-200">
                                    Unknown parameter
                                  </span>
                                ) : null}
                              </div>
                            ))
                          ) : (
                            <p className="p-3 text-xs text-white/50">No query parameters</p>
                          )}
                        </div>
                      </div>
                      <div>
                        <p className="mb-2 text-xs font-semibold text-white/70">Headers</p>
                        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-black/20 p-3 font-mono text-xs leading-5">
                          {JSON.stringify(detail.headers, null, 2)}
                        </pre>
                      </div>
                      <div>
                        <p className="mb-2 text-xs font-semibold text-white/70">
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
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void copy(curlFor(detail), "cURL")}
                    className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[#e8d9ce] bg-white px-4 text-xs font-semibold text-[#6c5144]"
                  >
                    <Copy size={14} />
                    Copy as cURL
                  </button>
                  {mode === "admin" && (
                    <button
                      type="button"
                      onClick={() => void copy(evidence(detail), "Evidence")}
                      className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[#ad5232] px-4 text-xs font-semibold text-white"
                    >
                      <Copy size={14} />
                      Copy evidence
                    </button>
                  )}
                </div>
              </div>
            )}
          </aside>
        </div>
      )}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 left-1/2 z-[120] flex -translate-x-1/2 items-center gap-2 rounded-full bg-[#30231e] px-5 py-3 text-sm font-semibold text-white shadow-2xl"
        >
          <Check size={16} className="text-emerald-300" />
          {toast}
        </div>
      )}
    </section>
  );
}
