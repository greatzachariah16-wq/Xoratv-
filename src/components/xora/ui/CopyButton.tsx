import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { useCopyToClipboard } from "./useCopyToClipboard";
import { ActionButton } from "./ActionButton";

export function CopyButton({ value, label = "Copy", className = "" }: { value: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const { copy, manualCopyText, closeManualCopy } = useCopyToClipboard();
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <>
      <ActionButton size="md" className={className} onClick={async () => {
        const ok = await copy(value);
        if (ok) { setCopied(true); toast.success(label + " copied"); }
        else { toast.error("Copy failed. Press and hold the text to copy manually."); }
      }}>
        {copied ? <Check size={14} /> : <Copy size={14} />}
        {copied ? "Copied" : label}
      </ActionButton>
      {manualCopyText ? createPortal(<div role="dialog" aria-modal="true" aria-label="Copy text manually" className="fixed inset-0 z-[1000] grid place-items-center bg-black/50 p-4"><div className="w-full max-w-md rounded-2xl border border-border bg-surface p-5 shadow-2xl"><h3 className="text-sm font-semibold">Press and hold to copy</h3><textarea readOnly autoFocus value={manualCopyText} onFocus={(event) => event.currentTarget.select()} className="mt-3 min-h-28 w-full rounded-xl border border-border bg-background p-3 font-mono text-xs" /><ActionButton className="mt-3" onClick={closeManualCopy}>Close</ActionButton></div></div>, document.body) : null}
    </>
  );
}
