import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState, type TouchEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  Check,
  Clapperboard,
  FileText,
  Info,
  Landmark,
  Loader2,
  Menu,
  PenLine,
  Plus,
  Radio,
  Settings2,
  Trash2,
  Upload,
  Users,
  ImagePlus,
  X,
  AlertTriangle,
  Copy,
  ExternalLink,
} from "lucide-react";
import { AppShell } from "@/components/xora/AppShell";
import { UserAvatar } from "@/components/xora/UserAvatar";
import { useAuth } from "@/hooks/useAuth";
import { commerceFetch, creatorDashboardQuery } from "@/lib/commerce";
import { profilePostsQuery } from "@/lib/api";
import { CourseCreatorForm } from "@/components/xora/CourseCreatorForm";
import {
  EditChannelSheet,
  type Channel,
  type ChannelUpdate,
} from "@/components/xora/EditChannelSheet";
import { ChannelHeader } from "@/components/xora/ChannelHeader";
import { ChannelTabs, type TabId } from "@/components/xora/ChannelTabs";
import { StudioSheet, type StudioTabId } from "@/components/xora/StudioSheet";
import { EmptyState } from "@/components/xora/EmptyState";
import { PayoutBankModal } from "@/components/xora/PayoutBankModal";
import {
  HowItWorks,
  InviteLinkCard,
  ReferralList,
  ReferralStats,
  type ReferralMember,
} from "@/components/xora/CreatorReferral";
import { GoldenGoosePanel } from "@/components/xora/GoldenGoosePanel";

export const Route = createFileRoute("/creator-studio")({ component: ChannelPage });

type Section =
  | TabId
  | "videos"
  | "manage"
  | "analytics"
  | "earnings"
  | "referrals"
  | "payout"
  | "customize"
  | "promotions";

function ChannelPage() {
  const { user, profile } = useAuth();
  const [section, setSection] = useState<Section>(() =>
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("createCourse") === "1"
      ? "manage"
      : "shorts",
  );
  const [showCourseCreator, setShowCourseCre...[truncated]