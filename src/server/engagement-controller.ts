import crypto from "node:crypto";
import { queryRtdb } from "./xseries-service-account";
import { FraudGuard } from "@/lib/fraud-guard";
import type { EnforcementTier } from "@/lib/fraud-guard/enforcement-rules";
import type {
  WatchHeartbeatPayload,
  WatchHeartbeatValidationResult,
  RiskLevel,
  DecisionAction,
} from "@/lib/fraud-guard/types";

export interface EventRuleConfig {
  enabled: boolean;
  weight: number;
  minThreshold: number;
  maxContribution: number;
  fraudSensitivity: number; // 0 to 100
}

export interface EngagementRules {
  enabled: boolean;
  requiredWatchTimeMinutes: number; // e.g., 60 minutes
  rewardPeriodDays: number; // e.g., 7 days
  heartbeatIntervalSeconds: number; // e.g., 10 seconds
  minTrustScoreForReward: number; // e.g., 65
  events: {
    watch_complete: EventRuleConfig;
    like: EventRuleConfig;
    comment: EventRuleConfig;
    share: EventRuleConfig;
    follow: EventRuleConfig;
  };
}

export interface UserEngagementPeriod {
  periodId: string;
  userId: string;
  startedAt: string;
  expiresAt: string;
  verifiedWatchTimeSeconds: number;
  likeCount: number;
  commentCount: number;
  shareCount: number;
  followCount: number;
  claimCount: number;
  status: "active" | "archived";
}

export interface EngagementAuditLog {
  logId: string;
  userId: string;
  sessionId?: string;
  eventType:
    | "session_start"
    | "heartbeat_success"
    | "heartbeat_rejected"
    | "period_rotated"
    | "manual_reset"
    | "security_flag";
  timestamp: string;
  details: string;
  meta?: Record<string, unknown>;
}

export interface EngagementAlert {
  alertId: string;
  userId: string;
  sessionId?: string;
  clientIp: string;
  deviceFingerprintId: string;
  trustScore: number;
  riskLevel: RiskLevel;
  type: string;
  reason: string;
  detectedAt: string;
  status: "pending" | "resolved_safe" | "resolved_restricted";
  resolutionNotes?: string;
  resolvedAt?: string;
}

// pristine default rules if none exists in database
expor...[truncated]