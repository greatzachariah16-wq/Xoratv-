import { useState, type FormEvent } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, CheckCircle2, Clock3, ImagePlus, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";
import { commerceFetch } from "@/lib/commerce";
import { CopyButton } from "@/components/xora/ui/CopyButton";

export const Route = createFileRoute("/subscription-help")({
  component: SubscriptionHelpPage,
});

function SubscriptionHelpPage() {
  const [clickId, setClickId] = useState("");
  const [message, setMessage] = useState("");
  const [screenshotDataUrl, setScreenshotDataUrl] = useState("");
  const [screenshotName, setScreenshotName] = useState("");
  const [ticketId, setTicketId] = useState("");
  const [sending, setSending] = useState(false);

  async function chooseScreenshot(file?: File) {
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      toast.error("Choose a PNG, JPG or WebP screenshot.");
      return;
    }
    if (file.size > 900 * 1024) {
      toast.error("Please keep the screenshot under 900 KB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        toast.error("We could not read that screenshot.");
        return;
      }
      setScreenshotDataUrl(reader.result);
      setScreenshotName(file.name.slice(0, 160));
    };
    reader.onerror = () => toast.error("We could not read that screenshot.");
    reader.readAsDataURL(file);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedClickId = clickId.trim().toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(normalizedClickId)) {
      toast.error("Paste the 32-character click ID from your Xora notification.");
      return;
    }
    if (message.trim().length < 10) {
      toast.error("Please give us a brief description of at least 10 characters.");
      return;
    }
    setSending(true);
    try {
      const result = await commerceFetch<{ ok: boolean; ticketId: string; existing?: boolean }>(
        "/api/gg/reports",
        {
          method: "POST",
          body: JSON.stringify({
            clickId: normalizedClickId,
            message: message.trim(),
            screenshotDataUrl: screenshotDataUrl || undefined,
            screenshotName: screenshotName || undefined,
            website: "",
          }),
        },
      );
      setTicketId(result.ticketId);
      setClickId("");
      setMessage("");
      setScreenshotDataUrl("");
      setScreenshotName("");
      toast.success(result.existing ? "A report already exists for this click ID." : "Your report has been received.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not submit your report.");
    } finally {
      setSending(false);
    }
  }

  return (
    <main className="min-h-dvh bg-[#fbf5ef] text-[#3d3029]">
      <div className="mx-auto flex min-h-dvh w-full max-w-[1440px] flex-col px-4 py-4 sm:px-7 sm:py-6 lg:px-10">
        <header className="flex items-center justify-between border-b border-[#e7d9ce] pb-4">
          <Link to="/" className="inline-flex items-center gap-2.5 text-sm font-semibold tracking-tight text-[#3d2e26]">
            <span className="grid size-9 place-items-center rounded-xl bg-[#a65337] font-display text-lg text-white">X</span>
            Xora Care
          </Link>
          <Link to="/" className="inline-flex items-center gap-2 rounded-full px-3 py-2 text-xs font-semibold text-[#806e62] transition hover:bg-white/60 hover:text-[#49372d]">
            <ArrowLeft className="size-3.5" /> Back to Xora
          </Link>
        </header>

        <div className="grid flex-1 items-center gap-7 py-7 lg:grid-cols-[.82fr_1.18fr] lg:gap-12 lg:py-10">
          <section className="max-w-xl px-1 lg:py-8">
            <span className="inline-flex items-center gap-2 rounded-full border border-[#d9b9a8] bg-[#fffaf5]/70 px-3 py-1.5 text-[9px] font-bold uppercase tracking-[.2em] text-[#98543b]">
              <ShieldCheck className="size-3.5" /> Subscription support
            </span>
            <h1 className="mt-5 font-editorial text-[2.8rem] leading-[.98] tracking-[-.045em] text-[#3d2d25] sm:text-6xl">
              Let’s get this <em className="font-normal text-[#a65337]">resolved.</em>
            </h1>
            <p className="mt-5 max-w-md text-sm leading-7 text-[#78665a]">
              Tell us which promotion visit needs attention and what happened. A screenshot can help us investigate faster, but it is completely optional.
            </p>
            <div className="mt-8 space-y-4 border-t border-[#e5d7cb] pt-6">
              <div className="flex items-start gap-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-[#ead8cb] text-xs font-semibold text-[#94553d]">01</span>
                <div><p className="text-xs font-semibold text-[#4b392f]">Paste your click ID</p><p className="mt-1 text-xs leading-5 text-[#8a786c]">Find it in your Xora notification after opening the offer.</p></div>
              </div>
              <div className="flex items-start gap-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-[#ead8cb] text-xs font-semibold text-[#94553d]">02</span>
                <div><p className="text-xs font-semibold text-[#4b392f]">Describe what happened</p><p className="mt-1 text-xs leading-5 text-[#8a786c]">A short, clear explanation is enough to start.</p></div>
              </div>
              <div className="flex items-start gap-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-[#ead8cb] text-xs font-semibold text-[#94553d]">03</span>
                <div><p className="text-xs font-semibold text-[#4b392f]">Send your report</p><p className="mt-1 text-xs leading-5 text-[#8a786c]">Your report is sent to the Xora support team.</p></div>
              </div>
            </div>
          </section>

          <section className="flex min-h-[min(720px,calc(100dvh-120px))] flex-col rounded-[28px] border border-[#e7d9ce] bg-[#fffdf9] p-5 shadow-[0_26px_70px_-48px_rgba(62,43,31,.42)] sm:p-8 lg:p-10">
            {ticketId ? (
              <div className="flex flex-1 flex-col justify-center">
                <div className="grid size-14 place-items-center rounded-2xl border border-[#d7e2d4] bg-[#f0f6ef] text-[#55795b]">
                  <CheckCircle2 className="size-7" />
                </div>
                <p className="mt-6 text-[9px] font-bold uppercase tracking-[.2em] text-[#a65337]">Report received</p>
                <h2 className="mt-2 font-editorial text-3xl text-[#3d3029] sm:text-4xl">Thank you. We’re on it.</h2>
                <p className="mt-3 max-w-lg text-sm leading-6 text-[#827064]">Your report has been sent to Xora. Keep this ticket reference if you need to follow up.</p>
                <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#eadbd0] bg-[#f8f0e9] p-4">
                  <div><p className="text-[9px] font-bold uppercase tracking-[.16em] text-[#9a7966]">Ticket reference</p><p className="mt-1 font-mono text-sm font-semibold text-[#543d31]">{ticketId}</p></div>
                  <CopyButton value={ticketId} label="Copy reference" />
                </div>
                <div className="mt-5 space-y-3">
                  <div className="flex items-start gap-3 rounded-2xl border border-[#e8ddd3] bg-white p-4">
                    <Clock3 className="mt-0.5 size-4 shrink-0 text-[#a65337]" />
                    <p className="text-sm leading-6 text-[#675449]">Xora will get back to you within 24 hours.</p>
                  </div>
                  <div className="flex items-start gap-3 rounded-2xl border border-[#e8ddd3] bg-white p-4">
                    <ShieldCheck className="mt-0.5 size-4 shrink-0 text-[#a65337]" />
                    <p className="text-sm leading-6 text-[#675449]">If a physical XoraTV agent is with you, they will work with you to resolve the issue.</p>
                  </div>
                </div>
                <button type="button" onClick={() => setTicketId("")} className="mt-7 self-start rounded-xl bg-[#a65337] px-5 py-3 text-xs font-semibold text-white transition hover:bg-[#8f472f]">Submit another report</button>
              </div>
            ) : (
              <form onSubmit={submit} className="flex flex-1 flex-col">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#eee3da] pb-5">
                  <div>
                    <p className="text-[9px] font-bold uppercase tracking-[.2em] text-[#a65337]">We’re listening</p>
                    <h2 className="mt-1 font-editorial text-2xl text-[#3d3029] sm:text-3xl">Report a subscription issue</h2>
                    <p className="mt-2 text-xs leading-5 text-[#8b786c]">Complete the two required fields. Screenshot is optional.</p>
                  </div>
                  <span className="rounded-full border border-[#e8d9cd] bg-[#faf4ee] px-3 py-1.5 text-[9px] font-semibold text-[#927a6b]">Secure support form</span>
                </div>

                <div className="flex-1 space-y-6 py-6">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="gg-click-id" className="text-xs font-semibold text-[#57453a]">Paste your click ID</label>
                      <span className="text-[9px] text-[#a18e81]">Required</span>
                    </div>
                    <input id="gg-click-id" required autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={32} value={clickId} onChange={(event) => setClickId(event.target.value.replace(/[^a-fA-F0-9]/g, "").slice(0, 32))} placeholder="32-character click ID" className="mt-2 h-12 w-full rounded-xl border border-[#e8dcd2] bg-white px-4 font-mono text-sm tracking-[.06em] text-[#49372d] outline-none transition placeholder:font-sans placeholder:tracking-normal placeholder:text-[#b2a399] focus:border-[#bd8061] focus:ring-2 focus:ring-[#bd8061]/15" />
                    <p className="mt-2 text-[10px] leading-5 text-[#9a887c]">Open your Xora notifications and copy the click ID attached to the offer visit.</p>
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="gg-report-message" className="text-xs font-semibold text-[#57453a]">What happened?</label>
                      <span className="text-[9px] tabular-nums text-[#a18e81]">{message.length}/2,000</span>
                    </div>
                    <textarea id="gg-report-message" required minLength={10} maxLength={2000} rows={7} value={message} onChange={(event) => setMessage(event.target.value)} placeholder="Briefly describe what you expected and what happened instead…" className="mt-2 min-h-40 w-full resize-y rounded-xl border border-[#e8dcd2] bg-white px-4 py-3 text-sm leading-6 text-[#49372d] outline-none transition placeholder:text-[#b2a399] focus:border-[#bd8061] focus:ring-2 focus:ring-[#bd8061]/15" />
                  </div>

                  <div>
                    <p className="text-xs font-semibold text-[#57453a]">Screenshot <span className="font-normal text-[#a18e81]">(optional)</span></p>
                    <div className="mt-2 flex flex-wrap items-center gap-3 rounded-2xl border border-dashed border-[#ddcabc] bg-[#fcf8f3] p-4">
                      <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-xl border border-[#e5d4c7] bg-white px-3.5 text-xs font-semibold text-[#745344] transition hover:border-[#c28b70]">
                        <ImagePlus className="size-4 text-[#a65337]" />
                        Attach screenshot
                        <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(event) => void chooseScreenshot(event.currentTarget.files?.[0])} />
                      </label>
                      <span className="text-[10px] text-[#9a887c]">PNG, JPG or WebP · up to 900 KB</span>
                      {screenshotName ? (
                        <span className="flex min-w-0 items-center gap-2 rounded-full bg-[#f0e5dc] px-3 py-2 text-[10px] font-medium text-[#765545]">
                          <span className="max-w-[190px] truncate">{screenshotName}</span>
                          <button type="button" onClick={() => { setScreenshotDataUrl(""); setScreenshotName(""); }} aria-label="Remove screenshot"><X className="size-3.5" /></button>
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>

                <div className="border-t border-[#eee3da] pt-5">
                  <button type="submit" disabled={sending || !/^[a-fA-F0-9]{32}$/.test(clickId.trim()) || message.trim().length < 10} className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#a65337] px-5 text-sm font-semibold text-white shadow-[0_12px_24px_-16px_rgba(120,61,39,.7)] transition hover:bg-[#8f472f] disabled:cursor-not-allowed disabled:opacity-50">
                    {sending ? "Sending your report…" : "Send report"}
                  </button>
                  <p className="mt-3 text-center text-[10px] leading-5 text-[#a18e81]">You can submit a report without attaching a screenshot. Never include passwords, PINs or one-time codes.</p>
                </div>
              </form>
            )}
          </section>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[#e7d9ce] pt-4 text-[10px] text-[#9a887c]">
          <span>© XoraTV · Xora Care</span>
          <span>Your click ID helps us find the exact offer visit.</span>
        </footer>
      </div>
    </main>
  );
}
