import { useCallback, useEffect, useState } from "react";
import { hubApi, type HubApp } from "./api-client";
import { AppSwitcher } from "./components/AppSwitcher";
import { AppAdminPage } from "./pages/AppAdminPage";
import { AppAnalyticsPage } from "./pages/AppAnalyticsPage";
import { AppDesignPage } from "./pages/AppDesignPage";
import { FleetPage } from "./pages/FleetPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { PrivacyPage } from "./pages/PrivacyPage";

export type HubRoute =
  | { kind: "fleet" }
  | { kind: "analytics"; appId: string }
  | { kind: "admin"; appId: string }
  | { kind: "privacy"; appId: string }
  | { kind: "design"; appId: string }
  | { kind: "not_found" };

export function matchRoute(pathname: string): HubRoute {
  const clean = pathname.replace(/\/+$/, "") || "/";
  if (clean === "/") return { kind: "fleet" };
  const appMatch = /^\/apps\/([^/]+)(?:\/(admin|privacy|design))?$/.exec(clean);
  if (!appMatch) return { kind: "not_found" };
  const appId = decodeURIComponent(appMatch[1]!);
  const sub = appMatch[2];
  if (!sub) return { kind: "analytics", appId };
  if (sub === "admin") return { kind: "admin", appId };
  if (sub === "privacy") return { kind: "privacy", appId };
  return { kind: "design", appId };
}

export function HubAppShell({ initialPath }: { initialPath?: string }) {
  const [pathname, setPathname] = useState(
    () => initialPath ?? (typeof window !== "undefined" ? window.location.pathname : "/"),
  );
  const [apps, setApps] = useState<HubApp[]>([]);
  const [appsError, setAppsError] = useState<{ status?: number; message: string } | null>(null);

  const loadApps = useCallback(() => {
    hubApi
      .listApps()
      .then((res) => {
        setApps(res.apps);
        setAppsError(null);
      })
      .catch((err) => {
        const status = typeof err?.status === "number" ? err.status : undefined;
        const message =
          status === 401 || status === 403
            ? "Authentication required — sign in through Cloudflare Access to access Polishd Hub."
            : err instanceof Error
              ? err.message
              : "Failed to load apps";
        setAppsError({ status, message });
      });
  }, []);

  useEffect(() => {
    loadApps();
  }, [loadApps]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPop = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const navigate = useCallback((nextPath: string) => {
    if (typeof window !== "undefined" && window.location.pathname !== nextPath) {
      window.history.pushState({}, "", nextPath);
    }
    setPathname(nextPath);
  }, []);

  const route = matchRoute(pathname);
  const currentAppId = route.kind === "fleet" || route.kind === "not_found" ? undefined : route.appId;
  const currentApp = currentAppId ? apps.find((a) => a.id === currentAppId) : undefined;

  return (
    <div className="hub-shell">
      <header className="topbar">
        <button type="button" className="brand" onClick={() => navigate("/")}>
          Polishd Hub
        </button>
        <AppSwitcher apps={apps} currentAppId={currentAppId} onNavigate={navigate} />
      </header>
      <main className="main">
        {route.kind === "fleet" && (
          <FleetPage
            apps={apps}
            loadError={appsError}
            onRefresh={loadApps}
            onNavigate={navigate}
          />
        )}
        {route.kind === "analytics" && (
          <AppAnalyticsPage appId={route.appId} app={currentApp} onNavigate={navigate} />
        )}
        {route.kind === "admin" && (
          <AppAdminPage appId={route.appId} onRefreshApps={loadApps} onNavigate={navigate} />
        )}
        {route.kind === "privacy" && (
          <PrivacyPage
            appId={route.appId}
            app={currentApp}
            onNavigate={navigate}
            onDeleted={loadApps}
          />
        )}
        {route.kind === "design" && (
          <AppDesignPage appId={route.appId} app={currentApp} onNavigate={navigate} />
        )}
        {route.kind === "not_found" && <NotFoundPage onNavigate={navigate} />}
      </main>
    </div>
  );
}
