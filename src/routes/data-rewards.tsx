import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  Clock3,
  Database,
  Gift,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import { AppShell } from "@/components/xora/AppShell";
import { useAuth } from "@/hooks/useAuth";
import { commerceFetch } from "@/lib/commerce";

export const Route = createFileRoute("/data-rewards")({ component: DataRewards });

type Network = "MTN" | "GLO" | "AIRTEL" | "9MOBILE";
type MelePlan = {
  plan_id: number;
  network: Network;
  plan_name: string;
  data_size: string;
  validity: string;
  price: number;
};
type RewardStatus = {
  status?: string;
  reference?: string;
  message?: string;
  rewardSize?: string;
  deliveredSize?: string;
  points?: number;
  providerStatus?: string;
};
type DataRewardSnapshot = {
  wallet: { points: number; pendingPoints?: number; lifetimeRedeemed?: number } | null;
  claim: RewardStatus | null;
  lastClaim: RewardStatus | null;
  cooldownUntil: string | null;
  cooldownRemainingMs: number;
  pending: boolean;
};
const REWARD_TIERS = [
  { size: "100 MB", points: 25, mb: 100 },
  { size: "110 MB", points: 30, mb: 110 },
  { size: "200 MB", points: 50, mb: 200 },
  { size: "300 MB", points: 75, mb: 300 },
  { size: "500 MB", points: 200, mb: 500 },
  { size: "1 GB", points: 350, mb: 1024 },
];
function planSizeMb(plan: MelePlan) {
  const match = `${plan.data_size} ${plan.plan_name}`
    .toLowerCase()
    .replace(/,/g, "")
    .match(/(\d+(?:\.\d+)?)\s*(gb|g|mb|m)\b/i);
  if (!match) return 0;
  const amount = Number(match[1]);
  return /^g/i.test(match[2]) ? amount * 1024 : amount;
}
function rewardTierForPlan(plan: MelePlan) {
  return REWARD_TIERS.find((tier) => planSizeMb(plan) === tier.mb) || null;
}

function DataRewards() {
  const { user } = useAuth();
  const [plans, setPlans] = useState<MelePlan[]>([]);
  const [network, setNetwork] = useState<Network>("MTN");
  co...[truncated]