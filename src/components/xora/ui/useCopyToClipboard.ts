import { useCallback, useState } from "react";
import { copyText } from "./clipboard";

export function useCopyToClipboard() {
  const [manualCopyText, setManualCopyText] = useState("");
  const copy = useCallback(async (value: string): Promise<boolean> => {
    const copied = await copyText(value);
    if (!copied) setManualCopyText(value);
    return copied;
  }, []);
  const closeManualCopy = useCallback(() => setManualCopyText(""), []);
  return { copy, manualCopyText, closeManualCopy };
}
