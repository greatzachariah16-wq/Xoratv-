import crypto from "node:crypto";
import { queryRtdb, getLocalStore } from "./xseries-service-account";
import { debitWallet, creditWallet, getWallet } from "./wallet-service";
import {
  calculateDataPurchaseQuote,
  getCpaWallet,
  redeemCpaPoints,
  refundCpaPoints,
} from "./offerwall-service";
import { deleteXoraContent, getXoraContent, upsertXoraContent } from "./content-repository";
import { deleteCloudinaryVideo } from "./content-media-controller";

const MELE_BASE = "https://meledata.ng/api/v1/developer";

export type MelePlan = {
  plan_id: number;
  plan_code: string;
  network: "MTN" | "GLO" | "AIRTEL" | "9MOBILE";
  plan_name: string;
  data_size: string;
  validity: string;
  price: number;
};

export type CreatorProfile = {
  id: string;
  userId: string;
  displayName: string;
  username: string;
  status: "pending" | "active" | "suspended";
  createdAt: string;
  updatedAt: string;
  featuredImageUrl?: string | null;
  channelBio?: string | null;
  featuredTitle?: string | null;
  featuredDescription?: string | null;
  showCourses?: boolean;
  showCommunity?: boolean;
};

export type CourseLesson = {
  title: string;
  videoUrl: string;
  videoPublicId?: string | null;
  order: number;
};

export type Course = {
  id: string;
  creatorId: string;
  title: string;
  description: string;
  price: number;
  thumbnailUrl?: string | null;
  videoUrl?: string | null;
  lessons?: CourseLesson[];
  contentPostId?: string | null;
  contentLockEnabled: boolean;
  contentLockCampaignId?: string | null;
  unlockPoints?: number | null;
  category?: string | null;
  level?: string | null;
  creatorDisplayName?: string | null;
  creatorUsername?: string | null;
  status: "draft" | "published" | "archived";
  createdAt: string;
  updatedAt: string;
};

function id(prefix: string) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(5).toString("hex")}`;
}

function apiKey() {
  return process.env.MELE_DATA_API_KEY?.trim() || "";
}

async function meleFetch(path...[truncated]