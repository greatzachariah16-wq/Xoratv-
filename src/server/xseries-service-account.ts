import crypto from "node:crypto";

export interface FirebaseAdminStatus {
  configured: boolean;
  hasDbUrl: boolean;
  hasServiceAccount: boolean;
  error?: string;
  code?: string;
}

let cachedToken: { token: string; expiresAt: number } | null = null;

export const DEFAULT_FIREBASE_DATABASE_URL = "https://xora-tv-default-rtdb.firebaseio.com";

// Clean and validate database URL
export function getCleanDbUrl(): string {
  const raw =
    process.env.FIREBASE_DATABASE_URL ||
    process.env.VITE_FIREBASE_DATABASE_URL ||
    DEFAULT_FIREBASE_DATABASE_URL;
  return raw
    .trim()
    .replace(/^[",'\\]+|[",';\\]+$/g, "")
    .replace(/\/+$/, "");
}

// Safely parse Firebase Service Account JSON or base64
export function parseServiceAccount(): {
  client_email: string;
  private_key: string;
  token_uri?: string;
} | null {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT || "").trim();
  if (!raw) return null;

  try {
    let jsonString = raw;
    if (!raw.startsWith("{") && !raw.startsWith("[")) {
      try {
        jsonString = Buffer.from(raw, "base64").toString("utf-8");
      } catch {
        jsonString = raw;
      }
    }
    const parsed = JSON.parse(jsonString);
    if (!parsed.client_email || !parsed.private_key) {
      return null;
    }
    // Normalize newlines in RSA private key (often escaped as \\n in env vars)
    const private_key = parsed.private_key.replace(/\\n/g, "\n");
    return {
      client_email: parsed.client_email,
      private_key,
      token_uri: parsed.token_uri || "https://oauth2.googleapis.com/token",
    };
  } catch (e) {
    console.warn(
      "[Firebase Admin] Failed to parse FIREBASE_SERVICE_ACCOUNT:",
      e instanceof Error ? e.message : e,
    );
    return null;
  }
}

// Check configuration status without throwing
export function checkFirebaseAdminStatus(): FirebaseAdminStatus {
  const dbUrl = getCleanDbUrl();
  const serviceAccount = parseServiceAccount();

  const hasDbUrl = Boolean(dbUrl);
  const hasServiceAccount = Boolean(serviceAccount);

  if (!hasDbUrl) {
    return {
      configured: false,
      hasDbUrl: false,
      hasServiceAccount: false,
      error: "Firebase Database URL is missing or malformed.",
      code: "FIREBASE_DATABASE_URL_MISSING",
    };
  }

  return {
    configured: true,
    hasDbUrl: true,
    hasServiceAccount,
  };
}

// Get or refresh OAuth2 Access Token for Firebase RTDB
export async function getFirebaseAccessToken(): Promise<string | null> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.expiresAt > now + 60) {
    return cachedToken.token;
  }

  const sa = parseServiceAccount();
  if (!sa) return null;

  try {
    const enc = (x: string) => Buffer.from(x).toString("base64url");
    const header = enc(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const payload = enc(
      JSON.stringify({
        iss: sa.client_email,
        scope:
          "https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email",
        aud: sa.token_uri || "https://oauth2.googleapis.com/token",
        iat: now,
        exp: now + 3600,
      }),
    );
    const unsigned = `${header}.${payload}`;
    const sig = crypto.createSign("RSA-SHA256").update(unsigned).sign(sa.private_key, "base64url");
    const assertion = `${unsigned}.${sig}`;

    const res = await fetch(sa.token_uri || "https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 500);
      console.error("[Firebase Admin] OAuth token exchange failed:", { status: res.status, detail });
      return null;
    }

    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (data.access_token) {
      cachedToken = {
        token: data.access_token,
        expiresAt: now + (data.expires_in || 3600),
      };
      return data.access_token;
    }
    return null;
  } catch (err) {
    console.warn(
      "[Firebase Admin] Error generating access token:",
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

// In-memory fallback cache when Firebase credentials are not yet set
const localStore = new Map<string, unknown>();

export function getLocalStore() {
  return localStore;
}

// Execute RTDB query with graceful fallback
export async function queryRtdb(path: string, init?: RequestInit): Promise<unknown> {
  const base = getCleanDbUrl();
  const cleanPath = path.replace(/^[/]+|[/]+$/g, "");
  const token = await getFirebaseAccessToken();
  const secret = process.env.FIREBASE_DATABASE_SECRET;

  const readLocalFallback = (targetPath: string) => {
    if (localStore.has(targetPath)) return localStore.get(targetPath);
    const prefix = `${targetPath}/`;
    const coll: Record<string, unknown> = {};
    for (const [k, v] of localStore.entries()) {
      if (k.startsWith(prefix)) {
        coll[k.slice(prefix.length)] = v;
      }
    }
    return Object.keys(coll).length > 0 ? coll : null;
  };

  // Cloudflare preview smoke tests use an isolated in-memory RTDB so they
  // validate callback accounting without touching the configured Firebase DB.
  if (process.env.XORATV_SMOKE_TEST === "1") {
    if (init?.method === "PUT" && init.body) {
      try {
        const value = JSON.parse(String(init.body));
        localStore.set(cleanPath, value);
        return value;
      } catch {
        return null;
      }
    }
    if (init?.method === "DELETE") {
      localStore.delete(cleanPath);
      const prefix = `${cleanPath}/`;
      for (const key of Array.from(localStore.keys())) {
        if (key.startsWith(prefix)) localStore.delete(key);
      }
      return null;
    }
    return readLocalFallback(cleanPath);
  }

  // If no DB URL, operate locally
  if (!base) {
    if (init?.method === "PUT" && init.body) {
      try {
        const val = JSON.parse(String(init.body));
        localStore.set(cleanPath, val);
        return val;
      } catch {
        return null;
      }
    }
    if (init?.method === "DELETE") {
      localStore.delete(cleanPath);
      const prefix = `${cleanPath}/`;
      for (const k of Array.from(localStore.keys())) {
        if (k.startsWith(prefix)) localStore.delete(k);
      }
      return null;
    }
    return readLocalFallback(cleanPath);
  }

  // Also cache in localStore for lightning-fast reads
  if (init?.method === "PUT" && init.body) {
    try {
      const val = JSON.parse(String(init.body));
      localStore.set(cleanPath, val);
    } catch {
      // ignore json parse error
    }
  } else if (init?.method === "DELETE") {
    localStore.delete(cleanPath);
    const prefix = `${cleanPath}/`;
    for (const k of Array.from(localStore.keys())) {
      if (k.startsWith(prefix)) localStore.delete(k);
    }
  }

  // Encode each path segment so reserved characters cannot alter the RTDB URL.
  const encodedPath = cleanPath.split("/").map((segment) => encodeURIComponent(segment)).join("/");
  let url = `${base}/${encodedPath}.json`;
  if (!token && secret) {
    url += `?auth=${encodeURIComponent(secret)}`;
  }

  try {
    const headers = new Headers(init?.headers);
    // Send OAuth credentials in the standard header instead of a URL parameter.
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const res = await fetch(url, {
      ...init,
      headers,
      signal: AbortSignal.timeout(12000),
    });

    if (res.status === 401 || res.status === 403) {
      const errText = await res.text().catch(() => "");
      let safeDetail = errText.slice(0, 700).replace(/\\s+/g, " ").trim();
      try {
        const parsed = JSON.parse(errText) as { error?: { code?: number; message?: string; status?: string } | string };
        safeDetail = typeof parsed.error === "object" && parsed.error
          ? JSON.stringify({ code: parsed.error.code, message: parsed.error.message, status: parsed.error.status })
          : typeof parsed.error === "string" ? parsed.error.slice(0, 500) : safeDetail;
      } catch {
        // Keep the compact raw response when it isn't JSON.
      }
      let databaseHost = "invalid-url";
      try { databaseHost = new URL(base).host; } catch { /* omit malformed URL */ }
      console.error("[Firebase RTDB] Request rejected:", {
        httpStatus: res.status,
        firebaseDetail: safeDetail,
        databaseHost,
        oauthTokenObtained: Boolean(token),
        serviceAccountParsed: Boolean(parseServiceAccount()),
        path: cleanPath,
      });
      // If auth fails, use local fallback instead of crashing
      const fallbackVal = readLocalFallback(cleanPath);
      if (fallbackVal !== null && fallbackVal !== undefined) {
        return fallbackVal;
      }
      throw new Error(
        `Firebase RTDB Permission Denied (HTTP ${res.status}). Verify FIREBASE_SERVICE_ACCOUNT credentials.`,
      );
    }

    if (!res.ok) {
      throw new Error(`Firebase RTDB HTTP ${res.status}`);
    }

    if (res.status === 204) return null;

    const contentType = res.headers.get("content-type") || "unknown";
    if (!contentType.toLowerCase().includes("json")) {
      const bodyPreview = (await res.text().catch(() => ""))
        .replace(/\\s+/g, " ")
        .slice(0, 180);
      let responseHost = "unknown";
      try { responseHost = new URL(res.url).host; } catch { /* omit malformed URL */ }
      console.error("[Firebase RTDB] Expected JSON but received a non-JSON response:", {
        httpStatus: res.status,
        contentType,
        databaseHost: responseHost,
        path: cleanPath,
        bodyPreview,
      });
      throw new Error(`Firebase RTDB returned non-JSON content (HTTP ${res.status}, ${contentType}). Check FIREBASE_DATABASE_URL and the configured RTDB endpoint.`);
    }
    return await res.json();
  } catch (e) {
    // If network fails or auth fails and it's a read, attempt fallback
    if (!init || init.method === "GET") {
      const fallbackVal = readLocalFallback(cleanPath);
      if (fallbackVal !== null && fallbackVal !== undefined) {
        return fallbackVal;
      }
    }
    if (init?.method === "PUT") {
      return null;
    }
    // DELETE must never look successful when the remote Firebase write failed.
    // The caller needs the error so it can avoid reporting a false deletion.
    if (init?.method === "DELETE") {
      throw e;
    }
    throw e;
  }
}

// Dual-read & dual-write for xseries / xseris standardization
export async function xseriesDbRead(suffix: string): Promise<unknown> {
  const cleanSuffix = suffix.replace(/^\/+/, "");
  try {
    // Try xseries first
    const primary = await queryRtdb(`xseries/${cleanSuffix}`);
    if (primary !== null && primary !== undefined) {
      return primary;
    }
    // Fall back to xseris
    const legacy = await queryRtdb(`xseris/${cleanSuffix}`);
    return legacy;
  } catch (err) {
    // Try fallback
    const legacy = await queryRtdb(`xseris/${cleanSuffix}`).catch(() => null);
    if (legacy !== null && legacy !== undefined) return legacy;

    // Check localStore directly
    if (localStore.has(`xseries/${cleanSuffix}`)) return localStore.get(`xseries/${cleanSuffix}`);
    if (localStore.has(`xseris/${cleanSuffix}`)) return localStore.get(`xseris/${cleanSuffix}`);

    const prefix1 = `xseries/${cleanSuffix}/`;
    const prefix2 = `xseris/${cleanSuffix}/`;
    const aggregated: Record<string, unknown> = {};
    for (const [k, v] of localStore.entries()) {
      if (k.startsWith(prefix1)) aggregated[k.slice(prefix1.length)] = v;
      else if (k.startsWith(prefix2)) aggregated[k.slice(prefix2.length)] = v;
    }
    if (Object.keys(aggregated).length > 0) return aggregated;

    throw err;
  }
}

export async function xseriesDbWrite(
  suffix: string,
  data: unknown,
  method: "PUT" | "POST" | "DELETE" = "PUT",
): Promise<void> {
  const cleanSuffix = suffix.replace(/^\/+/, "");
  const body = method !== "DELETE" ? JSON.stringify(data) : undefined;
  const headers = { "Content-Type": "application/json" };

  // Write to both primary xseries and legacy xseris for seamless backward compatibility
  const promises: Promise<unknown>[] = [
    queryRtdb(`xseries/${cleanSuffix}`, { method, headers, body }).catch((err) => {
      console.warn(`[xseries write error: xseries/${cleanSuffix}]`, err);
    }),
    queryRtdb(`xseris/${cleanSuffix}`, { method, headers, body }).catch((err) => {
      console.warn(`[xseries write error: xseris/${cleanSuffix}]`, err);
    }),
  ];

  await Promise.all(promises);
}


/**
 * Authenticated server-only write helper for Firebase Realtime Database.
 * Unlike the browser SDK, this uses the configured service account and
 * fails loudly when credentials or database permissions are incorrect.
 */
export async function writeFirebaseAdmin(
  path: string,
  data: unknown,
  method: "PUT" | "PATCH" | "DELETE" = "PUT",
): Promise<unknown> {
  const base = getCleanDbUrl();
  const token = await getFirebaseAccessToken();
  if (!base) throw new Error("Firebase database URL is not configured.");
  if (!token) throw new Error("Firebase service-account token unavailable; check FIREBASE_SERVICE_ACCOUNT in Render.");

  const cleanPath = path.replace(/^[/]+|[/]+$/g, "");
  // Encode each key segment so reserved URL characters cannot truncate Firebase paths.
  const encodedPath = cleanPath.split("/").map((segment) => encodeURIComponent(segment)).join("/");
  const url = `${base}/${encodedPath}.json`;
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    ...(method === "DELETE" ? {} : { body: JSON.stringify(data) }),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 500);
    throw new Error(`Firebase admin write failed (${response.status}) at /${cleanPath}: ${detail}`);
  }
  if (response.status === 204) return null;
  return response.json().catch(() => null);
}
