import { createFileRoute } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Banknote,
  CheckCircle2,
  Clock3,
  Eye,
  EyeOff,
  Loader2,
  ShieldCheck,
  Wallet,
  X,
} from "lucide-react";
import { AppShell } from "@/components/xora/AppShell";
import { useAuth } from "@/hooks/useAuth";

export const Route = createFileRoute("/wallet")({ component: WalletPage });

type SurveyTransaction = {
  id: string;
  type: string;
  status: string;
  amount: number;
  description?: string;
  createdAt?: string;
  reference?: string;
};
type SurveyPayout = {
  id: string;
  amount: number;
  status: string;
  createdAt?: string;
  payoutDetails?: { accountName?: string; accountNumber?: string; bankName?: string };
};
type SurveyWalletResponse = {
  ok: true;
  wallet: {
    balance: number;
    lifetimeEarned: number;
    currency: "NGN";
    transactions: SurveyTransaction[];
  };
  config: { rewardPerSurvey: number; minimumPayout: number; payoutsEnabled: boolean };
  payouts: SurveyPayout[];
};

const BANKS = [
  "Access Bank",
  "ALAT by Wema",
  "Citibank Nigeria",
  "Ecobank Nigeria",
  "FCMB",
  "Fidelity Bank",
  "First Bank of Nigeria",
  "Globus Bank",
  "GTBank",
  "Jaiz Bank",
  "Keystone Bank",
  "Kuda",
  "Moniepoint",
  "OPay",
  "PalmPay",
  "Polaris Bank",
  "PremiumTrust Bank",
  "Providus Bank",
  "Stanbic IBTC",
  "Sterling Bank",
  "UBA",
  "Union Bank",
  "Unity Bank",
  "Wema Bank",
  "Zenith Bank",
];

function money(value: number) {
  return `₦${Number(value || 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
}
function readableStatus(status: string) {
  const labels: Record<string, string> = {
    successful: "Approved",
    approved: "Approved",
    pending: "Pending provider confirmation",
    under_review: "Under review",
    requested: "Request received",
    on_hold: "On hold",
    paid: "Paid",
    rejected: "Rejected",
    reserved: "Reserved...[truncated]