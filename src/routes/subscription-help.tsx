import { FormEvent, useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { AppShell } from "@/components/xora/AppShell";
import { commerceFetch } from "@/lib/commerce";
import { ActionButton } from "@/components/xora/ui/ActionButton";
import { CopyButton } from "@/components/xora/ui/CopyButton";
import { toast } from "sonner";

export const Route = createFileRoute("/subscription-help")({
  component: SubscriptionHelpPage,
});

type Visit = {
  ref: string;
  offer: string;
  openedAt: string;
  state: "waiting" | "lead" | "confirmed" | "cancelled";
  reportable: boolean;
  existingTicketId: string | null;
  token: string;
};
type Ticket = { id: string; status: string; subject: string; message: string; replies: unknown[] };

function SubscriptionHelpPage() {
  const [visits, setVisits] = useState<Visit[]>([]);
  const [selected, setSelected] = useState("");
  const [message, setMessage] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [ticketId, setTicketId] = useState("");
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let active = true;
    commerceFetch<{ ok: boolean; entries: Visit[] }>("/api/gg/visitor-context")
      .then((data) => {
        if (!active) return;
        setVisits(data.entries || []);
        setSelected(data.entries?.[0]?.ref || "");
      })
      .catch(() => { if (active) toast.error("Could not load recent promotion visits."); })
      .finally(() => { if (active) setLoading(false); });
    const queryTicket = new URLSearchParams(window.location.search).get("ticket") || "";
    if (queryTicket) setTicketId(queryTicket);
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!ticketId) { setTicket(null); return; }
    let active = true;
    commerceFetch<{ ok: boolean; ticket: Ticket }>("/api/gg/reports/" + encodeURIComponent(ticketId))
      .then((data) => { if (active) setTicket(data.ticket); })
      .catch(() => { if (active) setTicket(null); });
    return () => { active = false; };
  }, [ticketId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const visit = visits.find((item) => item.ref === selected);
    if (!visit?.token && recoveryCode.trim().length !== 9 && recoveryCode.trim().length !== 8) {
      toast.error("No matching recent visit. Sign in or use the recovery reference.");
      return;
    }
    if (message.trim().length < 10) {
      toast.error("Please describe the issue in at least 10 characters.");
      return;
    }
    setSending(true);
    try {
      const result = await commerceFetch<{ ok: boolean; ticketId: string }>("/api/gg/reports", {
        method: "POST",
        body: JSON.stringify({ token: visit?.token, recoveryCode: recoveryCode.trim(), message: message.trim(), phone: phone.trim(), email: email.trim(), website: "" }),
      });
      setTicketId(result.ticketId);
      setMessage("");
      toast.success("Your report has been received.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not submit your report.");
    } finally {
      setSending(false);
    }
  }

  return (
    <AppShell>
      <main className="mx-auto w-full max-w-2xl space-y-5 px-4 pb-[calc(env(safe-area-inset-bottom)+120px)] pt-6">
        <header>
          <p className="text-xs font-semibold uppercase tracking-[.16em] text-primary">Xora Care</p>
          <h1 className="mt-2 text-2xl font-semibold text-foreground">Subscription & earnings help</h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            If a Golden Goose subscription or promotion visit did not register correctly, share the details here. Never send passwords, PINs or one-time codes.
          </p>
        </header>

        {ticketId ? (
          <section className="rounded-2xl border border-border bg-surface p-4">
            <h2 className="text-sm font-semibold">Support request</h2>
            <p className="mt-2 font-mono text-sm">{ticketId}</p>
            <CopyButton value={ticketId} label="Copy ticket ID" className="mt-2" />
            <p className="mt-3 text-xs text-muted-foreground">
              {ticket ? "Status: " + ticket.status : "Ticket status is unavailable or this ticket is not linked to this browser session."}
            </p>
            {ticket?.replies?.length ? <p className="mt-2 text-xs text-muted-foreground">{ticket.replies.length} support replies</p> : null}
            <button type="button" onClick={() => { setTicketId(""); window.history.replaceState({}, "", "/subscription-help"); }} className="mt-3 text-xs font-semibold text-primary underline">Submit another report</button>
          </section>
        ) : (
          <form onSubmit={submit} className="space-y-4 rounded-2xl border border-border bg-surface p-4">
            {loading ? <p className="text-xs text-muted-foreground">Checking recent visits…</p> : visits.length ? (
              <div>
                <label htmlFor="gg-visit" className="text-xs font-semibold">Recent promotion visit</label>
                <select id="gg-visit" value={selected} onChange={(event) => setSelected(event.target.value)} className="mt-2 min-h-11 w-full rounded-xl border border-border bg-background px-3 text-sm">
                  {visits.map((visit) => <option key={visit.ref} value={visit.ref}>{visit.offer} · {new Date(visit.openedAt).toLocaleString()} · Ref …{visit.ref}</option>)}
                </select>
                {visits.find((visit) => visit.ref === selected)?.existingTicketId ? (
                  <p className="mt-2 text-xs text-muted-foreground">A report already exists for this visit: {visits.find((visit) => visit.ref === selected)?.existingTicketId}</p>
                ) : null}
              </div>
            ) : (
              <p className="text-xs leading-5 text-muted-foreground">
                No recent visit is linked to this browser. <a href="/login" className="font-semibold text-primary underline">Sign in</a> and open Subscription / earnings support, or provide your recovery reference to the support team.
              </p>
            )}
            {!visits.length ? (
              <div>
                <label htmlFor="gg-recovery-code" className="text-xs font-semibold">8-character recovery reference</label>
                <input id="gg-recovery-code" value={recoveryCode} onChange={(event) => setRecoveryCode(event.target.value.toUpperCase().replace(/[^0-9A-HJKMNP-TV-Z-]/g, "").slice(0,9))} maxLength={9} className="mt-2 min-h-11 w-full rounded-xl border border-border bg-background px-3 font-mono text-sm tracking-widest" placeholder="K7M2-9QXA" />
              </div>
            ) : null}
            <div>
              <label htmlFor="gg-report-message" className="text-xs font-semibold">What happened?</label>
              <textarea id="gg-report-message" value={message} onChange={(event) => setMessage(event.target.value)} rows={4} maxLength={2000} className="mt-2 min-h-28 w-full rounded-xl border border-border bg-background p-3 text-sm" placeholder="Describe what you expected and what happened…" />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><label htmlFor="gg-report-phone" className="text-xs font-semibold">Phone (optional)</label><input id="gg-report-phone" value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={30} className="mt-2 min-h-11 w-full rounded-xl border border-border bg-background px-3 text-sm" /></div>
              <div><label htmlFor="gg-report-email" className="text-xs font-semibold">Email (optional)</label><input id="gg-report-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={160} className="mt-2 min-h-11 w-full rounded-xl border border-border bg-background px-3 text-sm" /></div>
            </div>
            <ActionButton type="submit" loading={sending} disabled={sending || (!visits.length && recoveryCode.replace(/-/g, "").length !== 8) || (Boolean(visits.length) && !visits.find((visit) => visit.ref === selected)?.reportable)} className="min-h-11 w-full rounded-xl px-4 text-sm">Send report</ActionButton>
            <p className="text-[12px] leading-5 text-muted-foreground">Quick reports are available for 15 minutes after a visit; an exact recovery reference can be used later. Your report is linked using a signed browser reference; a support agent may need additional details to verify a payment.</p>
          </form>
        )}
        <Link to="/support" className="text-xs font-semibold text-primary underline">Back to Xora Care</Link>
      </main>
    </AppShell>
  );
}
