import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ActionButton } from "@/components/xora/ui/ActionButton";
import { CopyButton } from "@/components/xora/ui/CopyButton";
import { useQuery } from "@tanstack/react-query";
import { Link2, Plus, RefreshCw, RotateCcw, Trash2, Power } from "lucide-react";
import { AdminProtectedLayout } from "@/components/admin/AdminProtectedLayout";
import { commerceFetch } from "@/lib/commerce";
import { GoldenGooseCallbackInspector } from "@/components/xora/GoldenGooseCallbackInspector";

export const Route = createFileRoute("/admin/commerce/golden-goose-offers")({
  component: GoldenGooseOffersAdmin,
});

type Offer = {
  offerKey: string;
  title: string;
  campaignCode: string;
  active: boolean;
  deletedAt: string | null;
  createdAt: string;
};

const POSTBACK_PATH = "/api/webhooks/goldengoose?p1={p1}&profit={profit}&event={event}&event_id={event_id}";

function GoldenGooseOffersAdmin() {
  const [offerKey, setOfferKey] = useState("");
  const [title, setTitle] = useState("");
  const [campaignCode, setCampaignCode] = useState("1f93070699527f40");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [trashTarget, setTrashTarget] = useState<Offer | null>(null);
  const [justUpdated, setJustUpdated] = useState(false);
  const [pageOrigin, setPageOrigin] = useState("");
  const [focusCaseId, setFocusCaseId] = useState("");
  const [activeTab, setActiveTab] = useState<"activity" | "review" | "creators" | "offers" | "setup">(() => {
    if (typeof window === "undefined") return "activity";
    const tab = new URLSearchParams(window.location.search).get("tab");
    return tab === "review" || tab === "creators" || tab === "offers" || tab === "setup" ? tab : "activity";
  });
  useEffect(() => {
    const url = new URL(window.location.href);
    if (activeTab === "activity") url.searchParams.delete("tab");
    else url.searchParams.set("tab", activeTab);
    window.history.replaceState({}, "", url.toString());
  }, [activeTab]);
  useEffect(() => setPageOrigin(window.location.origin), []);
  const postbackUrl = pageOrigin + POSTBACK_PATH;
  const query = useQuery({
    queryKey: ["golden-goose", "admin-offers"],
    queryFn: () => commerceFetch<{ ok: true; offers: Offer[] }>("/api/gg/admin/offers"),
  });
  const reviewQuery = useQuery<{ ok: true; rows: Array<Record<string, unknown>> }>({
    queryKey: ["golden-goose", "admin-review"],
    queryFn: () => commerceFetch<{ ok: true; rows: Array<Record<string, unknown>> }>("/api/gg/admin/review"),
    enabled: activeTab === "review",
    refetchInterval: activeTab === "review" ? 15000 : false,
  });
  const offers = query.data?.offers || [];
  async function createOffer() {
    setBusy("create");
    setMessage("");
    try {
      await commerceFetch("/api/gg/admin/offers", {
        method: "POST",
        body: JSON.stringify({ offerKey, title, campaignCode, active: true }),
      });
      setOfferKey("");
      setTitle("");
      setMessage("Golden Goose offer saved and made available to creators.");
      await query.refetch();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save this offer.");
    } finally {
      setBusy("");
    }
  }

  async function setOfferActive(offer: Offer, active: boolean) {
    setBusy(offer.offerKey);
    setMessage("");
    try {
      await commerceFetch("/api/gg/admin/offers/" + encodeURIComponent(offer.offerKey), {
        method: "PATCH",
        body: JSON.stringify({ active }),
      });
      setMessage(
        active
          ? "Offer activated for new creator links."
          : "Offer paused. Existing creator links remain valid.",
      );
      await query.refetch();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update this offer.");
    } finally {
      setBusy("");
    }
  }

  async function trashOffer(offer: Offer) {
    setTrashTarget(offer);
  }
  async function confirmTrashOffer() {
    const offer = trashTarget;
    if (!offer) return;
    setTrashTarget(null);
    setBusy(offer.offerKey);
    setMessage("");
    try {
      await commerceFetch("/api/gg/admin/offers/" + encodeURIComponent(offer.offerKey), { method: "DELETE" });
      toast.success("Offer moved to trash. Existing links and history are preserved.");
      await query.refetch();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not trash this offer.");
    } finally {
      setBusy("");
    }
  }

  async function restoreOffer(offer: Offer) {
    setBusy(offer.offerKey);
    setMessage("");
    try {
      await commerceFetch("/api/gg/admin/offers/" + encodeURIComponent(offer.offerKey), {
        method: "PATCH",
        body: JSON.stringify({ restore: true, active: true }),
      });
      setMessage("Offer restored and available for new creator links.");
      await query.refetch();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not restore this offer.");
    } finally {
      setBusy("");
    }
  }

  return (
    <AdminProtectedLayout
      title="Golden Goose Offers"
      subtitle="Manage campaigns available to XoraTV creators and configure the partner callback."
      currentSectionId="golden-goose-offers"
    >
      <div className="space-y-5">
        <header className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">
              Creator monetization
            </p>
            <h1 className="mt-1 font-display text-2xl font-semibold">Golden Goose Offers</h1>
            <p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">
              Only active offers appear in Creator Studio. Trashing an offer blocks new links
              without invalidating links creators already shared.
            </p>
          </div>
          <ActionButton loading={query.isFetching} onClick={async () => {
            const retry = async () => {
              const result = await query.refetch();
              if (result.isError) throw new Error("Refresh failed");
              setJustUpdated(true);
              window.setTimeout(() => setJustUpdated(false), 1500);
              toast.success("Updated just now");
            };
            try { await retry(); }
            catch { toast.error("Refresh failed.", { action: { label: "Retry", onClick: () => void retry() } }); }
          }}>
            <RefreshCw className="size-3.5" />
            {query.isFetching ? "Refreshing…" : justUpdated ? "Updated just now" : "Refresh"}
          </ActionButton>
        </header>
        <nav aria-label="Golden Goose administration" className="sticky top-0 z-20 -mx-1 flex gap-2 overflow-x-auto border-b border-border bg-background/95 px-1 py-2 backdrop-blur">
          {([
            ["activity", "Activity"],
            ["review", "Review"],
            ["creators", "Creators"],
            ["offers", "Offers"],
            ["setup", "Setup"],
          ] as const).map(([tab, label]) => (
            <button key={tab} type="button" onClick={() => setActiveTab(tab)} aria-current={activeTab === tab ? "page" : undefined}
              className={"min-h-11 shrink-0 rounded-full px-4 text-xs font-semibold " + (activeTab === tab ? "bg-primary text-primary-foreground" : "border border-border bg-surface text-muted-foreground")}>
              {label}
            </button>
          ))}
        </nav>


        <section className={"rounded-2xl border border-border bg-surface p-4 shadow-card" + (activeTab === "offers" ? "" : " hidden")}>
          <div className="flex items-center gap-2">
            <Plus className="size-4 text-primary" />
            <h2 className="text-sm font-semibold">Add an offer</h2>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs font-semibold">
              Offer key
              <input
                value={offerKey}
                onChange={(e) =>
                  setOfferKey(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))
                }
                placeholder="e.g. golden-goose-main"
                className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-3 font-normal"
              />
            </label>
            <label className="space-y-1 text-xs font-semibold">
              Display title
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Offer title shown to creators"
                className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-3 font-normal"
              />
            </label>
            <label className="space-y-1 text-xs font-semibold sm:col-span-2">
              Golden Goose campaign code
              <input
                value={campaignCode}
                onChange={(e) => setCampaignCode(e.target.value.trim())}
                placeholder="Campaign ID from Golden Goose"
                className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-3 font-mono font-normal"
              />
            </label>
          </div>
          <ActionButton
            type="button"
            onClick={() => void createOffer()}
            disabled={busy !== "" || !offerKey.trim() || !title.trim() || !campaignCode.trim()}
            className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-lg bg-primary px-4 text-xs font-semibold text-primary-foreground disabled:opacity-50"
          >
            {busy === "create" ? "Saving…" : "Add offer"}
          </ActionButton>
        </section>

        <section className={"overflow-hidden rounded-2xl border border-border bg-surface" + (activeTab === "offers" ? "" : " hidden")}>
          <div className="flex items-center justify-between border-b border-border p-4">
            <div>
              <h2 className="text-sm font-semibold">Offer inventory</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                {offers.filter((o) => !o.deletedAt).length} active or paused ·{" "}
                {offers.filter((o) => o.deletedAt).length} in trash
              </p>
            </div>
          </div>
          {query.isPending ? (
            <p className="p-5 text-xs text-muted-foreground">Loading offers…</p>
          ) : query.error ? (
            <p className="p-5 text-xs text-destructive">
              Could not load offers. Check your administrator session and refresh.
            </p>
          ) : offers.length ? (
            <div className="divide-y divide-border">
              {offers.map((offer) => (
                <article
                  key={offer.offerKey}
                  className="flex flex-wrap items-center justify-between gap-3 p-4"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold">{offer.title}</p>
                      <span
                        className={
                          "rounded-full border px-2 py-0.5 text-xs font-semibold " +
                          (offer.deletedAt
                            ? "border-destructive/30 text-destructive"
                            : offer.active
                              ? "border-emerald-500/30 text-emerald-700"
                              : "border-amber-500/30 text-amber-700")
                        }
                      >
                        {offer.deletedAt ? "In trash" : offer.active ? "Active" : "Paused"}
                      </span>
                    </div>
                    <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
                      {offer.offerKey} · {offer.campaignCode}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {offer.deletedAt ? (
                      <ActionButton
                        type="button"
                        onClick={() => void restoreOffer(offer)}
                        disabled={!!busy}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-semibold disabled:opacity-50"
                      >
                        <RotateCcw className="size-3.5" />
                        Restore
                      </ActionButton>
                    ) : (
                      <>
                        <ActionButton
                          type="button"
                          onClick={() => void setOfferActive(offer, !offer.active)}
                          disabled={!!busy}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-semibold disabled:opacity-50"
                        >
                          <Power className="size-3.5" />
                          {offer.active ? "Pause" : "Activate"}
                        </ActionButton>
                        <ActionButton
                          type="button"
                          onClick={() => void trashOffer(offer)}
                          disabled={!!busy}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-destructive/30 px-3 text-xs font-semibold text-destructive disabled:opacity-50"
                        >
                          <Trash2 className="size-3.5" />
                          Trash
                        </ActionButton>
                      </>
                    )}
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <p className="p-6 text-center text-xs text-muted-foreground">
              No Golden Goose offers have been added yet.
            </p>
          )}
        </section>

        <section className={"rounded-2xl border border-border bg-surface p-4 shadow-card" + (activeTab === "setup" ? "" : " hidden")}>
          <div className="flex items-center gap-2">
            <Link2 className="size-4 text-primary" />
            <h2 className="text-sm font-semibold">XoraTV server postback endpoint</h2>
          </div>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            Paste this URL into the Golden Goose campaign’s postback / callback setting. It accepts
            GET or POST callbacks and records the documented p1 and profit macros, plus optional
            event, event_id and profit_currency_alfa values. Profit is stored in USD without NGN
            conversion.
          </p>
          <code className="mt-3 block break-all rounded-xl border border-border bg-background p-3 text-xs leading-5">
            {postbackUrl}
          </code>
          <CopyButton value={postbackUrl} label="Copy postback URL" className="mt-3" />
          <p className="mt-3 text-xs leading-5 text-muted-foreground">
            XoraTV saves the raw request before processing, matches p1 to the creator click, and
            uses the offer already stored on that click. Missing event defaults to a confirmed sale;
            subs is pending, redeem and rebill are sales, and unsubs is cancellation.
          </p>
        </section>

        {trashTarget ? (
          <div role="alertdialog" aria-modal="true" aria-labelledby="trash-title" onKeyDown={(event) => { if (event.key === "Tab") { const nodes = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]),textarea,input')); const first = nodes[0]; const last = nodes[nodes.length - 1]; if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } } }} className="fixed inset-0 z-[1000] grid place-items-center bg-black/50 p-4">
            <div className="w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-2xl">
              <h3 id="trash-title" className="text-sm font-semibold">Move offer to trash?</h3>
              <p className="mt-2 text-xs leading-5 text-muted-foreground">New creator links will be blocked. Existing shared links and click/postback history will be preserved.</p>
              <div className="mt-4 flex justify-end gap-2">
                <ActionButton autoFocus onClick={() => setTrashTarget(null)}>Cancel</ActionButton>
                <ActionButton variant="danger" onClick={() => void confirmTrashOffer()}>Move to trash</ActionButton>
              </div>
            </div>
          </div>
        ) : null}
        {activeTab === "activity" ? <GoldenGooseCallbackInspector mode="admin" focusClickId={focusCaseId} /> : null}
        {activeTab === "review" ? (
          <section className="overflow-hidden rounded-2xl border border-border bg-surface">
            <header className="flex items-center justify-between gap-3 border-b border-border p-4">
              <div><h2 className="text-sm font-semibold">Review queue</h2><p className="mt-1 text-xs text-muted-foreground">Oldest items first · review, holds, open reports and unreleased sales.</p></div>
              <ActionButton onClick={() => void reviewQuery.refetch()} disabled={reviewQuery.isFetching} className="min-h-11 rounded-xl border border-border px-3 text-xs">Refresh</ActionButton>
            </header>
            {reviewQuery.isLoading ? <p className="p-5 text-xs text-muted-foreground">Loading review items…</p> : reviewQuery.isError ? <p className="p-5 text-xs text-destructive">Review queue could not be loaded.</p> : reviewQuery.data?.rows.length ? (
              <div className="divide-y divide-border">
                {reviewQuery.data.rows.map((item) => (
                  <button key={String(item.click_id)} type="button" onClick={() => { setFocusCaseId(String(item.click_id)); setActiveTab("activity"); }}
                    className="flex min-h-[72px] w-full flex-col items-start gap-1 p-3 text-left transition hover:bg-muted/30 sm:flex-row sm:items-center sm:justify-between">
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-semibold">{String(item.offer_title || item.offer_key || "Golden Goose offer")} · {String(item.creator_name || item.creator_id || "Creator")}</span>
                      <span className="mt-1 block font-mono text-xs text-muted-foreground">{String(item.click_id)}</span>
                      <span className="mt-1 block text-xs text-muted-foreground">{String(item.created_at || "")}</span>
                    </span>
                    <span className="shrink-0 text-xs font-semibold text-primary">{String(item.queue_reason || "Review")} · Open case</span>
                  </button>
                ))}
              </div>
            ) : <p className="p-6 text-center text-xs text-muted-foreground">No items currently require review.</p>}
          </section>
        ) : null}
        {activeTab === "creators" ? <GoldenGooseCallbackInspector mode="admin" /> : null}

        {message ? (
          <p
            role="status"
            className="rounded-xl border border-border bg-muted/30 p-3 text-xs leading-5"
          >
            {message}
          </p>
        ) : null}
      </div>
    </AdminProtectedLayout>
  );
}
