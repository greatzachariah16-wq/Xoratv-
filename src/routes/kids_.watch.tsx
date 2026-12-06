import { useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Film, Play } from "lucide-react";
import { AppShell } from "@/components/xora/AppShell";
import { Button } from "@/components/ui/button";
import { NativeVideoPlayer } from "@/components/xora/VideoPlayer";

type WatchSearch = {
  id?: string;
  provider?: string;
  title?: string;
  year?: string;
  description?: string;
  ageLabel?: string;
  format?: string;
  episodes?: string;
  posterUrl?: string;
  streamUrl?: string;
};

export const Route = createFileRoute("/kids_/watch")({
  validateSearch: (search: Record<string, unknown>): WatchSearch => ({
    id: typeof search.id === "string" ? search.id : undefined,
    provider: typeof search.provider === "string" ? search.provider : undefined,
    title: typeof search.title === "string" ? search.title : undefined,
    year: typeof search.year === "string" ? search.year : undefined,
    description: typeof search.description === "string" ? search.description : undefined,
    ageLabel: typeof search.ageLabel === "string" ? search.ageLabel : undefined,
    format: typeof search.format === "string" ? search.format : undefined,
    episodes: typeof search.episodes === "string" ? search.episodes : undefined,
    posterUrl: typeof search.posterUrl === "string" ? search.posterUrl : undefined,
    streamUrl: typeof search.streamUrl === "string" ? search.streamUrl : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Watch cartoons — Xora Kids" },
      { name: "description", content: "Watch animated adventures on XoraTV Kids." },
    ],
  }),
  component: KidsCartoonWatchPage,
});

function isDirectMediaUrl(value?: string | null): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    const path = url.pathname.toLowerCase();
    return (
      url.protocol === "https:" &&
      [".m3u8", ".mp4", ".m4v", ".mov", ".mpd"].some((ext) => path.endsWith(ext))
    );
  } catc...[truncated]