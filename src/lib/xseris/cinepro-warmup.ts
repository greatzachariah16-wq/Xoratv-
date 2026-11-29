import { useSyncExternalStore } from "react";

export type CineproWarmupState = "idle" | "waking" | "awake" | "unavailable";

const CINEPRO_AWAKE_TTL_MS = 10 * 60 * 1000;
const CINEPRO_WARMUP_POLL_MS = 4000;
const CINEPRO_WARMUP_REQUEST_TIMEOUT_MS = 7000;
const CINEPRO_WARMUP_BUDGET_MS = 90_000;

let state: CineproWarmupState = "idle";
let awakeAt = 0;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: CineproWarmupState): void {
  if (state === next) return;
  state = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): CineproWarmupState {
  return state;
}

function getServerSnapshot(): CineproWarmupState {
  return "idle";
}

export function startCineproWarmup(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (state === "awake" && Date.now() - awakeAt < CINEPRO_AWAKE_TTL_MS) return Promise.resolve();
  if (inFlight) return inFlight;

  const startedAt = Date.now();
  publish("waking");
  inFlight = (async () => {
    while (Date.now() - startedAt < CINEPRO_WARMUP_BUDGET_MS) {
      const remainingMs = CINEPRO_WARMUP_BUDGET_MS - (Date.now() - startedAt);
      if (remainingMs <= 0) break;
      const controller = new AbortController();
      const requestTimer = window.setTimeout(
        () => controller.abort(),
        Math.min(CINEPRO_WARMUP_REQUEST_TIMEOUT_MS, remainingMs),
      );
      try {
        const response = await fetch("/api/xtv-series/cinepro/warm", {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await response.json().catch(() => null) as { state?: string } | null;
        if (response.ok && data?.state === "awake") {
          awakeAt = Date.now();
          publish("awake");
          return;
        }
        if (data?.state === "unconfigured") {
          publish("unavailable");
          return;
        }
      } catch {
        // A transient network error is treated like a waking instance and re-polled.
      } finally {
        window.clearTimeout(requestTimer);
      }

      const remainingAfterRequestMs = CINEPRO_WARMUP_BUDGET_MS - (Date.now() - startedAt);
      if (remainingAfterRequestMs <= 0) break;
      await new Promise<void>((resolve) => window.setTimeout(resolve, Math.min(CINEPRO_WARMUP_POLL_MS, remainingAfterRequestMs)));
    }
    publish("unavailable");
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

export function useCineproWarmup(): { state: CineproWarmupState } {
  return { state: useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot) };
}
