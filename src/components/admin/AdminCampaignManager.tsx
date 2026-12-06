import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  BarChart3,
  Calendar,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  FileImage,
  HardDrive,
  ImageIcon,
  Layers,
  Link as LinkIcon,
  Megaphone,
  MousePointerClick,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  UploadCloud,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  Campaign,
  CampaignAnalytics,
  CampaignPlacement,
  CampaignStatus,
} from "@/lib/campaigns/types";
import { DeepShadowAdShell } from "@/components/ads/DeepShadowAdShell";
import { isCloudinaryConfigured, uploadToCloudinary } from "@/lib/cloudinary";
import { getAdminAuthHeaders } from "@/hooks/useAdminAuth";

const PLACEMENT_LABELS: Record<CampaignPlacement, string> = {
  all: "All Placements",
  reward_popup: "Reward Popup Modal",
  cinema_popup: "Cinema Popup",
  cinema_under_player: "Cinema (Under Video)",
  home_feed: "Home Feed",
  xseries_feed: "X Series Catalog",
  learn_feed: "Learn Feed",
  chat_banner: "Live Chat Banner",
};

const SAMPLE_PRESETS = [
  {
    name: "Cyberpunk Action",
    url: "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=800&auto=format&fit=crop&q=80",
  },
  {
    name: "Midnight Horror",
    url: "https://images.unsplash.com/photo-1509281373149-e957c6296406?w=800&auto=format&fit=crop&q=80",
  },
  {
    name: "Mobile Data / Telecom",
    url: "https://images.unsplash.com/photo-1557804506-669a67965ba0?w=800&auto=format&fit=crop&q=80",
  },
  {
    name: "Cinema Premiere",
    url: "https://images.unsplash.com/photo-1489599849927-2ee91cede3ba?w=800&auto=forma...[truncated]