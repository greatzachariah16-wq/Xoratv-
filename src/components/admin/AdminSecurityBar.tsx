import { useEffect, useState } from "react";
import { History, LogOut, RefreshCw, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";
import { type AdminSessionInfo, getAdminAuthHeaders } from "@/hooks/useAdminAuth";
import { Button } from "@/components/ui/button";

interface SecurityAuditEvent { id: string; timestamp: string; eventType: string; ip: string; details: string; }
interface AdminSecurityBarProps {
  sessionInfo: AdminSessionInfo | null;
  onLogout: () => Promise<void>;
  onRefreshSession: () => Promise<void>;
}

export function AdminSecurityBar({ sessionInfo, onLogout, onRefreshSession }: AdminSecurityBarProps) {
  const [showAudit, setShowAudit] = useState(false);
  const [logs, setLogs] = useState<SecurityAuditEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [timeLeft, setTimeLeft] = useState(0);

  useEffect(() => {
    if (!sessionInfo?.expiresAt) return;
    const update = () => setTimeLeft(Math.max(0, Math.floor((sessionInfo.expiresAt - Date.now()) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [sessionInfo]);

  const loadLogs = async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/admin/audit-logs", { headers: getAdminAuthHeaders(), credentials: "same-origin" });
      const data = await response.json();
      if (response.ok) setLogs(data.logs || []);
      else toast.error(data.error || "Unable to load audit log.");
    } catch { toast.error("Unable to load audit log."); }
    finally { setLoading(false); }
  };

  const mins = Math.floor(timeLeft / 60);
  const secs = timeLeft % 60;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#d9c5b5] bg-[#fffaf4] p-3.5 sm:px-5">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#e8d2c2] text-[#8e4d38]"><ShieldCheck className="h-5 w-5" /></span>
          <div><p className="text-xs font-semibold uppercase tracking-wider text-[#79503f]">Admin session active</p><p className="text-[11px] text-muted-foreground">Session expires in <span className="font-mono font-semibold">{mins}m {String(secs).padStart(2, "0")}s</span></p></div>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => { setShowAudit(true); void loadLogs(); }} className="rounded-xl"><History className="h-3.5 w-3.5" /> Audit log</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => void onRefreshSession()} className="rounded-xl"><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button>
          <Button type="button" variant="destructive" size="sm" onClick={onLogout} className="rounded-xl"><LogOut className="h-3.5 w-3.5" /> Sign out</Button>
        </div>
      </div>
      {showAudit && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"><div className="max-h-[80vh] w-full max-w-xl overflow-hidden rounded-2xl bg-[#fffdf9] shadow-2xl"><div className="flex items-center justify-between border-b p-4"><h2 className="font-semibold text-[#38251f]">Security audit log</h2><button onClick={() => setShowAudit(false)} aria-label="Close"><X className="h-5 w-5" /></button></div><div className="max-h-[65vh] space-y-2 overflow-y-auto p-4">{loading ? <p className="text-sm text-muted-foreground">Loading…</p> : logs.length ? logs.map(log => <div key={log.id} className="rounded-xl border p-3 text-xs"><div className="flex justify-between gap-2"><strong>{log.eventType}</strong><span className="text-muted-foreground">{new Date(log.timestamp).toLocaleString()}</span></div><p className="mt-1">{log.details}</p></div>) : <p className="text-sm text-muted-foreground">No audit events yet.</p>}</div></div></div>}
    </>
  );
}
