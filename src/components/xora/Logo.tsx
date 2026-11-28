import { cn } from "@/lib/utils";

export function Logo({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 font-display text-[1.35rem] font-semibold leading-none tracking-tight text-foreground",
        className,
      )}
      aria-label="Xora"
    >
      <span className="xora-brand-mark" aria-hidden="true">
        <span>x</span>
      </span>
      <span>ora</span>
    </span>
  );
}
