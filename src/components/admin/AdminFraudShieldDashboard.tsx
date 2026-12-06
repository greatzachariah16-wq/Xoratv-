import { useEffect, useState } from "react";
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Eye,
  Filter,
  Flame,
  Layers,
  Play,
  Radio,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  UserX,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import {
  CombinedAnalyticsEngine,
  CombinedFraudReporter,
  FraudReporter,
  FRAUD_GUARD_CONFIG,
  getRecentEnforcementDecisions,
  resolveEnforcementDecision,
  determineEnforcementAction,
  rtdbSet,
  type EnforcementDecision,
  type EnforcementTier,
  type UnifiedAnalyticsOverview,
  type UnifiedFraudReport,
  type UnifiedSessionInput,
} from "@/lib/fraud-guard";
import { Button } from "@/components/ui/button";
import { getAdminAuthHeaders } from "@/hooks/useAdminAuth";

interface FlaggedDeviceSummary {
  deviceId: string;
  totalDistinctAccounts: number;
  isFlagged: boolean;
  lastSeenAt: string;
  lastAccountId: string;
}

export function AdminFraudShieldDashboard() {
  const [activeTab, setActiveTab] = useState<"decisions" | "devices" | "multi_user">("decisions");
  const [tierFilter, setTierFilter] = useState<number | "all" | "escalated">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [analytics, setAnalytics] = useState<UnifiedAnalyticsOverview | null>(null);
  const [decisions, setDecisions] = useState<EnforcementDecision[]>([]);
  const [flaggedDevices, setFlaggedDevices] = useState<FlaggedDeviceSummary[]>([]);
  const [selectedDecision, setSelectedDecision] = useState<EnforcementDecision | null>(null);

  // Account Devices Sharing Telemetry states
  interface AccountDeviceRecord {
    userId: string;
    email: string | null;
    devices: Array<{ deviceId: string; lastSeenAt: string }>;
    deviceCount: number;
    isRestricted: boolean;
    restrictionReason?: str...[truncated]