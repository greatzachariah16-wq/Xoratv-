import type { ReactNode } from "react";

export const GG_ACCENT = "#A65337";

export const GG_STATUS = {
  clicked: { label: "Opened", tone: "sky" },
  pending: { label: "Lead received", tone: "amber" },
  converted: { label: "Sale confirmed", tone: "emerald" },
  held: { label: "On hold", tone: "amber" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  needs_review: { label: "Under review", tone: "rose" },
  processing_error: { label: "Under review", tone: "rose" },
  forfeited: { label: "Not eligible", tone: "neutral" },
  duplicate: { label: "Duplicate", tone: "neutral" },
  unmatched: { label: "Unmatched", tone: "rose" },
  recorded: { label: "Recorded", tone: "neutral" },
  received: { label: "Received", tone: "neutral" },
} as const;

export const GG_TONE = {
  sky: "bg-[#E5F0F7] text-[#1D4E6B]",
  amber: "bg-[#FFF1D6] text-[#6B4200]",
  emerald: "bg-[#E3F0E5] text-[#1F5130]",
  rose: "bg-[#FBE7E1] text-[#8A3A22]",
  neutral: "bg-[#EFE8E1] text-[#5E4D42]",
} as const;

export function StatusChip({ status, label }: { status: string; label?: string }) {
  const config = GG_STATUS[status as keyof typeof GG_STATUS];
  const tone = config?.tone || "neutral";
  const text = label || config?.label || status.replaceAll("_", " ");
  return <span className={`inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-[10px] px-2 text-[11px] font-semibold leading-5 ${GG_TONE[tone]}`}>{text}</span>;
}

export const usd = (minor: number | null | undefined) =>
  "$" + (Math.max(0, Number(minor || 0)) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const shortDateTime = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

export const ago = (value: string, now = Date.now()) => {
  const seconds = Math.max(0, Math.floor((now - new Date(value).getTime()) / 1000));
  if (seconds < 60) return seconds + "s ago";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m ago";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "h ago";
  return Math.floor(seconds / 86400) + "d ago";
};

export const GG_DESCRIPTION: Record<string, string> = {
  clicked: "The visitor opened your link. No sale has been reported yet.",
  pending: "The partner reported a sign-up. We are waiting for the sale to be confirmed.",
  converted: "The partner confirmed this sale. Your commission has been calculated and is waiting to be released.",
  held: "This commission is on hold while it is checked.",
  cancelled: "This conversion was cancelled by the partner.",
  needs_review: "We are checking this event. No action is needed from you.",
  duplicate: "This event was received twice. Only the first one counts.",
  forfeited: "This commission is not eligible for payout.",
  unmatched: "We received a partner event we could not match to one of your links.",
};

export const GG_NEXT_STEP: Record<string, string> = {
  clicked: "Nothing to do. If a sale is confirmed it will appear here.",
  pending: "Wait for the partner to confirm the sale. This updates automatically.",
  converted: "Your commission moves to Available once it is released. Nothing else is needed from you.",
  held: "Nothing to do. We will release it if the check passes.",
  needs_review: "Nothing to do. We will update this event after the check.",
};
