import { useState, type FormEvent } from "react";
import { Eye, EyeOff, LockKeyhole, ShieldCheck } from "lucide-react";

interface AdminLoginGateProps {
  isSubmitting: boolean;
  errorMessage: string | null;
  onLogin: (email: string, password: string) => Promise<boolean>;
}

export function AdminLoginGate({ isSubmitting, errorMessage, onLogin }: AdminLoginGateProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!email.trim() || !password) return;
    const ok = await onLogin(email, password);
    if (ok) setPassword("");
  };

  return (
    <div className="flex min-h-[78vh] items-center justify-center bg-[#f8f3eb] px-4 py-10">
      <div className="w-full max-w-md overflow-hidden rounded-[28px] border border-[#e8d9c9] bg-[#fffdf9] shadow-[0_24px_70px_rgba(66,42,29,0.13)]">
        <div className="relative overflow-hidden bg-[#38251f] px-7 py-8 text-[#fff8ef]">
          <div className="absolute -right-12 -top-16 h-44 w-44 rounded-full bg-[#bd684b]/30 blur-3xl" />
          <div className="relative">
            <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#bd684b] text-white shadow-lg shadow-black/20">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.24em] text-[#e4a58b]">XoraTV · Control Centre</p>
            <h1 className="mt-2 font-display text-3xl font-bold tracking-tight">Administrator sign in</h1>
            <p className="mt-2 max-w-xs text-sm leading-relaxed text-[#e9d9cf]/75">Use your authorised XoraTV account to continue.</p>
          </div>
        </div>
        <form onSubmit={submit} className="space-y-5 px-6 py-7 sm:px-8">
          {errorMessage && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800">{errorMessage}</div>}
          <div className="space-y-1.5">
            <label htmlFor="admin-email" className="text-xs font-semibold text-[#63483c]">Email address</label>
            <input id="admin-email" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} placeholder="admin@yourdomain.com" disabled={isSubmitting} className="w-full rounded-xl border border-[#e5d6c9] bg-[#fbf7f1] px-4 py-3 text-sm text-[#38251f] outline-none transition focus:border-[#bd684b] focus:ring-2 focus:ring-[#bd684b]/15 disabled:opacity-60" />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="admin-password" className="text-xs font-semibold text-[#63483c]">Password</label>
            <div className="relative">
              <input id="admin-password" type={showPassword ? "text" : "password"} autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} placeholder="Enter your account password" disabled={isSubmitting} className="w-full rounded-xl border border-[#e5d6c9] bg-[#fbf7f1] px-4 py-3 pr-12 text-sm text-[#38251f] outline-none transition focus:border-[#bd684b] focus:ring-2 focus:ring-[#bd684b]/15 disabled:opacity-60" />
              <button type="button" onClick={() => setShowPassword(v => !v)} aria-label={showPassword ? "Hide password" : "Show password"} className="absolute inset-y-0 right-0 flex items-center px-4 text-[#8c6d5d]"><span className="sr-only">{showPassword ? "Hide password" : "Show password"}</span>{showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>
            </div>
          </div>
          <button type="submit" disabled={isSubmitting || !email.trim() || !password} className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#b95f43] px-4 py-3.5 text-sm font-semibold text-white shadow-lg shadow-[#b95f43]/20 transition hover:bg-[#a95138] disabled:cursor-not-allowed disabled:opacity-55">
            <LockKeyhole className="h-4 w-4" />{isSubmitting ? "Verifying account…" : "Sign in securely"}
          </button>
          <p className="text-center text-[11px] leading-relaxed text-[#947b6d]">Protected by Supabase Authentication. Administrator access is checked server-side.</p>
        </form>
      </div>
    </div>
  );
}
