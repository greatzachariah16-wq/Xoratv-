import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Copy, Link2, Plus, RefreshCw, RotateCcw, Trash2, Power } from "lucide-react";
import { AdminProtectedLayout } from "@/components/admin/AdminProtectedLayout";
import { commerceFetch } from "@/lib/commerce";

export const Route = createFileRoute("/admin/commerce/special-prizes")({ component: GoldenGooseOffersAdmin });

type Offer = {
  offerKey: string;
  title: string;
  campaignCode: string;
  active: boolean;
  deletedAt: string | null;
  createdAt: string;
};

const POSTBACK_URL = "https://app.xoratv.workers.dev/api/webhooks/goldengoose?event_id={event_id}&event={event}&p1={p1}&p2={p2}&profit={profit}";

function GoldenGooseOffersAdmin() {
  const [offerKey, setOfferKey] = useState("");
  const [title, setTitle] = useState("");
  const [campaignCode, setCampaignCode] = useState("1f93070699527f40");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const query = useQuery({
    queryKey: ["golden-goose", "admin-offers"],
    queryFn: () => commerceFetch<{ ok: true; offers: Offer[] }>("/api/gg/admin/offers"),
  });
  const offers = query.data?.offers || [];
  const diagnosticsQuery = useQuery({
    queryKey: ["golden-goose", "postback-diagnostics"],
    queryFn: () => commerceFetch<{ok:true;summary:{total:number;byDiagnostic:Record<string,number>};recent:Array<{requestId:string;method:string;contentType:string|null;receivedAt:string;rawFields:Record<string,string>;normalizedFields:Record<string,unknown>;unknownParameters:string[];diagnosticCode:string;diagnosticMessage:string;processingStatus:string;clickId:string|null;creatorId:string|null;prizeId:string|null;partnerEventId:string|null;eventType:string|null}>}>("/api/gg/admin/postbacks?limit=50"),
    refetchInterval: 15000,
  });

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
      setMessage(active ? "Offer activated for new creator links." : "Offer paused. Existing creator links remain valid.");
      await query.refetch();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update this offer.");
    } finally {
      setBusy("");
    }
  }

  async function trashOffer(offer: Offer) {
    if (!window.confirm("Move “" + offer.title + "” to trash? This prevents new creator links but deliberately preserves links already issued and all click/postback history.")) return;
    setBusy(offer.offerKey);
    setMessage("");
    try {
      await commerceFetch("/api/gg/admin/offers/" + encodeURIComponent(offer.offerKey), { method: "DELETE" });
      setMessage("Offer moved to trash. Existing creator links and attribution records were preserved.");
      await query.refetch();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not trash this offer.");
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
    <AdminProtectedLayout title="Golden Goose Offers" subtitle="Manage campaigns available to XoraTV creators and configure the partner callback." currentSectionId="golden-goose-offers">
      <div className="space-y-5">
        <header className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-primary">Creator monetization</p>
            <h1 className="mt-1 font-display text-2xl font-semibold">Golden Goose Offers</h1>
            <p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">Only active offers appear in Creator Studio. Trashing an offer blocks new links without invalidating links creators already shared.</p>
          </div>
          <button type="button" onClick={() => void query.refetch()} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-background px-3 text-xs font-semibold"><RefreshCw className={query.isFetching ? "size-3.5 animate-spin" : "size-3.5"} />Refresh</button>
        </header>

        <section className="rounded-2xl border border-border bg-surface p-4 shadow-card">
          <div className="flex items-center gap-2"><Plus className="size-4 text-primary" /><h2 className="text-sm font-semibold">Add an offer</h2></div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs font-semibold">Offer key<input value={offerKey} onChange={e => setOfferKey(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))} placeholder="e.g. golden-goose-main" className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-3 font-normal" /></label>
            <label className="space-y-1 text-xs font-semibold">Display title<input value={title} onChange={e => setTitle(e.target.value)} placeholder="Offer title shown to creators" className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-3 font-normal" /></label>
            <label className="space-y-1 text-xs font-semibold sm:col-span-2">Golden Goose campaign code<input value={campaignCode} onChange={e => setCampaignCode(e.target.value.trim())} placeholder="Campaign ID from Golden Goose" className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-3 font-mono font-normal" /></label>
          </div>
          <button type="button" onClick={() => void createOffer()} disabled={busy !== "" || !offerKey.trim() || !title.trim() || !campaignCode.trim()} className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-lg bg-primary px-4 text-xs font-semibold text-primary-foreground disabled:opacity-50">{busy === "create" ? "Saving…" : "Add offer"}</button>
        </section>

        <section className="overflow-hidden rounded-2xl border border-border bg-surface">
          <div className="flex items-center justify-between border-b border-border p-4"><div><h2 className="text-sm font-semibold">Offer inventory</h2><p className="mt-1 text-[11px] text-muted-foreground">{offers.filter(o => !o.deletedAt).length} active or paused · {offers.filter(o => o.deletedAt).length} in trash</p></div></div>
          {query.isPending ? <p className="p-5 text-xs text-muted-foreground">Loading offers…</p> : query.error ? <p className="p-5 text-xs text-destructive">Could not load offers. Check your administrator session and refresh.</p> : offers.length ? <div className="divide-y divide-border">{offers.map(offer => <article key={offer.offerKey} className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><p className="text-sm font-semibold">{offer.title}</p><span className={"rounded-full border px-2 py-0.5 text-[10px] font-semibold " + (offer.deletedAt ? "border-destructive/30 text-destructive" : offer.active ? "border-emerald-500/30 text-emerald-700" : "border-amber-500/30 text-amber-700")}>{offer.deletedAt ? "In trash" : offer.active ? "Active" : "Paused"}</span></div><p className="mt-1 break-all font-mono text-[10px] text-muted-foreground">{offer.offerKey} · {offer.campaignCode}</p></div>
            <div className="flex flex-wrap items-center gap-2">{offer.deletedAt ? <button type="button" onClick={() => void restoreOffer(offer)} disabled={!!busy} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-[11px] font-semibold disabled:opacity-50"><RotateCcw className="size-3.5" />Restore</button> : <><button type="button" onClick={() => void setOfferActive(offer, !offer.active)} disabled={!!busy} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-[11px] font-semibold disabled:opacity-50"><Power className="size-3.5" />{offer.active ? "Pause" : "Activate"}</button><button type="button" onClick={() => void trashOffer(offer)} disabled={!!busy} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-destructive/30 px-3 text-[11px] font-semibold text-destructive disabled:opacity-50"><Trash2 className="size-3.5" />Trash</button></>}</div>
          </article>)}</div> : <p className="p-6 text-center text-xs text-muted-foreground">No Golden Goose offers have been added yet.</p>}
        </section>

        <section className="rounded-2xl border border-border bg-surface p-4 shadow-card">
          <div className="flex items-center gap-2"><Link2 className="size-4 text-primary" /><h2 className="text-sm font-semibold">XoraTV server postback endpoint</h2></div>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">Paste this URL into the Golden Goose campaign’s postback / callback setting. It accepts GET or POST callbacks and records p1, p2, event_id, event, eup and profit.</p>
          <code className="mt-3 block break-all rounded-xl border border-border bg-background p-3 text-[11px] leading-5">{POSTBACK_URL}</code>
          <button type="button" onClick={() => { void navigator.clipboard?.writeText(POSTBACK_URL); setMessage("Postback endpoint copied."); }} className="mt-3 inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold"><Copy className="size-3.5" />Copy postback URL</button>
          <p className="mt-3 text-[10px] leading-5 text-muted-foreground">The endpoint currently stores callbacks as unverified. It does not credit creator earnings because the campaign’s callback authentication and exact event mapping have not yet been confirmed with Golden Goose.</p>
        </section>


        <section className="rounded-2xl border border-border bg-surface p-4 shadow-card">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><div className="flex items-center gap-2"><RefreshCw className="size-4 text-primary"/><h2 className="text-sm font-semibold">Intelligent postback monitor</h2></div><p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">Every callback is retained for diagnosis, including requests with missing fields or unfamiliar parameters. Recognition never triggers creator payment by itself.</p></div>
            <button type="button" onClick={()=>void diagnosticsQuery.refetch()} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold"><RefreshCw className={diagnosticsQuery.isFetching?"size-3.5 animate-spin":"size-3.5"}/>Refresh</button>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-xl border border-border bg-background p-3"><p className="text-[10px] text-muted-foreground">Callbacks received</p><p className="mt-1 text-xl font-semibold tabular-nums">{diagnosticsQuery.data?.summary.total??0}</p></div>
            <div className="rounded-xl border border-border bg-background p-3"><p className="text-[10px] text-muted-foreground">Needs review</p><p className="mt-1 text-xl font-semibold tabular-nums">{Object.entries(diagnosticsQuery.data?.summary.byDiagnostic||{}).filter(([key])=>!["recognized_unverified","recognized_with_unknown_parameters","duplicate_partner_event"].includes(key)).reduce((sum,[,value])=>sum+Number(value||0),0)}</p></div>
            <div className="rounded-xl border border-border bg-background p-3"><p className="text-[10px] text-muted-foreground">Unmatched clicks</p><p className="mt-1 text-xl font-semibold tabular-nums">{diagnosticsQuery.data?.summary.byDiagnostic.unmatched_click_id??0}</p></div>
            <div className="rounded-xl border border-border bg-background p-3"><p className="text-[10px] text-muted-foreground">Unknown event types</p><p className="mt-1 text-xl font-semibold tabular-nums">{diagnosticsQuery.data?.summary.byDiagnostic.unknown_event_type??0}</p></div>
          </div>
          {diagnosticsQuery.isPending?<p className="mt-4 text-xs text-muted-foreground">Loading callback history…</p>:diagnosticsQuery.error?<p className="mt-4 rounded-xl border border-destructive/30 bg-background p-3 text-xs text-destructive">Could not load callback diagnostics. Check the administrator session and refresh.</p>:diagnosticsQuery.data?.recent.length?<div className="mt-4 space-y-2">{diagnosticsQuery.data.recent.map(item=><article key={item.requestId} className="rounded-xl border border-border bg-background p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><div className="flex flex-wrap items-center gap-2"><span className="text-xs font-semibold">{item.diagnosticCode.replaceAll("_"," ")}</span><span className="rounded-full border border-border px-2 py-0.5 text-[10px]">{item.processingStatus}</span></div><span className="text-[10px] text-muted-foreground">{new Date(item.receivedAt).toLocaleString()}</span></div>
            <p className="mt-2 text-xs leading-5 text-muted-foreground">{item.diagnosticMessage}</p>
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-muted-foreground"><span>Method: {item.method}</span><span>Click: {item.clickId||"not identified"}</span><span>Creator: {item.creatorId||"unmatched"}</span>{item.eventType?<span>Event: {item.eventType}</span>:null}{item.partnerEventId?<span>Partner event: {item.partnerEventId}</span>:null}</div>
            {item.unknownParameters.length?<p className="mt-2 break-words text-[10px] text-amber-700 dark:text-amber-300">Unfamiliar parameters: {item.unknownParameters.join(", ")}</p>:null}
            <details className="mt-2"><summary className="cursor-pointer text-[10px] font-semibold text-primary">Inspect received fields</summary><pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border bg-muted/30 p-2 text-[10px]">{JSON.stringify({received:item.rawFields,normalized:item.normalizedFields},null,2)}</pre></details>
          </article>)}</div>:<p className="mt-4 rounded-xl border border-dashed border-border p-5 text-center text-xs text-muted-foreground">No Golden Goose callbacks have reached this receiver yet.</p>}
        </section>
        {message ? <p role="status" className="rounded-xl border border-border bg-muted/30 p-3 text-xs leading-5">{message}</p> : null}
      </div>
    </AdminProtectedLayout>
  );
}
