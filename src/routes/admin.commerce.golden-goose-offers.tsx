import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Copy, Link2, Plus, RefreshCw, RotateCcw, Trash2, Power } from "lucide-react";
import { AdminProtectedLayout } from "@/components/admin/AdminProtectedLayout";
import { commerceFetch } from "@/lib/commerce";
import { GoldenGooseCallbackInspector } from "@/components/xora/GoldenGooseCallbackInspector";

export const Route = createFileRoute("/admin/commerce/golden-goose-offers")({
  component: GoldenGooseOffersAdmin,
});

type Offer = {
  offerKey: string;
  title: string;
  campaignCode: string;
  active: boolean;
  deletedAt: string | null;
  createdAt: string;
};

const POSTBACK_URL =
  "https://app.xoratv.workers.dev/api/webhooks/goldengoose?event_id={event_id}&event={event}&p1={p1}&p2={p2}&profit={profit}";

function GoldenGooseOffersAdmin() {
  const [offerKey, setOfferKey] = useState("");
  const [title, setTitle] = useState("");
  const [campaignCode, setCampaignCode] = useState("1f93070699527f40");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const query = useQuery({
    queryKey: ["golden-goose", "admin-offers"],
    queryFn: () => commerceFetch<{ ok: true; offers: Offer[] }>("/api/gg/admin/offers"),
  });
  const offers = query.data?.offers || [];
  async function createOffer() {
    setBusy("create");
    setMessage("");
    try {
      await commerceFetch("/api/gg/admin/offers", {
        method: "POST",
        body: JSON.stringify({ offerKey, title, campaignCode, active: true }),
      });
      setOfferKey("");
      setTitle("");
      setMessage("Golden Goose offer saved and made available to creators.");
      await query.refetch();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save this offer.");
    } finally {
      setBusy("");
    }
  }

  async function setOfferActive(offer: Offer, active: boolean) {
    setBus...[truncated]