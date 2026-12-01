import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";

const GOLDEN_GOOSE_LOADER =
  "https://lzygaeg.pro/bc/1f93070699527f40.js?force_https=1";

export const Route = createFileRoute("/__internal/gg-campaign-probe")({
  head: () => ({
    meta: [
      { title: "XoraTV internal campaign inspection" },
      { name: "robots", content: "noindex, nofollow, noarchive" },
    ],
  }),
  component: GoldenGooseCampaignProbe,
});

function GoldenGooseCampaignProbe() {
  const [status, setStatus] = useState("Preparing campaign loader…");

  useEffect(() => {
    const script = document.createElement("script");
    script.src = GOLDEN_GOOSE_LOADER;
    script.async = true;
    script.onload = () => setStatus("Golden Goose loader loaded; inspecting its follow-up request.");
    script.onerror = () => setStatus("Golden Goose loader request failed; inspect browser network capture.");
    document.head.appendChild(script);

    return () => {
      script.remove();
    };
  }, []);

  return (
    <main
      data-gg-campaign-probe="temporary"
      style={{
        minHeight: "100vh",
        padding: "24px",
        background: "#faf6ef",
        color: "#35251f",
        fontFamily: "system-ui, sans-serif",
      }}
    >
      <h1 style={{ fontSize: "20px", fontWeight: 700 }}>Temporary campaign inspection</h1>
      <p id="gg-probe-status" role="status">{status}</p>
      <p style={{ fontSize: "13px", opacity: 0.7 }}>
        Internal, unlinked diagnostic page. No campaign conversion is triggered intentionally.
      </p>
    </main>
  );
}
