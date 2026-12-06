import { useState } from "react";
import { toast } from "sonner";
import { copyText } from "@/components/xora/ui/clipboard";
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
  const [clickLookup, setClickLookup] = useState("");
  const [focusClickId, setFocusClickId] = useState("");
  const { data: offersData, refetch: refetchOffers } = useQuery({
    queryKey: ["golden-goose", "offers"],
    queryFn: () => commerceFetch<{ ok: true; offers: Offer[] }>("/api/gg/offers"),
  });
  const { data, refetch, isFetching } = useQuery({
    queryKey: ["golden-goose", "creator-stats"],
    queryFn: () => commerceFetch<Dashboard>("/api/gg/creator-stats"),
    refetchInterval: 15000,
  });
  const offers = offersData?.offers || [];
  const activeOffers = offers.filter((x) => x.active);
  const diagnostics = data?.postbackDiagnostics || [];
  const issues = diagnostics.filter((x) => issueStatuses.has(x.processingStatus));
  const fresh = issues.slice(0, 3);
  const older = issues.slice(3);
  const accepted = diagnostics.filter((x) => !issueStatuses.has(x.processingStatus));
  const clicks = (data?.recent || []).filter(
    (x) => !clickLookup || x.click_id.toLowerCase().includes(clickLookup.toLowerCase()),
  );
  async function copy(value: string, label: string) {
    const copiedSuccessfully = await copyText(value);
    if (copiedSuccessfully) {
      toast.success(label + " copied");
      setCopied(label + " copied");
    } else {
      toast.error("Copy failed. Select and copy the text manually.");
      setCopied("Copy failed. Select and copy manually.");
    }
    window.setTimeout(() => setCopied(""), 1800);
  }
  async function createLink() {
    setBusy("create");
    setNotice("");
    setShareUrl("");
    setDirectUrl("");
    try {
      const key = offerKey || activeOffers[0]?.offerKey || "";
      if (!key) throw new Error("No active Golden Goose offers are available.");
      const result = await commerceFetch<{ ok: true; redirectUrl: string; directOfferUrl: string }>(
        "/api/gg/click",
        { method: "POST", body: JSON.stringify({ offerKey: key }) },
      );
      setShareUrl(result.redirectUrl);
      setDirectUrl(result.directOfferUrl);
      setNotice("Links ready. Every visitor opening a shared link receives a unique P1 click ID.");
      await refetch();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not create the affiliate link.");
    } finally {
      setBusy("");
    }
  }
  async function revoke(id: string) {
    if (!window.confirm("Revoke this link? Existing click and callback history will be preserved."))
      return;
    setBusy(id);
    try {
      await commerceFetch("/api/gg/creator-clicks/" + encodeURIComponent(id), { method: "DELETE" });
      setNotice("Link revoked. Historical records are preserved.");
      await refetch();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not revoke this link.");
    } finally {
      setBusy("");
    }
  }
  const tone = (s: string) =>
    issueStatuses.has(s)
      ? "border-amber-500/30 bg-amber-500/10 text-amber-800"
      : s === "converted"
        ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-700"
        : "border-border bg-muted/40 text-muted-foreground";
  function DiagnosticCard({ item, compact = false }: { item: Diagnostic; compact?: boolean }) {
    return (
      <article
        className={
          "relative min-w-0 rounded-[22px] border border-border bg-background " +
          (compact ? "p-3" : "p-4")
        }
      >
        <span className="absolute inset-y-0 left-0 w-1 bg-amber-500" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <b className="text-[10px] uppercase tracking-wider text-amber-800">
            {item.diagnosticCode.replaceAll("_", " ")}
          </b>
          <span
            className={"rounded-full border px-2 py-1 text-[9px] " + tone(item.processingStatus)}
          >
            {item.processingStatus}
          </span>
        </div>
        <p className="mt-3 text-[13px] leading-6">{item.diagnosticMessage}</p>
        <div className="mt-3 rounded-xl border border-border bg-muted/25 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[9px] font-bold uppercase text-muted-foreground">
              Actual visitor click ID
            </span>
            <button
              type="button"
              onClick={() => item.clickId && void copy(item.clickId, "Click ID")}
              disabled={!item.clickId}
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2 py-1.5 text-[10px] font-semibold"
            >
              <Copy className="size-3" />
              Copy ID
            </button>
          </div>
          <code className="mt-2 block break-all font-mono text-[11px]">
            {item.clickId || "No click ID received"}
          </code>
        </div>
        <div className="mt-3 flex flex-wrap gap-3 text-[10px] text-muted-foreground">
          <span>
            <Clock3 className="mr-1 inline size-3" />
            {new Date(item.receivedAt).toLocaleString()}
          </span>
          {item.eventType ? <span>Event · {item.eventType}</span> : null}
          {item.offerId ? <span>Offer · {item.offerId}</span> : null}
          {item.partnerEventId ? <span>Ref · {item.partnerEventId}</span> : null}
        </div>
        <details className="mt-3 border-t border-border pt-3">
          <summary className="flex cursor-pointer list-none items-center justify-between text-[10px] font-semibold text-muted-foreground">
            Inspect payload <ChevronDown className="size-3.5" />
          </summary>
          <div className="mt-3 grid gap-3 xl:grid-cols-2">
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted/40 p-2 text-[10px]">
              {JSON.stringify(item.rawFields || {}, null, 2)}
            </pre>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted/40 p-2 text-[10px]">
              {JSON.stringify(item.normalizedFields || {}, null, 2)}
            </pre>
          </div>
        </details>
      </article>
    );
  }
  return (
    <section className="space-y-5 sm:space-y-6">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[.22em] text-primary">
            Creator Studio / Partner network
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h2 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
              Affiliate offers
            </h2>
            <span className="rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 text-[9px] font-bold uppercase text-emerald-700">
              Live tracking
            </span>
          </div>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
            Partner clicks, verified conversions, USD earnings and callback health in one view.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void refetch();
            void refetchOffers();
          }}
          className="inline-flex min-h-11 items-center gap-2 self-start rounded-xl border border-border bg-surface px-4 text-xs font-semibold shadow-sm lg:self-auto"
        >
          <Activity className={"size-4 " + (isFetching ? "animate-pulse" : "")} />
          Refresh live data
        </button>
      </header>
      <section className="relative isolate overflow-hidden rounded-[30px] bg-[#30221d] p-5 text-[#fffaf4] shadow-[0_24px_70px_-32px_rgba(48,34,29,.6)] sm:p-7 lg:p-8">
        <div className="pointer-events-none absolute -right-16 -top-28 size-80 rounded-full bg-[#bd6546]/35 blur-3xl" />
        <div className="relative grid gap-7 lg:grid-cols-[1.1fr_.9fr] lg:items-end">
          <div>
            <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[.2em] text-[#eab18f]">
              <ShieldCheck className="size-4" />
              Partner earnings · USD
            </div>
            <p className="mt-5 text-xs text-white/65">Available creator commission</p>
            <p className="mt-1 font-display text-5xl font-semibold tracking-tight tabular-nums sm:text-6xl">
              {usd(data?.stats.payableCommissionMinor || 0)}
            </p>
            <p className="mt-3 max-w-md text-xs leading-5 text-white/60">
              Golden Goose profit is recorded in US dollars. Commission is calculated from
              partner-reported profit.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            <div className="rounded-2xl border border-white/10 bg-white/[.07] p-3.5">
              <p className="text-[9px] uppercase text-white/55">Visitor clicks</p>
              <p className="mt-2 text-2xl font-semibold">{data?.stats.clicks || 0}</p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/[.07] p-3.5">
              <p className="text-[9px] uppercase text-white/55">Conversions</p>
              <p className="mt-2 text-2xl font-semibold">{data?.stats.verifiedConversions || 0}</p>
            </div>
            <div className="col-span-2 rounded-2xl border border-white/10 bg-white/[.07] p-3.5 sm:col-span-1">
              <p className="text-[9px] uppercase text-white/55">Commission rate</p>
              <p className="mt-2 text-2xl font-semibold">
                {data?.stats.creatorCommissionPercent ?? 25}%
              </p>
            </div>
          </div>
        </div>
      </section>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.08fr)_minmax(360px,.92fr)]">
        <section className="min-w-0 overflow-hidden rounded-[28px] border border-border bg-surface shadow-card">
          <div className="flex items-start gap-3 border-b border-border/70 p-5 sm:p-6">
            <div className="grid size-11 shrink-0 place-items-center rounded-2xl bg-primary/10 text-primary">
              <Link2 className="size-5" />
            </div>
            <div>
              <p className="text-[9px] font-bold uppercase tracking-[.18em] text-primary">
                Link studio
              </p>
              <h3 className="mt-1 font-display text-xl font-semibold sm:text-2xl">
                Create a trackable link
              </h3>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                Each visitor opening your reusable link receives a fresh P1 click ID.
              </p>
            </div>
          </div>
          <div className="space-y-4 p-5 sm:p-6">
            <label className="block text-xs font-semibold">
              Choose a campaign
              <select
                value={offerKey || activeOffers[0]?.offerKey || ""}
                onChange={(e) => setOfferKey(e.target.value)}
                className="mt-2 min-h-12 w-full rounded-xl border border-border bg-background px-3 text-sm font-normal"
                disabled={!activeOffers.length}
              >
                {activeOffers.map((x) => (
                  <option key={x.offerKey} value={x.offerKey}>
                    {x.title}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => void createLink()}
              disabled={!activeOffers.length || !!busy}
              className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground shadow-lg disabled:opacity-50"
            >
              {busy === "create" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Plus className="size-4" />
              )}
              {busy === "create" ? "Building link…" : "Create affiliate link"}
              <ArrowUpRight className="size-4" />
            </button>
            {shareUrl || directUrl ? (
              <div className="grid gap-3 lg:grid-cols-2">
                {shareUrl ? (
                  <div className="min-w-0 rounded-2xl border border-primary/20 bg-primary/[.045] p-3">
                    <b className="text-xs">XoraTV share page</b>
                    <code className="mt-2 block break-all text-[10px] leading-5">{shareUrl}</code>
                    <button
                      onClick={() => void copy(shareUrl, "Share link")}
                      className="mt-3 inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-primary text-xs font-semibold text-primary-foreground"
                    >
                      <Copy className="size-3.5" />
                      Copy share link
                    </button>
                  </div>
                ) : null}
                {directUrl ? (
                  <div className="min-w-0 rounded-2xl border border-border bg-background p-3">
                    <b className="text-xs">Direct offer link</b>
                    <code className="mt-2 block break-all text-[10px] leading-5">{directUrl}</code>
                    <button
                      onClick={() => void copy(directUrl, "Direct link")}
                      className="mt-3 inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-foreground text-xs font-semibold text-background"
                    >
                      <Copy className="size-3.5" />
                      Copy direct link
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {shareUrl || directUrl ? (
              <div className="grid gap-3 lg:grid-cols-2">
                {shareUrl ? (
                  <div className="min-w-0 rounded-2xl border border-primary/20 bg-primary/[.045] p-3">
                    <b className="text-xs">XoraTV share page</b>
                    <code className="mt-2 block break-all text-[10px]">{shareUrl}</code>
                    <button
                      onClick={() => void copy(shareUrl, "Share link")}
                      className="mt-3 min-h-10 w-full rounded-lg bg-primary text-xs font-semibold text-primary-foreground"
                    >
                      <Copy className="mr-2 inline size-3.5" />
                      Copy share link
                    </button>
                  </div>
                ) : null}
                {directUrl ? (
                  <div className="min-w-0 rounded-2xl border border-border bg-background p-3">
                    <b className="text-xs">Direct offer link</b>
                    <code className="mt-2 block break-all text-[10px]">{directUrl}</code>
                    <button
                      onClick={() => void copy(directUrl, "Direct link")}
                      className="mt-3 min-h-10 w-full rounded-lg bg-foreground text-xs font-semibold text-background"
                    >
                      <Copy className="mr-2 inline size-3.5" />
                      Copy direct link
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {notice ? (
              <p
                role="status"
                className="rounded-xl border border-border bg-muted/30 p-3 text-xs leading-5"
              >
                {notice}
              </p>
            ) : null}
          </div>
        </section>
        <aside className="grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-1">
          <section className="min-w-0 rounded-[28px] border border-border bg-surface p-5 shadow-card sm:p-6">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-[9px] font-bold uppercase tracking-[.18em] text-primary">
                  Click ledger
                </p>
                <h3 className="mt-1 font-display text-xl font-semibold">Latest activity</h3>
              </div>
              <span className="text-[10px] text-muted-foreground">{clicks.length} records</span>
            </div>
            <div className="mt-3 flex h-11 items-center gap-2 rounded-xl border border-border bg-background px-3">
              <input
                value={clickLookup}
                onChange={(e) => setClickLookup(e.target.value)}
                placeholder="Paste a click ID"
                className="min-w-0 flex-1 bg-transparent text-xs outline-none"
              />
              <button
                type="button"
                onClick={() => setFocusClickId(clickLookup.trim())}
                disabled={!clickLookup.trim()}
                className="min-h-9 rounded-lg bg-primary px-3 text-[10px] font-semibold text-primary-foreground disabled:opacity-40"
              >
                Find
              </button>
            </div>
            {clicks.length ? (
              <div className="mt-4 max-h-[390px] space-y-2 overflow-y-auto pr-1">
                {clicks.slice(0, 8).map((x) => (
                  <article
                    key={x.click_id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setFocusClickId(x.click_id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setFocusClickId(x.click_id);
                      }
                    }}
                    className="w-full rounded-2xl border border-border bg-background p-3 text-left transition hover:border-primary/40"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold">
                        {x.offer_title || x.offer_key}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span
                          className={
                            "rounded-full px-2 py-1 text-[9px] font-bold " +
                            (x.status === "converted"
                              ? "bg-emerald-500/10 text-emerald-700"
                              : x.status === "pending"
                                ? "bg-amber-500/10 text-amber-800"
                                : "bg-muted text-muted-foreground")
                          }
                        >
                          {x.status === "converted"
                            ? "Converted"
                            : x.status === "pending"
                              ? "Pending"
                              : x.status === "cancelled"
                                ? "Cancelled"
                                : "Clicked"}
                        </span>
                        {x.status === "converted" ? (
                          <span className="text-[10px] font-semibold text-emerald-700">
                            {usd(x.payout_minor || 0)}
                          </span>
                        ) : null}
                      </span>
                    </div>
                    <code className="mt-2 block break-all font-mono text-[10px] leading-5">
                      {x.click_id.slice(0, 6)}...{x.click_id.slice(-4)}
                    </code>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <span className="text-[9px] text-muted-foreground">
                        {new Date(x.created_at).toLocaleString()}
                      </span>
                      <span className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void copy(x.click_id, "Click ID");
                          }}
                          className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-border px-2 text-[9px] font-semibold"
                        >
                          <Copy className="size-3" />
                          Copy ID
                        </button>
                        {x.is_share_seed === 1 ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void revoke(x.click_id);
                            }}
                            className="inline-flex min-h-9 items-center px-2 text-[9px] font-semibold text-destructive"
                          >
                            {busy === x.click_id ? "Revoking…" : "Revoke link"}
                          </button>
                        ) : null}
                      </span>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <p className="mt-4 rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">
                Share a link to see each visitor’s actual click ID here.
              </p>
            )}
          </section>
        </aside>
      </div>
      <GoldenGooseCallbackInspector mode="creator" focusClickId={focusClickId} />
      <p className="px-1 text-[10px] leading-5 text-muted-foreground">
        Each visitor receives a unique P1 click ID. Golden Goose profit is recorded in USD and
        matched to the corresponding click before creator commission is calculated.
      </p>
      {copied ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 left-1/2 z-[120] flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 rounded-full border border-primary/20 bg-foreground px-4 py-3 text-xs font-semibold text-background shadow-2xl"
        >
          <Check className="size-4" />
          {copied}
        </div>
      ) : null}
    </section>
  );
}
