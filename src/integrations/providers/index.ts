import type {
  ProviderCandidate,
  ProviderSearchParams,
  ProviderType,
  ProviderExecutionStatus,
  MultiProviderSearchResult,
} from "./types";
import { searchYouTubeWithStatus } from "./youtube";
import { searchNoaaWithStatus } from "./noaa";
import { searchVimeoWithStatus } from "./vimeo";
import { setPostRecord, setProfile, getProfile, pathSafe } from "@/integrations/firebase/rtdb";
import { ref, set, get, remove } from "firebase/database";
import { rtdb } from "@/integrations/firebase/config";
import type { FeedType, PostRecord } from "@/integrations/firebase/types";

export * from "./types";
export * from "./embed";
export { searchYouTube, searchYouTubeWithStatus } from "./youtube";
export { searchNoaa, searchNoaaWithStatus } from "./noaa";

export interface MultiProviderSearchParams extends ProviderSearchParams {
  providers?: ProviderType[];
  autoPublishTrusted?: boolean;
}

/**
 * Searches across selected providers concurrently and returns granular status per provider.
 */
export async function searchAllProvidersWithStatus(
  params: MultiProviderSearchParams,
): Promise<MultiProviderSearchResult> {
  const selected = params.providers || ["noaa", "youtube"];
  const statuses: ProviderExecutionStatus[] = [];
  const candidates: ProviderCandidate[] = [];

  const tasks: Array<Promise<void>> = [];

  if (selected.includes("noaa")) {
    tasks.push(
      searchNoaaWithStatus(params).then((res) => {
        statuses.push({
          provider: "noaa",
          ok: res.ok,
          count: res.count,
          error: res.error,
        });
        if (res.candidates.length) {
          candidates.push(...res.candidates);
        }
      }),
    );
  }

  if (selected.includes("youtube")) {
    tasks.push(
      searchYouTubeWithStatus(params).then((res) => {
        statuses.push({
          provider: "youtube",
          ok: res.ok,
          count: res.count,
          error: res.error,
        });
        if (res.candidates.length) {
          candidates...[truncated]