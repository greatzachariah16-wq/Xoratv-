import { queryOptions, infiniteQueryOptions } from "@tanstack/react-query";
import { isFirebaseConfigured } from "@/integrations/firebase/config";
import { resolveMediaUrl } from "@/lib/media";
import type {
  FeedType,
  ProfileRecord,
  PostRecord,
  CommentRecord,
  NotificationRecord,
  DiscoveryRunRecord,
} from "@/integrations/firebase/types";
import {
  getPost,
  setPostRecord,
  deletePostRecord,
  getFeedPosts,
  getAllPosts,
  getProfile,
  getAllRegisteredProfiles,
  setProfile,
  getProfileByUsername,
  getCommentsForPost,
  addCommentToPost,
  removeCommentFromPost,
  getUserLikedPosts,
  getFollowsForUser,
  toggleFollowRtdb,
  recordPostViewRtdb,
  incrementPostShareRtdb,
  getNotificationsForUser,
  markNotificationsReadRtdb,
  removeNotificationForUser,
  getNotificationsForUser,
  addNotificationForUser,
  markNotificationsReadRtdb,
  getDiscoveryRunsFromRtdb,
  recordDiscoveryRun,
} from "@/integrations/firebase/rtdb";
import {
  rankPostsForUser,
  getOrCreateSessionId,
  getShownPostIds,
  type RankContext,
} from "./ranking";
import { loadUserSignals, trackEvent } from "./events";
import { SEED_HORROR_MOVIES } from "@/integrations/firebase/movies";

export type { FeedType };
export type Profile = ProfileRecord;

export type PostWithAuthor = PostRecord & {
  author: Pick<Profile, "id" | "username" | "display_name" | "avatar_url" | "location"> | null;
};

// In-memory / local state cache for instant reactivity and offline/preview operation
let localPosts: PostWithAuthor[] = SEED_HORROR_MOVIES.map((post) => ({
  ...post,
  author: post.author ?? null,
}));

const localProfiles: ProfileRecord[] = [
  {
    id: "studio-vault",
    username: "vault_cinema",
    display_name: "Horror Vault Classic",
    avatar_url:
      "https://images.unsplash.com/photo-1509281373149-e957c6296406?w=150&auto=format&fit=crop&q=80",
    bio: "Curator of remastered horror classics, gothic horror, and monster features.",
    location: "Pittsburgh, PA",
    created_at: new Date(Date.now() - 3600000 * 24 * 30).toISOString(),
  },
  {
    id: "indie-fear",
    username: "dark_tales",
    display_name: "Dark Tales Studio",
    avatar_url:
      "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=150&auto=format&fit=crop&q=80",
    bio: "Supernatural horror and psychological thrillers.",
    location: "Hollywood, CA",
    created_at: new Date(Date.now() - 3600000 * 24 * 20).toISOString(),
  },
  {
    id: "creature-lab",
    username: "cinema_curator",
    display_name: "Cinema Historian",
    avatar_url:
      "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80",
    bio: "Preserving vintage expressionist horror and modern experimental cinema.",
    location: "Berlin, Germany",
    created_at: new Date(Date.now() - 3600000 * 24 * 15).toISOString(),
  },
];

let localComments: (CommentRecord & {
  author: Pick<Profile, "id" | "username" | "display_name" | "avatar_url"> | null;
})[] = [
  {
    id: "c-1",
    post_id: "horror-001",
    author_id: "indie-fear",
    body: "The tension build-up in this film is legendary. The streaming quality looks crisp!",
    created_at: new Date(Date.now() - 3600000 * 5).toISOString(),
    author: {
      id: "indie-fear",
      username: "dark_tales",
      display_name: "Dark Tales Studio",
      avatar_url:
        "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=150&auto=format&fit=crop&q=80",
    },
  },
  {
    id: "c-2",
    post_id: "horror-002",
    author_id: "studio-vault",
    body: "A century later, Count Orlok's shadow is still iconic horror imagery.",
    created_at: new Date(Date.now() - 3600000 * 8).toISOString(),
    author: {
      id: "studio-vault",
      username: "vault_cinema",
      display_name: "Horror Vault Classic",
      avatar_url:
        "https://images.unsplash.com/photo-1509281373149-e957c6296406?w=150&auto=format&fit=crop&q=80",
    },
  },
];

const localLikes = new Set<string>(["horror-001:demo-user", "horror-002:demo-user"]);
const localFollows = new Set<string>(["demo-user:studio-vault"]);
let localNotifications: NotificationRow[] = [
  {
    id: "notif-1",
    user_id: "demo-user",
    actor_id: "studio-vault",
    kind: "like",
    post_id: "horror-001",
    read: false,
    created_at: new Date(Date.now() - 3600000 * 2).toISOString(),
    actor: {
      id: "studio-vault",
      username: "vault_cinema",
      display_name: "Horror Vault Classic",
      avatar_url:
        "https://images.unsplash.com/photo-1509281373149-e957c6296406?w=150&auto=format&fit=crop&q=80",
    },
  },
];

const profileMemoryCache = new Map<string, ProfileRecord>();

async function attachAuthor(post: PostRecord): Promise<PostWithAuthor> {
  let authorProfile = localProfiles.find((p) => p.id === post.author_id);
  if (!authorProfile && post.author_id) {
    if (profileMemoryCache.has(post.author_id)) {
      authorProfile = profileMemoryCache.get(post.author_id);
    } else if (typeof window !== "undefined" && isFirebaseConfigured()) {
      try {
        const remote = await getProfile(post.author_id);
        if (remote) {
          profileMemoryCache.set(post.author_id, remote);
          authorProfile = remote;
        }
      } catch {
        // ignore fallback
      }
    }
  }

  return {
    ...post,
    author: authorProfile
      ? {
          id: authorProfile.id,
          username: authorProfile.username,
          display_name: authorProfile.display_name,
          avatar_url:
            authorProfile.avatar_url ||
            `https://api.dicebear.com/9.x/adventurer/svg?seed=${encodeURIComponent(authorProfile.id)}`,
          location: authorProfile.location ?? null,
        }
      : {
          id: post.author_id || "creator",
          username: "creator",
          display_name: "Creator",
          avatar_url: post.author_id
            ? `https://api.dicebear.com/9.x/adventurer/svg?seed=${encodeURIComponent(post.author_id)}`
            : null,
          location: null,
        },
  };
}

export async function fetchRankedFeed(
  feed: FeedType,
  userId?: string | null,
  mode: "for_you" | "following" = "for_you",
  offset = 0,
  limit = 24,
): Promise<PostWithAuthor[]> {
  let rawPosts: PostRecord[] = [];

  if (typeof window !== "undefined") {
    try {
      // Use the same server-side Firebase connection that persists creator posts.
      // This prevents a client/server database URL mismatch from hiding new posts.
      const response = await fetch(
        `/api/feed/${encodeURIComponent(feed)}?offset=${offset}&limit=${limit}`,
        { credentials: "same-origin", cache: "no-store" },
      );
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        posts?: PostRecord[];
        error?: string;
      } | null;
      if (!response.ok || !payload?.ok || !Array.isArray(payload.posts)) {
        throw new Error(payload?.error || "Could not load the public feed.");
      }
      rawPosts = payload.posts;
    } catch (err) {
      console.warn("[Public feed] Server feed query failed; trying the legacy client reader:", err);
      if (isFirebaseConfigured()) {
        try {
          rawPosts = await getFeedPosts(feed, offset, limit);
        } catch (fallbackError) {
          console.warn("[RealtimeDB] Legacy feed query error:", fallbackError);
        }
      }
    }
  }

  if (rawPosts.length === 0 && offset === 0) {
    rawPosts = localPosts
      .filter(
        (p) =>
          p.feed === feed &&
          (feed !== "shorts" ||
            p.source === "creator" ||
            (p.source === "youtube" && p.playability_status === "playable")) &&
          (feed === "shorts" || Boolean(p.poster_path)),
      )
      .slice(offset, offset + limit);
    // Demo/local fallback posts are read-only. Do not attempt anonymous RTDB writes
    // from the homepage; production content must be published by the trusted server path.
  }

  // Home feed reads the persisted catalog and cached local fallback only.
  // Live provider searches belong in the background discovery pipeline, not every
  // homepage request. This avoids blocking the UI on external provider/API latency.
  // Shorts remain creator-only.
  if (feed === "shorts") {
    rawPosts = rawPosts.filter(
      (p) =>
        p.kind === "video" &&
        p.feed === "shorts" &&
        p.status === "published" &&
        p.approval_status === "approved" &&
        Boolean(p.stream_url || p.media_path) &&
        p.source === "creator",
    );
  }

  // 1. If following mode requested on Home feed
  if ((feed === "home" || feed === "shorts") && mode === "following") {
    let follows: string[] = [];
    if (userId) {
      if (typeof window !== "undefined" && isFirebaseConfigured()) {
        follows = await fetchSupabaseSubscriptions().catch(() => []);
      }
      if (follows.length === 0) {
        const userPrefix = `${userId}:`;
        localFollows.forEach((entry) => {
          if (entry.startsWith(userPrefix)) {
            follows.push(entry.substring(userPrefix.length));
          }
        });
      }
    }

    const followingPosts = rawPosts.filter(
      (p) =>
        p.status === "published" &&
        p.approval_status === "approved" &&
        p.author_id &&
        follows.includes(p.author_id),
    );

    // Sort chronologically for following graph
    followingPosts.sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
    );

    return await Promise.all(followingPosts.map((p) => attachAuthor(p)));
  }

  // 2. "For You" Recommendation Layer (Provider-Agnostic with Session Mixing)
  const sessionId = getOrCreateSessionId();
  let follows: string[] = [];
  let likedPostIds: string[] = [];

  if (userId) {
    if (typeof window !== "undefined" && isFirebaseConfigured()) {
      try {
        const [f, l] = await Promise.all([
          fetchSupabaseSubscriptions().catch(() => []),
          getUserLikedPosts(userId).catch(() => []),
        ]);
        follows = f;
        likedPostIds = l;
      } catch {
        // fallback
      }
    }
    if (likedPostIds.length === 0) {
      const userPrefix = `${userId}:`;
      localLikes.forEach((entry) => {
        const [pId, uId] = entry.split(":");
        if (uId === userId || entry.startsWith(userPrefix)) {
          likedPostIds.push(pId);
        }
      });
    }
  }

  const signals = typeof window !== "undefined" ? await loadUserSignals(userId) : null;

  const rankCtx: RankContext = {
    userId: userId || null,
    sessionId,
    follows,
    likedPostIds,
    signals: signals ?? undefined,
    feed,
  };

  const ranked = rankPostsForUser(rawPosts, rankCtx);
  return await Promise.all(ranked.map((p) => attachAuthor(p)));
}

export function feedQuery(
  feed: FeedType,
  userId?: string | null,
  mode: "for_you" | "following" = "for_you",
) {
  return queryOptions({
    queryKey: ["feed", feed, userId || "guest", mode],
    queryFn: () => fetchRankedFeed(feed, userId, mode),
  });
}

export function feedInfiniteQuery(
  feed: FeedType,
  userId?: string | null,
  mode: "for_you" | "following" = "for_you",
  pageSize: number = 6,
) {
  return infiniteQueryOptions({
    queryKey: ["feed-infinite", feed, userId || "guest", mode],
    initialPageParam: 0,
    getNextPageParam: (lastPage: PostWithAuthor[], allPages: PostWithAuthor[][]) => {
      if (!lastPage || lastPage.length < pageSize) return undefined;
      return allPages.length;
    },
    queryFn: async ({ pageParam = 0 }): Promise<PostWithAuthor[]> => {
      const offset = Number(pageParam) * pageSize;
      return fetchRankedFeed(feed, userId, mode, offset, pageSize);
    },
    // Refresh open feeds so newly published posts appear without requiring a
    // manual page reload. Keep this interval modest to avoid hammering Firebase.
    staleTime: 20_000,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
}

export type DiscoveryQueueKey =
  | "recommended"
  | "pending"
  | "approved"
  | "rejected"
  | "rights_uncertain"
  | "low_quality"
  | "black_and_white"
  | "new";

export function discoveryPostsQuery(queue: DiscoveryQueueKey) {
  return queryOptions({
    queryKey: ["admin", "discovery", queue],
    queryFn: async (): Promise<PostWithAuthor[]> => {
      if (isFirebaseConfigured()) {
        try {
          const posts = await getAllPosts();
          if (posts.length > 0) {
            return await Promise.all(posts.filter((p) => p.source !== "creator").map(attachAuthor));
          }
        } catch (err) {
          console.warn("[RealtimeDB] Discovery posts query note:", err);
        }
      }
      return localPosts.filter((p) => p.source !== "creator");
    },
  });
}

export function discoveryRunsQuery() {
  return queryOptions({
    queryKey: ["admin", "discovery-runs"],
    queryFn: async (): Promise<DiscoveryRunRecord[]> => {
      if (isFirebaseConfigured()) {
        try {
          const runs = await getDiscoveryRunsFromRtdb();
          if (runs.length > 0) {
            return runs;
          }
        } catch (err) {
          console.warn("[RealtimeDB] Discovery runs note:", err);
        }
      }
      return [
        {
          id: "run-1",
          started_at: new Date(Date.now() - 3600000 * 24).toISOString(),
          completed_at: new Date(Date.now() - 3600000 * 23.9).toISOString(),
          source: "Open Web Discovery",
          items_found: 18,
          items_inserted: 6,
        },
      ];
    },
  });
}

export function postQuery(id: string) {
  return queryOptions({
    queryKey: ["post", id],
    queryFn: async (): Promise<PostWithAuthor | null> => {
      if (isFirebaseConfigured()) {
        try {
          const post = await getPost(id);
          if (post) {
            return await attachAuthor(post);
          }
        } catch (err) {
          console.warn("[RealtimeDB] Post query fallback:", err);
        }
      }

      const match = localPosts.find((p) => p.id === id);
      if (match) return await attachAuthor(match);
      return null;
    },
  });
}

export function profileQuery(username: string) {
  return queryOptions({
    queryKey: ["profile", username],
    queryFn: async (): Promise<Profile | null> => {
      // New Xora accounts are stored in Supabase. Read that public profile first;
      // fall back to Firebase for legacy accounts while migration remains gradual.
      try {
        const response = await fetch(`/api/profile?username=${encodeURIComponent(username)}`, {
          credentials: "same-origin",
          cache: "no-store",
        });
        const result = (await response.json().catch(() => null)) as {
          ok?: boolean;
          profile?: Profile;
          error?: string;
        } | null;
        if (response.ok && result?.ok && result.profile) {
          try {
            const countResponse = await fetch(
              `/api/subscriptions?creatorId=${encodeURIComponent(result.profile.id)}`,
              {
                credentials: "same-origin",
                cache: "no-store",
              },
            );
            const countResult = (await countResponse.json()) as {
              ok?: boolean;
              subscriberCount?: number;
            };
            if (countResponse.ok && countResult.ok) {
              return { ...result.profile, subscriber_count: countResult.subscriberCount ?? 0 };
            }
          } catch (countError) {
            console.warn("[Supabase] Subscriber count note:", countError);
          }
          return result.profile;
        }
      } catch (err) {
        console.warn("[Supabase] Profile query note:", err);
      }

      if (isFirebaseConfigured()) {
        try {
          const profile = await getProfileByUsername(username);
          if (profile) {
            try {
              const response = await fetch(
                `/api/subscriptions?creatorId=${encodeURIComponent(profile.id)}`,
                {
                  credentials: "same-origin",
                  cache: "no-store",
                },
              );
              const result = (await response.json()) as { ok?: boolean; subscriberCount?: number };
              if (response.ok && result.ok)
                return { ...profile, subscriber_count: result.subscriberCount ?? 0 };
            } catch (countError) {
              console.warn("[Supabase] Subscriber count note:", countError);
            }
            return profile;
          }
        } catch (err) {
          console.warn("[RealtimeDB] Profile query note:", err);
        }
      }

      const match = localProfiles.find((p) => p.username.toLowerCase() === username.toLowerCase());
      return match ?? null;
    },
  });
}

export function profilePostsQuery(userId: string | undefined) {
  return queryOptions({
    queryKey: ["profile-posts", userId],
    enabled: Boolean(userId),
    queryFn: async (): Promise<PostWithAuthor[]> => {
      if (isFirebaseConfigured() && userId) {
        try {
          const all = await getAllPosts();
          if (all.length > 0) {
            return await Promise.all(
              all
                .filter((p) => p.author_id === userId && p.status === "published")
                .map(attachAuthor),
            );
          }
        } catch (err) {
          console.warn("[RealtimeDB] Profile posts query note:", err);
        }
      }
      return await Promise.all(
        localPosts
          .filter((p) => p.author_id === userId && p.status === "published")
          .map(attachAuthor),
      );
    },
  });
}

export type CommentWithAuthor = CommentRecord & {
  author: Pick<Profile, "id" | "username" | "display_name" | "avatar_url"> | null;
};

export function commentsQuery(postId: string) {
  return queryOptions({
    queryKey: ["comments", postId],
    queryFn: async (): Promise<CommentWithAuthor[]> => {
      if (isFirebaseConfigured()) {
        try {
          const comments = await getCommentsForPost(postId);
          if (comments.length > 0) {
            return comments.map((c) => {
              const author = localProfiles.find((p) => p.id === c.author_id);
              return {
                ...c,
                author: author
                  ? {
                      id: author.id,
                      username: author.username,
                      display_name: author.display_name,
                      avatar_url: author.avatar_url,
                    }
                  : {
                      id: c.author_id,
                      username: "viewer",
                      display_name: "Viewer",
                      avatar_url: null,
                    },
              };
            });
          }
        } catch (err) {
          console.warn("[RealtimeDB] Comments query fallback:", err);
        }
      }
      return localComments.filter((c) => c.post_id === postId);
    },
  });
}

export function myLikesQuery(userId: string | null | undefined) {
  return queryOptions({
    queryKey: ["my-likes", userId],
    enabled: Boolean(userId),
    queryFn: async (): Promise<string[]> => {
      if (!userId) return [];
      if (isFirebaseConfigured()) {
        try {
          // Firebase is authoritative. An empty Firebase result means the user
          // has no persisted likes; do not resurrect stale local preview likes.
          return await getUserLikedPosts(userId);
        } catch (err) {
          console.warn("[RealtimeDB] Likes query fallback:", err);
        }
      }
      const userPrefix = `${userId}:`;
      const likedPostIds: string[] = [];
      localLikes.forEach((entry) => {
        const [pId, uId] = entry.split(":");
        if (uId === userId || entry.startsWith(userPrefix)) {
          likedPostIds.push(pId);
        }
      });
      return likedPostIds;
    },
  });
}

async function fetchSupabaseSubscriptions(): Promise<string[]> {
  const response = await fetch("/api/subscriptions", {
    credentials: "same-origin",
    cache: "no-store",
  });
  const result = (await response.json().catch(() => null)) as {
    ok?: boolean;
    subscriptions?: string[];
    error?: string;
  } | null;
  if (!response.ok || !result?.ok) {
    throw new Error(result?.error || "Could not load subscriptions.");
  }
  return Array.isArray(result.subscriptions) ? result.subscriptions : [];
}

export function mySubscriptionsQuery(userId: string | null | undefined) {
  return queryOptions({
    queryKey: ["my-subscriptions", userId],
    enabled: Boolean(userId),
    queryFn: async (): Promise<string[]> => {
      if (!userId) return [];
      return fetchSupabaseSubscriptions();
    },
  });
}

export async function toggleSubscription(targetId: string, userId: string, subscribed: boolean) {
  if (!userId || !targetId || userId === targetId) throw new Error("Invalid subscription");
  const response = await fetch("/api/subscriptions", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ creatorId: targetId, action: subscribed ? "unsubscribe" : "subscribe" }),
  });
  const result = (await response.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
  } | null;
  if (!response.ok || !result?.ok) {
    throw new Error(result?.error || "Could not update subscription.");
  }
}

export async function recordPostView(postId: string, userId?: string | null) {
  if (!isFirebaseConfigured() || !userId || !postId) return false;
  try {
    return await recordPostViewRtdb(postId, userId);
  } catch (err) {
    console.warn("[RealtimeDB] Record view note:", err);
    return false;
  }
}

export async function recordPostShare(postId: string) {
  if (!isFirebaseConfigured() || !postId) return;
  try {
    await incrementPostShareRtdb(postId);
  } catch (err) {
    console.warn("[RealtimeDB] Record share note:", err);
  }
}

export type NotificationRow = NotificationRecord & {
  actor: Pick<Profile, "id" | "username" | "display_name" | "avatar_url"> | null;
};

export function notificationsQuery(userId: string | null | undefined) {
  return queryOptions({
    queryKey: ["notifications", userId],
    enabled: Boolean(userId),
    queryFn: async (): Promise<NotificationRow[]> => {
      if (!userId) return [];

      // Golden Goose click IDs are read from the same D1 click ledger that
      // mints them. This avoids losing the visitor alert when an RTDB write
      // is unavailable or its server credentials are misconfigured.
      const viewingNotificationsPage =
        typeof window !== "undefined" && window.location.pathname === "/notifications";
      let persistedNotifications: NotificationRow[] = [];
      try {
        const response = await fetch("/api/gg/notifications", {
          credentials: "same-origin",
          cache: "no-store",
        });
        if (response.ok) {
          const result = (await response.json()) as {
            ok?: boolean;
            notifications?: NotificationRecord[];
          };
          if (result.ok && Array.isArray(result.notifications)) {
            persistedNotifications = result.notifications
              .filter((notification) => notification.user_id === userId)
              .map((notification) => ({
                ...notification,
                read: viewingNotificationsPage ? true : notification.read,
                actor: null,
              }));
          }
        } else if (response.status !== 401) {
          console.warn("[GoldenGoose] Could not load click ID notifications:", response.status);
        }
      } catch (err) {
        console.warn("[GoldenGoose] Click ID notification query note:", err);
      }

      let regularNotifications: NotificationRow[] = [];
      if (isFirebaseConfigured()) {
        try {
          const notifs = await getNotificationsForUser(userId);
          regularNotifications = notifs.map((n) => {
            const actor =
              n.actor_id === "xora_support_admin"
                ? {
                    id: "xora_support_admin",
                    username: "xora_support",
                    display_name: "Xora Support Team",
                    avatar_url: null,
                  }
                : localProfiles.find((p) => p.id === n.actor_id);
            return {
              ...n,
              actor: actor
                ? {
                    id: actor.id,
                    username: actor.username,
                    display_name: actor.display_name,
                    avatar_url: actor.avatar_url,
                  }
                : null,
            };
          });
        } catch (err) {
          console.warn("[RealtimeDB] Notifications query note:", err);
        }
      }

      const localFallback = regularNotifications.length || persistedNotifications.length
        ? []
        : localNotifications.filter((n) => n.user_id === userId || n.user_id === "demo-user");
      const unique = new Map<string, NotificationRow>();
      for (const notification of [...regularNotifications, ...persistedNotifications, ...localFallback]) {
        unique.set(notification.id, notification);
      }
      return [...unique.values()].sort(
        (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      );
    },
  });
}

export function searchQuery(term: string) {
  return queryOptions({
    queryKey: ["search", term],
    enabled: term.trim().length > 1,
    queryFn: async () => {
      const q = term.trim().toLowerCase();
      let postList: PostRecord[] = localPosts;

      if (isFirebaseConfigured()) {
        try {
          postList = await getAllPosts();
        } catch (err) {
          console.warn("[RealtimeDB] Search query error:", err);
        }
      }

      // Execute live smart multi-provider search (YouTube, Vimeo, Dailymotion, NOAA)
      // specifically targeting full movies >= 40 minutes (2400s) to 1hr+
      try {
        const { searchAllProvidersWithStatus } = await import("@/integrations/providers");
        const liveRes = await searchAllProvidersWithStatus({
          query: term,
          limit: 8,
          minDurationSeconds: 2400, // strictly 40 minutes upwards
          feed: "home",
          autoPublishTrusted: true,
        });

        if (liveRes.candidates.length > 0) {
          const livePosts: PostRecord[] = liveRes.candidates
            .filter((c) => {
              // Nothing less than 40 minutes (2400s)
              if (typeof c.durationSeconds === "number" && c.durationSeconds < 2400) return false;
              return true;
            })
            .map((c) => ({
              id: c.id,
              author_id: null,
              title: c.title,
              caption: c.description || c.title,
              kind: "video" as const,
              feed: "home" as const,
              status: "published" as const,
              approval_status: "approved" as const,
              media_path: null,
              poster_path: c.thumbnailUrl || null,
              stream_url: c.embedUrl || c.watchUrl || null,
              duration_seconds: c.durationSeconds || 2400,
              featured: false,
              recommendation_score: 0,
              source: c.provider,
              created_at: c.publishedAt || new Date().toISOString(),
            }));

          const existingIds = new Set(postList.map((p) => p.id));
          for (const lp of livePosts) {
            if (!existingIds.has(lp.id)) {
              postList.push(lp);
              existingIds.add(lp.id);
            }
          }
        }
      } catch (liveSearchErr) {
        console.warn("[Smart Search Engine] Live provider search warning:", liveSearchErr);
      }

      const people = localProfiles.filter(
        (p) =>
          p.username.toLowerCase().includes(q) ||
          (p.display_name && p.display_name.toLowerCase().includes(q)),
      );

      const posts = postList
        .filter((p) => {
          if (p.status !== "published") return false;
          // Duration constraint: Normal search strictly enforces movies that are 40 minutes (2400s) / 1 hour upwards, nothing less
          if (p.feed === "shorts") return false;
          if (typeof p.duration_seconds === "number" && p.duration_seconds < 2400) {
            return false;
          }
          return (
            (p.title && p.title.toLowerCase().includes(q)) ||
            (p.caption && p.caption.toLowerCase().includes(q)) ||
            (p.genre && p.genre.toLowerCase().includes(q))
          );
        })
        .slice(0, 30)
        .map(attachAuthor);

      return { people, posts: await Promise.all(posts) };
    },
  });
}

export async function toggleLike(postId: string, userId: string, liked: boolean) {
  // Xora uses its own Supabase-backed session, not Firebase Authentication.
  // Persist likes through the authenticated server route so Firebase RTDB rules
  // are enforced with the server service account rather than a missing Firebase token.
  const response = await fetch("/api/likes", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ postId, action: liked ? "unlike" : "like" }),
  });
  const result = (await response.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
  } | null;
  if (!response.ok || !result?.ok) {
    throw new Error(result?.error || "Could not update your like.");
  }

  const key = `${postId}:${userId}`;
  if (liked) {
    localLikes.delete(key);
    trackEvent({ type: "skip", postId, userId });
  } else {
    localLikes.add(key);
    trackEvent({ type: "like", postId, userId });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("xora:engagement-updated"));
    }
  }
}

export async function deletePost(postId: string, feed: FeedType = "home") {
  localPosts = localPosts.filter((p) => p.id !== postId);

  // Creator Shorts have a dedicated deletion path because the Short also owns
  // a Cloudinary media object. Do not report success from the generic post
  // delete path while leaving the stored video behind.
  if (feed === "shorts") {
    const post = await getPost(postId).catch(() => null);
    const creatorId = post?.source === "creator" ? post.author_id : null;
    if (creatorId) {
      const response = await fetch("/api/commerce/creator/short", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creatorId, postId }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.ok) {
        throw new Error(body?.error || "Creator Short deletion failed.");
      }
      return;
    }
  }

  if (isFirebaseConfigured()) {
    try {
      await deletePostRecord(postId, feed);
    } catch (err) {
      // Do not swallow remote deletion failures: the UI must not say
      // "deleted" when Firebase still contains the post.
      throw err instanceof Error ? err : new Error("Remote post deletion failed.");
    }
  }
}

export async function toggleFollow(targetId: string, userId: string, following: boolean) {
  const key = `${userId}:${targetId}`;
  if (following) {
    localFollows.delete(key);
  } else {
    localFollows.add(key);
    trackEvent({ type: "follow", authorId: targetId, userId });
    // Record engagement action to backend
    fetch("/api/engagement/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId, type: "follow", targetId }),
    })
      .then(() => {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("xora:engagement-updated"));
        }
      })
      .catch(() => {});
  }

  if (isFirebaseConfigured()) {
    try {
      await toggleFollowRtdb(userId, targetId, following);
    } catch (err) {
      console.warn("[RealtimeDB] Toggle follow note:", err);
    }
  }
}

export function markNotInterestedAction(
  postId: string,
  genre?: string | null,
  userId?: string | null,
) {
  trackEvent({ type: "not_interested", postId, genre, userId });
}

export function hideCreatorAction(postId: string, authorId: string, userId?: string | null) {
  trackEvent({ type: "hide", postId, authorId, userId });
}

export function adminStatsQuery() {
  return queryOptions({
    queryKey: ["admin", "stats"],
    queryFn: async () => {
      let registeredUsersCount = 0;
      const totalPosts = localPosts.length;
      const totalComments = localComments.length;

      if (isFirebaseConfigured()) {
        try {
          const profiles = await getAllRegisteredProfiles();
          registeredUsersCount = profiles ? profiles.length : 0;
        } catch {
          registeredUsersCount = 0;
        }
      } else {
        registeredUsersCount = localProfiles.length;
      }

      return {
        users: registeredUsersCount,
        posts: totalPosts,
        comments: totalComments,
        flagged: 0,
      };
    },
  });
}

export function adminRegisteredUsersQuery() {
  return queryOptions({
    queryKey: ["admin", "registered-users-list"],
    queryFn: async (): Promise<ProfileRecord[]> => {
      if (isFirebaseConfigured()) {
        try {
          const profiles = await getAllRegisteredProfiles();
          return profiles || [];
        } catch {
          return [];
        }
      }
      return localProfiles.filter((p) => Boolean(p.email || p.username));
    },
  });
}

export function adminPostsQuery() {
  return queryOptions({
    queryKey: ["admin", "posts"],
    queryFn: async (): Promise<PostWithAuthor[]> => {
      if (isFirebaseConfigured()) {
        try {
          const posts = await getAllPosts();
          if (posts.length > 0) return await Promise.all(posts.map(attachAuthor));
        } catch (err) {
          console.warn("[RealtimeDB] Admin posts query note:", err);
        }
      }
      return localPosts;
    },
  });
}

export function addLocalComment(comment: { postId: string; authorId: string; body: string }) {
  const newComment: CommentWithAuthor = {
    id: `c-${Date.now()}`,
    post_id: comment.postId,
    author_id: comment.authorId,
    body: comment.body,
    created_at: new Date().toISOString(),
    author: {
      id: comment.authorId,
      username: "you",
      display_name: "You",
      avatar_url: null,
    },
  };
  localComments = [newComment, ...localComments];
  trackEvent({
    type: "comment",
    postId: comment.postId,
    authorId: comment.authorId,
    userId: comment.authorId,
  });

  if (isFirebaseConfigured()) {
    addCommentToPost(newComment).catch((err) =>
      console.warn("[RealtimeDB] Add comment note:", err),
    );
  }

  return newComment;
}

export function deleteLocalComment(id: string, postId?: string) {
  const comment = localComments.find((c) => c.id === id);
  localComments = localComments.filter((c) => c.id !== id);

  if (isFirebaseConfigured()) {
    const targetPostId = postId || comment?.post_id;
    if (targetPostId) {
      removeCommentFromPost(targetPostId, id).catch((err) =>
        console.warn("[RealtimeDB] Delete comment note:", err),
      );
    }
  }
}

export function addLocalPost(post: Omit<PostRecord, "id" | "created_at">): string {
  const id = `horror-${Date.now()}`;
  const record: PostWithAuthor = {
    ...post,
    id,
    created_at: new Date().toISOString(),
    stream_url:
      post.stream_url || (post.media_path ? resolveMediaUrl("videos", post.media_path) : null),
    featured: post.featured ?? false,
    recommendation_score: post.recommendation_score ?? 90,
    source: post.source || "creator",
    author: {
      id: post.author_id || "creator",
      username: "creator",
      display_name: "Creator",
      avatar_url: null,
      location: null,
    },
  };
  localPosts = [record, ...localPosts];

  if (isFirebaseConfigured()) {
    setPostRecord(record).catch((err) => console.warn("[RealtimeDB] Add post note:", err));
  }

  return id;
}

export function updateLocalPostStatus(id: string, status: "published" | "removed") {
  localPosts = localPosts.map((p) => (p.id === id ? { ...p, status } : p));
  if (isFirebaseConfigured()) {
    getPost(id)
      .then((p) => {
        if (p) {
          return setPostRecord({ ...p, status });
        }
      })
      .catch((err) => console.warn("[RealtimeDB] Update post status note:", err));
  }
}

export async function markNotificationsAsRead(userId: string, notificationIds: string[] = []) {
  localNotifications = localNotifications.map((n) =>
    n.user_id === userId ? { ...n, read: true } : n,
  );
  const ggIds = notificationIds.filter((id) => id.startsWith("notif_gg_"));
  if (ggIds.length) {
    const response = await fetch("/api/gg/notifications", {
      method: "PATCH", credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: ggIds }),
    });
    const result = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
    if (!response.ok || !result?.ok) throw new Error(result?.error || "Could not mark Golden Goose notifications as read.");
  }
  if (isFirebaseConfigured()) await markNotificationsReadRtdb(userId);
}

export async function deleteNotification(notificationId: string, userId: string) {
  if (notificationId.startsWith("notif_gg_")) {
    const response = await fetch("/api/gg/notifications", {
      method: "DELETE", credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: notificationId }),
    });
    const result = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
    if (!response.ok || !result?.ok) throw new Error(result?.error || "Could not delete this Golden Goose notification.");
    return;
  }
  await removeNotificationForUser(userId, notificationId);
}
