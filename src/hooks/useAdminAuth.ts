import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

export interface AdminSessionInfo {
  sessionId: string;
  expiresAt: number;
  lastActiveAt: number;
}

const STORAGE_KEY = "xora_admin_access_token";

export function getStoredAdminToken(): string | null {
  try { return sessionStorage.getItem(STORAGE_KEY); } catch { return null; }
}

export function getAdminAuthHeaders(extraHeaders: Record<string, string> = {}): Record<string, string> {
  const token = getStoredAdminToken();
  return { ...extraHeaders, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

export function useAdminAuth() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [sessionInfo, setSessionInfo] = useState<AdminSessionInfo | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const refreshSession = useCallback(async () => {
    setCheckingSession(true);
    try {
      const response = await fetch("/api/admin/session", {
        headers: getAdminAuthHeaders({ Accept: "application/json" }),
        credentials: "same-origin",
        cache: "no-store",
      });
      const data = await response.json();
      const valid = response.ok && data.authenticated === true && data.role === "admin";
      setIsAuthenticated(valid);
      setSessionInfo(valid ? data.session ?? null : null);
      if (!valid) {
        try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* storage unavailable */ }
      }
    } catch {
      setIsAuthenticated(false);
      setSessionInfo(null);
    } finally {
      setCheckingSession(false);
    }
  }, []);

  useEffect(() => { void refreshSession(); }, [refreshSession]);

  const login = async (email: string, password: string) => {
    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await fetch("/api/admin/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok || !data.accessToken) {
        const message = data.error || "Sign-in failed. Check your email and password.";
        setErrorMessage(message);
        toast.error(message);
        return false;
      }
      try { sessionStorage.setItem(STORAGE_KEY, data.accessToken); } catch { /* no persistent token fallback */ }
      setIsAuthenticated(true);
      setSessionInfo(data.session ?? null);
      toast.success("Signed in to XoraTV Admin.");
      return true;
    } catch {
      const message = "Unable to reach the authentication service. Try again.";
      setErrorMessage(message);
      toast.error(message);
      return false;
    } finally {
      setIsSubmitting(false);
    }
  };

  const logout = async () => {
    try {
      await fetch("/api/admin/logout", {
        method: "POST",
        headers: getAdminAuthHeaders(),
        credentials: "same-origin",
      });
    } catch { /* clear local state even if offline */ }
    try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* storage unavailable */ }
    setIsAuthenticated(false);
    setSessionInfo(null);
    toast.info("You have been signed out.");
  };

  return { isAuthenticated, checkingSession, sessionInfo, isSubmitting, errorMessage, login, logout, refreshSession };
}
