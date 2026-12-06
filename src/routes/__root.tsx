import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { notifyNativeShellReady } from "../lib/native-startup";
import { AuthProvider } from "@/hooks/useAuth";
import { Toaster } from "@/components/ui/sonner";
import { LargeBannerPopupAd } from "@/components/ads/LargeBannerPopupAd";
import { HilltopInPagePushAd } from "@/components/ads/HilltopInPagePushAd";

const PREVIEW_NO_ADS = import.meta.env.VITE_PREVIEW_NO_ADS === "true";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="font-display text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: { error: unknown; reset: () => void }) {
  const routeError = error instanceof Error ? error : new Error(String(error));
  console.error(routeError);
  const router = useRouter();
  useEffect(() => {
    // Report the route error, but do not automatically invalidate/reset the
    // entire router for generic cross-origin script errors from ad providers.
    reportLovableError(routeError, { boundary: "tanstack_root_error_component" });

    // The editor-only Lovable reporter is not present in production. Capture
    // XSports route-boundary failures in Render logs so Android WebView errors
    // can be diagnosed without changing the player or page presentation.
    if (window.location.pathname === "/xsports" || window.location.pathname === "/create") {
      const diagnostic = {
        route: window.location.pathname,
        name: routeError.name,
        message: routeError.message,
        stack: routeError.stack,
        userAgent: navigator.userAgent,
      };
      void fetch("/api/client-error", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(diagnostic),
        credentials: "same-origin",
        keepalive: true,
      }).catch(() => {
        // Diagnostics must never interfere with rendering or recovery.
      });
    }
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-full border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { title: "Xora" },
      {
        name: "description",
        content:
          "XoraTV is a social entertainment platform for creators, short videos, movies, live TV, sports, kids and learning.",
      },
      { property: "og:title", content: "Xora" },
      {
        property: "og:description",
        content:
          "XoraTV is a social entertainment platform for creators, short videos, movies, live TV, sports, kids and learning.",
      },
      { name: "theme-color", content: "#faf6ef" },
      { name: "author", content: "Xora" },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: "Xora" },
      { name: "twitter:card", content: "summary_large_image" },
      ...(PREVIEW_NO_ADS
        ? []
        : [
            {
              name: "4b48232c4ffdb43fa729a37bf8008b73b97009f5",
              content: "4b48232c4ffdb43fa729a37bf8008b73b97009f5",
            },
            {
              name: "hilltopads-site-verification",
              content: "4b48232c4ffdb43fa729a37bf8008b73b97009f5",
            },
          ]),
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600;9..144,700&family=Space+Grotesk:wght@500;600;700&family=Inter:wght@400;500;600;700&display=swap",
      },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "apple-touch-icon", href: "/icons/icon-192.png" },
      { rel: "icon", href: "/favicon.png", type: "image/png" },
    ],
    scripts: PREVIEW_NO_ADS
      ? []
      : [
          {
            id: "hilltop-inpage-push-script",
            src: "//untimely-hello.com/bIXqV.std/G/lf0qYuWKcK/-exmD9lupZ/UolXkrPmTzcv0/NQTHQ/0VMyTYMGtUN/z/Qy1uNaDCQ_xMNawR",
            async: true,
            referrerPolicy: "no-referrer-when-downgrade",
          },
        ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body suppressHydrationWarning>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();

  useEffect(() => {
    // Browsers and the PWA ignore this; Capacitor dismisses its native startup overlay.
    notifyNativeShellReady();
  }, []);

  useEffect(() => {
    const handleGlobalError = (event: ErrorEvent) => {
      if (
        event.message === "Script error." ||
        event.message?.includes("Script error") ||
        event.filename?.includes("highrevenueformat")
      ) {
        event.preventDefault();
        return true;
      }
    };

    window.addEventListener("error", handleGlobalError);
    return () => {
      window.removeEventListener("error", handleGlobalError);
    };
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
        <Outlet />
        <Toaster position="top-center" />
        {!PREVIEW_NO_ADS && <LargeBannerPopupAd />}
        {!PREVIEW_NO_ADS && <HilltopInPagePushAd />}
      </AuthProvider>
    </QueryClientProvider>
  );
}
