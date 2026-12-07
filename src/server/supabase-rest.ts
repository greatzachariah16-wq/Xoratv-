const SUPABASE_URL = (process.env.SUPABASE_URL || "https://ygifyoaraxtwixbyranq.supabase.co").replace(/\/$/, "");
const SUPABASE_API_KEY = (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
const SUPABASE_SERVICE_ROLE_JWT = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

export async function supabaseRest<T = unknown>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  if (!SUPABASE_API_KEY) throw new Error("Supabase server key is not configured.");
  const headers: Record<string, string> = {
    apikey: SUPABASE_API_KEY,
    "Content-Type": "application/json",
  };
  if (SUPABASE_SERVICE_ROLE_JWT) headers.Authorization = `Bearer ${SUPABASE_SERVICE_ROLE_JWT}`;
  const extraHeaders = init.headers as Record<string, string> | undefined;
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: { ...headers, ...(extraHeaders || {}) },
    signal: init.signal || AbortSignal.timeout(15000),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`Supabase request failed (${response.status}): ${body.slice(0, 400)}`);
  return (body ? JSON.parse(body) : null) as T;
}
