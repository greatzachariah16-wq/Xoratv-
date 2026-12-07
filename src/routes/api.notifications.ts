import { createFileRoute } from "@tanstack/react-router";

const json = (body: unknown) => Response.json(body, {
  status: 410, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});

// User notifications live in Firebase RTDB or the Golden Goose D1 ledger.
// Supabase is reserved for the administrator support inbox.
export const Route = createFileRoute("/api/notifications")({
  server: {
    handlers: {
      GET: async () => json({ ok: false, error: "User notifications are not served from Supabase." }),
      PATCH: async () => json({ ok: false, error: "User notifications are not served from Supabase." }),
      DELETE: async () => json({ ok: false, error: "User notifications are not served from Supabase." }),
    },
  },
});
