import { useState } from "react";
import { toast } from "sonner";
import { CopyButton } from "@/components/xora/ui/CopyButton";
import { ActionButton } from "@/components/xora/ui/ActionButton";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowUpRight,
  RefreshCw,
  Share2,
  ChevronDown,
  Link2,
  Loader2,
  Plus,
  ShieldCheck,
} from "lucide-react";
import { commerceFetch } from "@/lib/commerce";
import { GoldenGooseCallbackInspector } from "@/components/xora/GoldenGooseCallbackInspector";
import { copyText } from "@/components/xora/ui/clipboard";
import { shortDateTime, usd } from "@/components/xora/golden-goose-ui";
import { StatusChip } from "@/components/xora/golden-goose-status-chip";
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
type Dashboard = {
  ok: true;
  stats: {
    clicks: number;
    verifiedConversions: number;
    creatorCommissionPercent?: number;
    daily?: number[];
    payableCommissionMinor: number;
    creatorCommissionMinor?: number;
    pendingCommissionMinor?: number;
    onHoldCommissionMinor?: number;
  };
  recent: Click[];
  links?: Array<{ token: string; offer_key: string; offer_title: string | null; created_at: string; link_revoked_at: string | null; click_count: number; conversion_count: number }>;
};
export function GoldenGoosePanel({ onBack }: { onBack?: () => void }) {
  const [offerKey, setOfferKey] = useState("");
  const [directUrl, setDirectUrl] = useState("");
  const [busy, setBusy] = useState("");
  const [revokeTarget, setRevokeTarget] = useState("");
  const [notice, setNotice] = useState("");
  const [openLinkToken, setOpenLinkToken] = useState("");
  const [showAllOffers, setShowAllOffers] = useState(false);
  const [manualCopyUrl, setManualCopyUrl] = useState("");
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
  const links = [...(data?.links || [])].sort((a, b) => {
    const aTime = Date.parse(a.created_at);
    const bTime = Date.parse(b.created_at);
    return Number.isFinite(bTime) && Number.isFinite(aTime) ? bTime - aTime : 0;
  });
  async function createLink() {
    setBusy("create");
    setNotice("");
    setDirectUrl("");
    try {
      const key = offerKey || activeOffers[0]?.offerKey || "";
      if (!key) throw new Error("No active Golden Goose offers are available.");
      const result = await commerceFetch<{ ok: true; shareId: string; redirectUrl: string; directOfferUrl: string }>(
        "/api/gg/click",
        { method: "POST", body: JSON.stringify({ offerKey: key }) },
      );
      setDirectUrl(result.directOfferUrl);
      setOpenLinkToken(result.shareId);
      setNotice("Your reusable offer link is ready. Open its card below to copy it again.");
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
  async function shareOfferLink(url: string) {
    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        await navigator.share({ url });
        return;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
      }
    }
    if (await copyText(url)) toast.success("Link copied");
    else setManualCopyUrl(url);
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
  return (
    <section className="space-y-5 sm:space-y-6">
      <header className="space-y-3">
        <div className="flex h-14 items-center gap-3">
          {onBack ? <button type="button" onClick={onBack} aria-label="Back to creator studio" className="grid size-11 shrink-0 place-items-center rounded-2xl border border-[#E8D9CD] bg-[#FFFDF9] text-[#5E4D42] focus-visible:ring-2 focus-visible:ring-[#BD8061] focus-visible:ring-offset-2"><ArrowLeft className="size-4" /></button> : null}
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-bold uppercase tracking-[.15em] text-[#A65337]">Creator Studio · Partners</p>
            <h1 className="font-display text-[26px] font-semibold leading-[30px] tracking-[-.02em] text-[#35271F]">Affiliate offers</h1>
          </div>
          <button type="button" onClick={() => { void refetch(); void refetchOffers(); }} aria-label="Refresh live data" className="grid size-11 shrink-0 place-items-center rounded-2xl border border-[#E8D9CD] bg-[#FFFDF9] text-[#7E513D] focus-visible:ring-2 focus-visible:ring-[#BD8061] focus-visible:ring-offset-2">
            <RefreshCw className={"size-4 " + (isFetching ? "animate-spin motion-reduce:animate-none" : "")} />
          </button>
        </div>
        <p className="text-[13px] leading-5 text-[#7A685C]">Partner clicks, verified conversions, USD earnings and callback health in one view.</p>
      </header>
      <section className="relative overflow-hidden rounded-[28px] border border-[#E8D9CD] bg-[#FFFAF4] p-5 shadow-[0_22px_44px_-34px_rgba(55,37,27,.5)] sm:p-7 lg:p-8">
        <div className="pointer-events-none absolute -right-[70px] -top-[80px] size-[220px] rounded-full border border-[rgba(184,117,86,.22)]" /><div className="pointer-events-none absolute -right-[30px] -top-[40px] size-[140px] rounded-full border border-[rgba(184,117,86,.16)]" />
        <div className="relative grid gap-7 lg:grid-cols-[minmax(0,1fr)_minmax(340px,.9fr)] lg:items-center">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[.2em] text-[#a65337]">
              <ShieldCheck className="size-4" />
              PARTNER EARNINGS
            </div>
            <div className="mt-4 flex w-fit items-center gap-2 rounded-full bg-[#E3F0E5] px-2.5 py-1 text-[11px] font-semibold text-[#1F5130]"><span className="relative size-2 rounded-full bg-[#2E8B4A]"><span className="absolute inset-0 animate-ping rounded-full bg-[#2E8B4A] motion-reduce:animate-none" /></span>Live tracking</div>
            <p className="mt-4 text-xs font-medium text-[#7A685C]">Available creator commission</p>
            <p className="mt-1 font-display text-[48px] leading-[52px] font-semibold tracking-[-.045em] text-[#35271F] tabular-nums sm:text-[56px] sm:leading-[60px]">
              {usd(data?.stats.payableCommissionMinor ?? 0)}
            </p>
            <p className="mt-3 max-w-md text-xs leading-6 text-[#7A685C]">
              {data?.stats.creatorCommissionPercent ?? 25}% of verified partner profit, paid in US dollars.
            </p>
            {Array.isArray(data?.stats.daily) && data.stats.daily.length === 7 ? (
              <div className="mt-4">
                <p className="mb-2 text-[10px] font-bold uppercase tracking-[.15em] text-[#7A685C]">Last 7 days</p>
                <svg aria-hidden="true" viewBox="0 0 310 52" preserveAspectRatio="none" className="h-[52px] w-full">
                  {data.stats.daily.map((value, index) => {
                    const maximum = Math.max(1, ...data.stats.daily!);
                    const height = Math.max(6, (Math.max(0, value) / maximum) * 44);
                    return <rect key={index} x={index * 46.6667} y={52 - height} width="30" height={height} rx="7" fill={index === 6 ? "#A65337" : "#EBD9CB"} />;
                  })}
                </svg>
                <span className="sr-only">Seven-day commission activity: {data.stats.daily.map((value) => usd(value)).join(", ")}</span>
              </div>
            ) : null}
          </div>
          <div className="min-w-0 border-t border-[#e9ddd2] pt-5 lg:border-l lg:border-t-0 lg:pl-7 lg:pt-0">
            <div className="grid grid-cols-3 divide-x divide-[#e9ddd2]">
              <div className="min-w-0 px-2 first:pl-0">
                <p className="text-[9px] font-bold uppercase tracking-[.12em] text-[#7A685C]">Clicks</p>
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
        <section className="min-w-0 overflow-hidden rounded-[28px] border border-[#E8D9CD] bg-[#FFFDF9] shadow-[0_22px_44px_-34px_rgba(55,37,27,.5)]">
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
                Every visitor who opens your link gets their own click ID, so each sale traces back to you.
              </p>
            </div>
          </div>
          <div className="space-y-4 p-5 sm:p-6">
            <div className="space-y-2">
              <p className="text-xs font-semibold">Choose a campaign</p>
              <div role="radiogroup" aria-label="Choose a campaign" className="grid gap-2 sm:grid-cols-2">
                {activeOffers.slice(0, showAllOffers ? activeOffers.length : 6).map((offer) => (
                  <ActionButton key={offer.offerKey} type="button" role="radio" aria-checked={(offerKey || activeOffers[0]?.offerKey) === offer.offerKey} onClick={() => setOfferKey(offer.offerKey)} className={"min-h-11 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary " + ((offerKey || activeOffers[0]?.offerKey) === offer.offerKey ? "border-primary bg-primary/10 text-foreground" : "border-border bg-background text-muted-foreground")}>
                    <span className="block truncate">{offer.title}</span>
                    <span className={"mt-1 block text-[10px] font-medium " + ((offerKey || activeOffers[0]?.offerKey) === offer.offerKey ? "text-[#A65337]" : "text-[#9A887C]")}>
                      {(offerKey || activeOffers[0]?.offerKey) === offer.offerKey ? "Selected campaign" : "Active campaign"}
                    </span>
                  </ActionButton>
                ))}
              </div>
              {activeOffers.length > 6 ? (
                <button type="button" onClick={() => setShowAllOffers((value) => !value)} className="min-h-11 rounded-xl px-3 text-xs font-semibold text-[#A65337] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#BD8061]">
                  {showAllOffers ? "Show fewer campaigns" : "Show all campaigns (" + activeOffers.length + ")"}
                </button>
              ) : null}
            </div>
            <ActionButton
              type="button"
              onClick={() => void createLink()}
              disabled={!activeOffers.length || !!busy}
              className="inline-flex min-h-[52px] w-full items-center justify-center gap-2 rounded-[18px] bg-[#A65337] px-4 text-[15px] font-semibold text-[#FFFDF9] shadow-sm transition hover:brightness-95 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[#BD8061] focus-visible:ring-offset-2"
            >
              {busy === "create" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Plus className="size-4" />
              )}
              {busy === "create" ? "Building link…" : "Create link"}
            </ActionButton>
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
          <section className="min-w-0 rounded-[28px] border border-[#E8D9CD] bg-[#FFFDF9] p-5 shadow-[0_16px_42px_-36px_rgba(55,37,27,.35)] sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[.18em] text-[#A65337]">Link ledger</p>
                <h3 className="mt-1 font-display text-xl font-semibold text-[#3d3029]">Your offers</h3>
              </div>
              <span className="rounded-full border border-[#EEE2D8] bg-[#F8F0E9] px-3 py-1.5 text-xs font-semibold text-[#6B4A3A]">{links.length} {links.length === 1 ? "link" : "links"}</span>
            </div>
            {links.length ? (
              <div className="mt-4 space-y-3">
                {links.map((link) => {
                  const expanded = openLinkToken === link.token;
                  const origin = typeof window !== "undefined" ? window.location.origin : "";
                  const shareHref = origin + "/gg/share-page/" + link.token + "?p1={p1}";
                  const directHref = origin + "/gg/direct/" + link.token + "?p1={p1}";
                  return (
                    <article key={link.token} className="overflow-hidden rounded-[20px] border border-[#EEE2D8] bg-white transition-colors hover:border-[#d9b9a8]">
                      <div className="flex items-center gap-3 p-3">
                        <button
                          type="button"
                          aria-expanded={expanded}
                          onClick={() => setOpenLinkToken(expanded ? "" : link.token)}
                          className="min-w-0 flex-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-[#bd8061] focus-visible:ring-offset-2"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-xs font-semibold text-[#49372d]">{link.offer_title || link.offer_key}</span>
                            <StatusChip status={link.link_revoked_at ? "needs_review" : "converted"} label={link.link_revoked_at ? "Revoked" : "Active"} />
                          </div>
                          <p className="mt-1.5 text-[10px] text-[#7A685C]">{shortDateTime(link.created_at)}</p>
                          <p className="mt-1 text-[10px] font-medium text-[#806e62]">{link.click_count} clicks <span className="px-1 text-[#c2afa2]">·</span> {link.conversion_count} conversions</p>
                        </button>
                        <button type="button" onClick={() => setOpenLinkToken(expanded ? "" : link.token)} aria-label={expanded ? "Collapse offer details" : "Open offer details"} className="grid size-11 shrink-0 place-items-center rounded-xl border border-[#eee2d8] bg-[#fcf8f3] text-[#8d5b44] transition hover:bg-[#f6ece4]">
                          <ChevronDown className={"size-4 transition-transform " + (expanded ? "rotate-180" : "")} />
                        </button>
                        <ActionButton type="button" onClick={() => void revoke(link.token)} disabled={!!link.link_revoked_at || !!busy} className="min-h-11 shrink-0 rounded-xl border border-[#ead9ce] px-3 text-[10px] font-semibold text-[#9b5740] disabled:opacity-50">
                          {link.link_revoked_at ? "Revoked" : busy === link.token ? "Revoking…" : "Revoke"}
                        </ActionButton>
                      </div>
                      {expanded ? (
                        <div className="border-t border-[#eee2d8] bg-[#fcf8f3] p-3.5">
                          {link.link_revoked_at ? (
                            <p className="text-xs leading-5 text-[#9a887c]">This link has been revoked and can no longer be opened or shared.</p>
                          ) : (
                            <>
                              <div className="space-y-2">
                                <p className="text-[10px] font-bold uppercase tracking-[.15em] text-[#A65337]">Direct affiliate link</p>
                                <code className="block min-h-[42px] break-all rounded-[14px] border border-[#EEE2D8] bg-white px-3 py-3 font-mono text-[11px] leading-4 text-[#5E4D42]">{directHref}</code>
                                <div className="flex flex-wrap items-center gap-2">
                                  <CopyButton value={directHref} label="Copy direct link" className="min-h-11 flex-1 justify-center rounded-[14px] bg-[#A65337] px-3 text-[13px] text-[#FFFDF9]" />
                                  <a href={directHref} target="_blank" rel="noreferrer" className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-[14px] border border-[#E8D9CD] bg-white px-3 text-[13px] font-semibold text-[#7E513D] transition hover:bg-[#F7EEE7]">
                                    <ArrowUpRight className="size-4" />Open direct link
                                  </a>
                                </div>
                              </div>
                              <div className="mt-4 space-y-2 border-t border-[#EEE2D8] pt-4">
                                <p className="text-[10px] font-bold uppercase tracking-[.15em] text-[#A65337]">Share-page link</p>
                                <code className="block min-h-[42px] break-all rounded-[14px] border border-[#EEE2D8] bg-white px-3 py-3 font-mono text-[11px] leading-4 text-[#5E4D42]">{shareHref}</code>
                                <p className="text-[11px] leading-4 text-[#7A685C]">Share the link exactly as shown, including the ending.</p>
                                <div className="flex items-center gap-2">
                                  <CopyButton value={shareHref} label="Copy share-page link" className="min-h-11 flex-1 justify-center rounded-[14px] bg-[#A65337] px-3 text-[13px] text-[#FFFDF9]" />
                                  <button type="button" onClick={() => void shareOfferLink(shareHref)} className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-[14px] border border-[#E8D9CD] bg-white px-3 text-[13px] font-semibold text-[#7E513D] focus-visible:ring-2 focus-visible:ring-[#BD8061] focus-visible:ring-offset-2"><Share2 className="size-4" />Share</button>
                                </div>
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
      <GoldenGooseCallbackInspector mode="creator" focusClickId={focusClickId} directLink={directUrl} commissionPercent={data?.stats.creatorCommissionPercent ?? 25} />
      {revokeTarget ? (
        <div role="alertdialog" aria-modal="true" aria-labelledby="revoke-title" onKeyDown={(event) => { if (event.key === "Tab") { const nodes = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]),textarea,input')); const first = nodes[0]; const last = nodes[nodes.length - 1]; if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } } }} className="fixed inset-0 z-[1000] grid place-items-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-[24px] border border-[#E8D9CD] bg-[#FFFDF9] p-5 shadow-2xl">
            <h3 id="revoke-title" className="text-base font-semibold">Revoke this link?</h3>
            <p className="mt-2 text-xs leading-5 text-muted-foreground">New visitors will no longer be able to use this link. Existing click and callback history will be preserved.</p>
            <div className="mt-4 flex justify-end gap-2">
              <ActionButton autoFocus onClick={() => setRevokeTarget("")}>Cancel</ActionButton>
              <ActionButton variant="danger" onClick={() => void confirmRevoke()}>Revoke link</ActionButton>
            </div>
          </div>
        </div>
      ) : null}
      {manualCopyUrl ? (
        <div role="dialog" aria-modal="true" aria-labelledby="manual-copy-title" className="fixed inset-0 z-[1000] grid place-items-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-[24px] border border-[#E8D9CD] bg-[#FFFDF9] p-5 shadow-2xl">
            <h3 id="manual-copy-title" className="text-sm font-semibold text-[#35271F]">Copy your offer link</h3>
            <p className="mt-1 text-xs leading-5 text-[#7A685C]">Automatic copying is unavailable on this device. Press and hold the link below, then choose Copy.</p>
            <textarea readOnly autoFocus value={manualCopyUrl} onFocus={(event) => event.currentTarget.select()} className="mt-3 min-h-24 w-full rounded-xl border border-[#E8D9CD] bg-white p-3 font-mono text-xs text-[#5E4D42]" />
            <ActionButton type="button" onClick={() => setManualCopyUrl("")} className="mt-3 min-h-11 w-full justify-center rounded-xl bg-[#A65337] px-4 text-xs font-semibold text-white">Close</ActionButton>
          </div>
        </div>
      ) : null}
      <p className="px-1 text-xs leading-5 text-muted-foreground">
        Every visitor gets a unique click ID. Partner profit is recorded in US dollars and matched to the click before your commission is calculated.
      </p>
    </section>
  );
}
