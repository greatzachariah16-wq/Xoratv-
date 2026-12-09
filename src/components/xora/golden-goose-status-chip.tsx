import { GG_STATUS, GG_TONE } from "@/components/xora/golden-goose-ui";

export function StatusChip({ status, label }: { status: string; label?: string }) {
  const config = GG_STATUS[status as keyof typeof GG_STATUS];
  const tone = config?.tone || "neutral";
  const text = label || config?.label || status.replaceAll("_", " ");
  return (
    <span className={`inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-[10px] px-2 text-[11px] font-semibold leading-5 ${GG_TONE[tone]}`}>
      {text}
    </span>
  );
}
