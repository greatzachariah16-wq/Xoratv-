import {
  ref,
  get,
  set,
  update,
  remove,
  push,
  query,
  orderByChild,
  equalTo,
  limitToLast,
  onValue,
  runTransaction,
  type DatabaseReference,
  type QueryConstraint,
} from "firebase/database";
import { rtdb } from "./config";
import type {
  PostRecord,
  ProfileRecord,
  CommentRecord,
  NotificationRecord,
  DiscoveryRunRecord,
  FeedType,
  UserSignals,
  UserEventRecord,
} from "./types";

// Re-export core RTDB functions for convenience
export {
  ref,
  get,
  set,
  update,
  remove,
  push,
  query,
  orderByChild,
  equalTo,
  limitToLast,
  onValue,
  runTransaction,
};

/**
 * Firebase RTDB keys cannot contain ".", "#", "$", "[", "]", or "/"
 */
export function pathSafe(key: string): string {
  return key.replace(/[.#$[\]/]/g, "_");
}

export function hashKey(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0; // Convert to 32bit integer
  }
  return pathSafe(`${Math.abs(hash)}_${str.slice(0, 32)}`);
}

/**
 * Recursively removes `undefined` properties from an object so Firebase Realtime Database `set()` doesn't reject them.
 */
export function sanitizeForRtdb<T>(obj: T): T {
  if (obj === null || obj === undefined) {
    return null as unknown as T;
  }
  if (Array.isArray(obj)) {
    return obj
      .filter((item) => item !== undefined)
      .map((item) => sanitizeForRtdb(item)) as unknown as T;
  }
  if (typeof obj === "object") {
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (value !== undefined) {
        cleaned[key] = sanitizeForRtdb(value);
      }
    }
    return cleaned as unknown as T;
  }
  return obj;
}

export interface MediaIndexEntry {
  postId?: string | null;
  objectKey: string;
  renderUrl: string;
  bucket: "videos" | "posters" | "avatars" | string;
  ownerId?: string | null;
  created_at: string;
}

export interface PostFeedInde...[truncated]