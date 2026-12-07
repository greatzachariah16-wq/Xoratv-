import { useState } from "react";
import { toast } from "sonner";
import { CopyButton } from "@/components/xora/ui/CopyButton";
import { ActionButton } from "@/components/xora/ui/ActionButton";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowUpRight,
  ChevronDown,
  Clock3,
  Link2,
  Loader2,
  Plus,
  ShieldCheck,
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
    creatorCommissionMinor?: number;
    pendingCommissionMinor?: number;
    onHoldCommissionMinor?: number;
  };
  recent: Click[];
  links?: Array<{ token: string; offer_key: string; offer_title: string | null; created_at: string; link_revoked_at: string | null; click_count: number; conversion_count: number }>;
  postbackDiagnostics?: Diagnostic[];
  callbackInboxSummary?: { received: number; needsReview: number };
};
const issueStatuses = new Set(["needs_review", "unmatched", "pending_payout"]);
const creatorStatusLabel = (status: string) => ({
  clicked: "Opened",
  pending: "Lead received · waiting for confirmation",
  converted: "Sale confirmed · awaiting release",
  held: "On hold",
  cancelled: "Cancelled",
  needs_review: "Under review",
  forfeited: "Not eligible",
  duplicate: "Duplicate (ignored)",
  unmatched: "Unmatched",
} as Record<string, string>)[status] || status.replaceAll("_", " ");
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
  const [revokeTarget, setRevokeTarget] = useState("");
  const [notice, setNotice] = useState("");
  const [openLinkToken, setOpenLinkToken] = useState("");
  const focusClickId = "";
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
  const links = data?.links || [];
  async function createLink() {
    setBusy("create");
    setNotice("");
    setShareUrl("");
    setDirectUrl("");
    try {
      const key = offerKey || activeOffers[0]?.offerKey || "";
      if (!key) throw new Error("No active Golden Goose offers are available.");
      const result = await commerceFetch<{ ok: true; shareId: string; redirectUrl: string; directOfferUrl: string }>(
        "/api/gg/click",
        { method: "POST", body: JSON.stringify({ offerKey: key }) },
      );
      setShareUrl(result.redirectUrl);
      setDirectUrl(result.directOfferUrl);
      setOpenLinkToken(result.shareId);
      setNotice("Links ready. Choose the share-page link or the direct offer link. Every visitor receives a unique P1 click ID.");
      await refetch();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not create the affiliate link.");
    } finally {
      setBusy("");
    }
  }
  async function revoke(id: string) {
    setRevokeTarget(id);
  }
  async function confirmRevoke() {
    const id = revokeTarget;
    if (!id) return;
    setRevokeTarget("");
    setBusy(id);
    try {
      await commerceFetch("/api/gg/creator-clicks/" + encodeURIComponent(id), { method: "DELETE" });
      toast.success("Link revoked. Historical records are preserved.");
      await refetch();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not revoke this link.");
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
          <b className="text-xs uppercase tracking-wider text-amber-800">
            {creatorStatusLabel(item.processingStatus)}
          </b>
          <span
            className={"rounded-full border px-2 py-1 text-xs " + tone(item.processingStatus)}
          >
            {creatorStatusLabel(item.processingStatus)}
          </span>
        </div>
        <p className="mt-3 text-[13px] leading-6">{item.diagnosticMessage}</p>
        <div className="mt-3 rounded-xl border border-border bg-muted/25 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase text-muted-foreground">
              Actual visitor click ID
            </span>
            {item.clickId ? <CopyButton value={item.clickId} label="Copy ID" /> : <ActionButton disabled>Copy ID</ActionButton>}
          </div>
          <code className="mt-2 block break-all font-mono text-xs">
            {item.clickId || "No click ID received"}
          </code>
        </div>
        <div className="mt-3 flex flex-wrap gap-3 text-xs text-muted-foreground">
          <span>
            <Clock3 className="mr-1 inline size-3" />
            {new Date(item.receivedAt).toLocaleString()}
          </span>
          {item.eventType ? <span>Event · {item.eventType}</span> : null}
          {item.offerId ? <span>Offer · {item.offerId}</span> : null}
          {item.partnerEventId ? <span>Ref · {item.partnerEventId}</span> : null}
        </div>
        <details className="mt-3 border-t border-border pt-3">
          <summary className="flex cursor-pointer list-none items-center justify-between text-xs font-semibold text-muted-foreground">
            Inspect payload <ChevronDown className="size-3.5" />
          </summary>
          <div className="mt-3 grid gap-3 xl:grid-cols-2">
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted/40 p-2 text-xs">
              {JSON.stringify(item.rawFields || {}, null, 2)}
            </pre>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted/40 p-2 text-xs">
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
          <p className="text-xs font-bold uppercase tracking-[.22em] text-primary">
            Creator Studio / Partner network
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h2 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
              Affiliate offers
            </h2>
            <span className="rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 text-xs font-bold uppercase text-emerald-700">
              Live tracking
            </span>
          </div>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
            Partner clicks, verified conversions, USD earnings and callback health in one view.
          </p>
        </div>
        <ActionButton
          type="button"
          onClick={() => {
            void refetch();
            void refetchOffers();
          }}
          className="inline-flex min-h-11 items-center gap-2 self-start rounded-xl border border-border bg-surface px-4 text-xs font-semibold shadow-sm lg:self-auto"
        >
          <Activity className={"size-4 " + (isFetching ? "animate-pulse" : "")} />
          Refresh live data
        </ActionButton>
      </header>
      <section className="relative overflow-hidden rounded-[28px] border border-[#e8d9cd] bg-[#fffaf4] p-5 shadow-[0_20px_55px_-42px_rgba(55,37,27,.42)] sm:p-7 lg:p-8">
        <div className="pointer-events-none absolute -right-24 -top-28 size-80 rounded-full border border-[#b87556]/15" />
        <div className="relative grid gap-7 lg:grid-cols-[minmax(0,1fr)_minmax(340px,.9fr)] lg:items-center">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[.2em] text-[#a65337]">
              <ShieldCheck className="size-4" />
              Golden Goose · Partner earnings
            </div>
            <p className="mt-6 text-xs font-medium text-[#887467]">Available creator commission</p>
            <p className="mt-1 font-display text-5xl font-semibold tracking-[-.055em] text-[#35271f] tabular-nums sm:text-6xl">
              {usd(data?.stats.payableCommissionMinor ?? 0)}
            </p>
            <p className="mt-3 max-w-md text-xs leading-6 text-[#8b786c]">
              Commission is calculated from verified partner profit and shown in US dollars.
            </p>
          </div>
          <div className="min-w-0 border-t border-[#e9ddd2] pt-5 lg:border-l lg:border-t-0 lg:pl-7 lg:pt-0">
            <div className="grid grid-cols-3 divide-x divide-[#e9ddd2]">
              <div className="min-w-0 px-2 first:pl-0">
                <p className="text-[9px] font-bold uppercase tracking-[.12em] text-[#9b887b]">Clicks</p>
                <p className="mt-2 text-2xl font-semibold tracking-tight text-[#45352b] tabular-nums">{data?.stats.clicks || 0}</p>
              </div>
              <div className="min-w-0 px-3">
                <p className="text-[9px] font-bold uppercase tracking-[.12em] text-[#9b887b]">Conversions</p>
                <p className="mt-2 text-2xl font-semibold tracking-tight text-[#45352b] tabular-nums">{data?.stats.verifiedConversions || 0}</p>
              </div>
              <div className="min-w-0 px-3 pr-0">
                <p className="text-[9px] font-bold uppercase tracking-[.12em] text-[#9b887b]">Rate</p>
                <p className="mt-2 text-2xl font-semibold tracking-tight text-[#45352b] tabular-nums">{data?.stats.creatorCommissionPercent ?? 25}%</p>
              </div>
            </div>
            <div className="mt-6 grid grid-cols-2 gap-5 border-t border-[#e9ddd2] pt-4">
              <div>
                <p className="text-[10px] font-medium text-[#9b887b]">Pending commission</p>
                <p className="mt-1 text-lg font-semibold text-[#59483d] tabular-nums">{usd(data?.stats.pendingCommissionMinor || 0)}</p>
              </div>
              <div>
                <p className="text-[10px] font-medium text-[#9b887b]">On hold</p>
                <p className="mt-1 text-lg font-semibold text-[#59483d] tabular-nums">{usd(data?.stats.onHoldCommissionMinor || 0)}</p>
              </div>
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
              <p className="text-xs font-bold uppercase tracking-[.18em] text-primary">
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
            <div className="space-y-2">
              <p className="text-xs font-semibold">Choose a campaign</p>
              <div role="radiogroup" aria-label="Choose a campaign" className="grid gap-2 sm:grid-cols-2">
                {activeOffers.map((offer) => (
                  <ActionButton key={offer.offerKey} type="button" role="radio" aria-checked={(offerKey || activeOffers[0]?.offerKey) === offer.offerKey} onClick={() => setOfferKey(offer.offerKey)} className={"min-h-11 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary " + ((offerKey || activeOffers[0]?.offerKey) === offer.offerKey ? "border-primary bg-primary/10 text-foreground" : "border-border bg-background text-muted-foreground")}>
                    {offer.title}
                  </ActionButton>
                ))}
              </div>
            </div>
            <ActionButton
              type="button"
              onClick={() => void createLink()}
              disabled={!activeOffers.length || !!busy}
              className="inline-flex min-h-10 w-auto self-start items-center justify-center gap-2 rounded-xl bg-primary px-4 text-xs font-semibold text-primary-foreground shadow-sm transition hover:brightness-95 disabled:opacity-50"
            >
              {busy === "create" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Plus className="size-4" />
              )}
              {busy === "create" ? "Building link…" : "Create link"}
              <ArrowUpRight className="size-4" />
            </ActionButton>
            {shareUrl && directUrl ? (
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <div className="min-w-0 rounded-2xl border border-[#e8d9cd] bg-[#fffdf9] p-3">
                  <b className="text-xs text-[#49372d]">XoraTV share page</b>
                  <code className="mt-2 block break-all text-[11px] leading-5 text-[#806e62]">{shareUrl}</code>
                  <CopyButton value={shareUrl} label="Copy share-page link" className="mt-3 w-full justify-center" />
                </div>
                <div className="min-w-0 rounded-2xl border border-[#e8d9cd] bg-[#fffdf9] p-3">
                  <b className="text-xs text-[#49372d]">Direct offer link</b>
                  <code className="mt-2 block break-all text-[11px] leading-5 text-[#806e62]">{directUrl}</code>
                  <CopyButton value={directUrl} label="Copy direct offer link" className="mt-3 w-full justify-center" />
                </div>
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
          <section className="min-w-0 rounded-[26px] border border-[#e8d9cd] bg-[#fffdf9] p-5 shadow-[0_16px_42px_-36px_rgba(55,37,27,.35)] sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[.18em] text-[#a65337]">Link ledger</p>
                <h3 className="mt-1 font-display text-xl font-semibold text-[#3d3029]">Your offers</h3>
              </div>
              <span className="rounded-full border border-[#eadbd0] bg-[#f8f0e9] px-3 py-1.5 text-[10px] font-semibold text-[#8b6a58]">{links.length} links</span>
            </div>
            {links.length ? (
              <div className="mt-4 max-h-[430px] space-y-2 overflow-y-auto pr-1">
                {links.map((link) => {
                  const expanded = openLinkToken === link.token;
                  const origin = typeof window !== "undefined" ? window.location.origin : "";
                  const shareHref = origin + "/gg/share-page/" + link.token + "?p1={p1}";
                  const directHref = origin + "/gg/direct/" + link.token + "?p1={p1}";
                  return (
                    <article key={link.token} className="overflow-hidden rounded-[18px] border border-[#eee2d8] bg-white transition-colors hover:border-[#d9b9a8]">
                      <div className="flex items-center gap-3 p-3">
                        <button
                          type="button"
                          aria-expanded={expanded}
                          onClick={() => setOpenLinkToken(expanded ? "" : link.token)}
                          className="min-w-0 flex-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-[#bd8061] focus-visible:ring-offset-2"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-xs font-semibold text-[#49372d]">{link.offer_title || link.offer_key}</span>
                            <span className={"shrink-0 rounded-full px-2 py-1 text-[9px] font-semibold " + (link.link_revoked_at ? "bg-[#f5e9e4] text-[#9b5740]" : "bg-[#eef4ed] text-[#5c795d]")}>{link.link_revoked_at ? "Revoked" : "Active"}</span>
                          </div>
                          <p className="mt-1.5 text-[10px] text-[#9a887c]">{new Date(link.created_at).toLocaleString()}</p>
                          <p className="mt-1 text-[10px] font-medium text-[#806e62]">{link.click_count} clicks <span className="px-1 text-[#c2afa2]">·</span> {link.conversion_count} conversions</p>
                        </button>
                        <button type="button" onClick={() => setOpenLinkToken(expanded ? "" : link.token)} aria-label={expanded ? "Collapse offer details" : "Open offer details"} className="grid size-9 shrink-0 place-items-center rounded-xl border border-[#eee2d8] bg-[#fcf8f3] text-[#8d5b44] transition hover:bg-[#f6ece4]">
                          <ChevronDown className={"size-4 transition-transform " + (expanded ? "rotate-180" : "")} />
                        </button>
                        <ActionButton type="button" onClick={() => void revoke(link.token)} disabled={!!link.link_revoked_at || !!busy} className="min-h-9 shrink-0 rounded-xl border border-[#ead9ce] px-3 text-[10px] font-semibold text-[#9b5740] disabled:opacity-50">
                          {link.link_revoked_at ? "Revoked" : busy === link.token ? "Revoking…" : "Revoke"}
                        </ActionButton>
                      </div>
                      {expanded ? (
                        <div className="border-t border-[#eee2d8] bg-[#fcf8f3] p-3.5">
                          {link.link_revoked_at ? (
                            <p className="text-xs leading-5 text-[#9a887c]">This link has been revoked and can no longer be opened or shared.</p>
                          ) : (
                            <>
                              <p className="text-[9px] font-bold uppercase tracking-[.16em] text-[#a65337]">Reusable offer link</p>
                              <code className="mt-2 block break-all rounded-xl border border-[#eee2d8] bg-white p-3 font-mono text-[10px] leading-5 text-[#6e594d]">{shareHref}</code>
                              <div className="mt-3 flex flex-wrap items-center gap-2">
                                <CopyButton value={shareHref} label="Copy link" className="min-h-9 rounded-xl px-3 text-[10px]" />
                                <a href={directHref} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#e4d3c5] bg-white px-3 text-[10px] font-semibold text-[#7e513d] transition hover:bg-[#f7eee7]">
                                  <ArrowUpRight className="size-3.5" /> Open offer
                                </a>
                              </div>
                            </>
                          )}
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            ) : (
              <p className="mt-4 rounded-xl border border-dashed border-[#e8d9cd] bg-[#fcf8f3] p-4 text-xs leading-5 text-[#9a887c]">Your reusable offer links will appear here after you create one.</p>
            )}
          </section>
        </aside>
      </div>
      <GoldenGooseCallbackInspector mode="creator" focusClickId={focusClickId} directLink={directUrl} />
      {revokeTarget ? (
        <div role="alertdialog" aria-modal="true" aria-labelledby="revoke-title" onKeyDown={(event) => { if (event.key === "Tab") { const nodes = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]),textarea,input')); const first = nodes[0]; const last = nodes[nodes.length - 1]; if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } } }} className="fixed inset-0 z-[1000] grid place-items-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-2xl">
            <h3 id="revoke-title" className="text-sm font-semibold">Revoke affiliate link?</h3>
            <p className="mt-2 text-xs leading-5 text-muted-foreground">New visitors will no longer be able to use this link. Existing click and callback history will be preserved.</p>
            <div className="mt-4 flex justify-end gap-2">
              <ActionButton autoFocus onClick={() => setRevokeTarget("")}>Cancel</ActionButton>
              <ActionButton variant="danger" onClick={() => void confirmRevoke()}>Revoke link</ActionButton>
            </div>
          </div>
        </div>
      ) : null}
      <p className="px-1 text-xs leading-5 text-muted-foreground">
        Each visitor receives a unique P1 click ID. Golden Goose profit is recorded in USD and
        matched to the corresponding click before creator commission is calculated.
      </p>
    </section>
  );
}
