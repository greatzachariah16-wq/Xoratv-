export type FeedType = "home" | "shorts" | "learn";

export interface MovieMetadata {
  id: string;
  title: string;
  year?: number | null;
  genre?: string | string[] | null;
  overview?: string | null;
  posterUrl?: string | null;
  streamUrl?: string | null;
  durationSeconds?: number | null;
  quality?: "4K" | "1080p" | "720p" | "HD" | "SD" | null;
  rating?: number | null;
  status: "published" | "draft" | "removed";
  approval_status: "approved" | "pending_review" | "rejected";
  created_at: string;
  source?: string | null;
}

export interface PostRecord {
  id: string;
  author_id: string | null;
  title: string | null;
  caption: string | null;
  kind: "video" | "text";
  feed: FeedType;
  status: "published" | "draft" | "removed";
  approval_status: "approved" | "pending_review" | "rejected";
  media_path: string | null;
  poster_path: string | null;
  stream_url?: string | null;
  duration_seconds: number | null;
  featured: boolean;
  recommendation_score: number;
  quality_score?: number | null;
  is_color?: boolean | null;
  rights_status?:
    "public_domain" | "creative_commons" | "uncertain" | "restricted" | "unknown" | null;
  source: string;
  created_at: string;
  discovered_at?: string | null;
  year?: number | null;
  genre?: string | null;
  view_count?: number;
  like_count?: number;
  comment_count?: number;
  share_count?: number;
  /** Backend-only Shorts playback verification state. Unverified Shorts are not public. */
  playability_status?: "playable" | "unplayable" | "unverified" | null;
  playability_checked_at?: string | null;
  playability_failure_count?: number | null;
  playability_error?: string | null;
  /** Optional creator-selected Special Prize promotion shown on this video. */
  special_prize_id?: string | null;
  special_prize_link_token?: string | null;
}

export interface ProfileRecord {
  id: string;
  username: string;
  email?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  display_name: st...[truncated]