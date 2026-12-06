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
    id: "indie-fear",...[truncated]