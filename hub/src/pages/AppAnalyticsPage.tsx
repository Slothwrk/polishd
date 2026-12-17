import { useEffect, useState } from "react";
import {
  hubApi,
  type CaptureHealth,
  type HubApp,
  type OverviewStats,
  type PageStat,
} from "../api-client";

interface Props {
  appId: string;
  app?: HubApp;
  onNavigate: (path: string) => void;
}

const RANGES = ["7d", "30d", "90d", "12m"] as const;

export function AppAnalyticsPage({ appId, app, onNavigate }: Props) {
  const [range, setRange] = useState<(typeof RANGES)[number]>("30d");
  const [overview, setOverview] = useState<OverviewStats | null>(null);
  const [pages, setPages] = useState<PageStat[]>([]);
  const [trends, setTrends] = useState<
    Array<{ day: string; sessions: number; pageViews: number; rageClicks: number; deadClicks: number }>
  >([]);
  const [health, setHealth] = useState<CaptureHealth | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setError(null);
    Promise.all([
      hubApi.getOverview(appId, range),
      hubApi.getPages(appId, range),
      hubApi.getTrends(appId, range),
      hubApi.getHealth(appId),
    ])
      .then(([ov, pg, tr, hl]) => {
        if (!active) return;
        setOverview(ov.overview);
        setPages(pg.pages);
        setTrends(tr.trends?.buckets ?? []);
        setHealth(hl.health);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to load analytics");
      });
    return () => {
      active = false;
    };
  }, [appId, range]);

  return (
    <section className="page">
      <div className="page-head">
        <div>
          <h1>{app?.name ?? appId}</h1>
          <div className="tabs">
            <button type="button" className="active">
              Analytics
            </button>
            <button type="button" onClick={() => onNavigate(`/apps/${appId}/admin`)}>
              Admin & Keys
            </button>
            <button type="button" onClick={() => onNavigate(`/apps/${appId}/privacy`)}>
              Privacy
            </button>
            <button type="button" onClick={() => onNavigate(`/apps/${appId}/design`)}>
              Design & AI
            </button>
          </div>
        </div>
        <div className="range-group" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              className={range === r ? "primary" : ""}
              onClick={() => setRange(r)}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      {overview?.sessionsMode === "daily_sum" && (
        <div className="info-banner" data-testid="rollup-indicator">
          Showing daily rollups beyond raw retention — session counts reflect summed daily sessions.
        </div>
      )}

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      {overview && (
        <div className="kpi-grid">
          <div className="card">
            <div className="muted small">
              {overview.sessionsMode === "daily_sum" ? "Daily Sessions" : "Sessions"}
            </div>
            <div className="kpi">{overview.sessions}</div>
          </div>
          <div className="card">
            <div className="muted small">Page Views</div>
            <div className="kpi">{overview.pageViews}</div>
          </div>
          <div className="card">
            <div className="muted small">Rage Clicks</div>
            <div className="kpi">{overview.rageClicks}</div>
          </div>
          <div className="card">
            <div className="muted small">Dead Clicks</div>
            <div className="kpi">{overview.deadClicks}</div>
          </div>
          <div className="card">
            <div className="muted small">Avg Scroll</div>
            <div className="kpi">{Math.round(overview.avgScrollDepth)}%</div>
          </div>
        </div>
      )}

      <div className="card">
        <h2>Top Pages</h2>
        {pages.length === 0 ? (
          <p className="muted">No page traffic recorded in this range.</p>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Path</th>
                <th>Views</th>
                <th>Sessions</th>
                <th>Rage</th>
                <th>Dead</th>
              </tr>
            </thead>
            <tbody>
              {pages.map((p) => (
                <tr key={p.path}>
                  <td><code>{p.path}</code></td>
                  <td>{p.pageViews}</td>
                  <td>{p.sessions}</td>
                  <td>{p.rageClicks}</td>
                  <td>{p.deadClicks}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <h2>Daily Trends</h2>
        {trends.length === 0 ? (
          <p className="muted">No trend data recorded in this range.</p>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Day</th>
                <th>Views</th>
                <th>{overview?.sessionsMode === "daily_sum" ? "Daily Sessions" : "Sessions"}</th>
                <th>Rage</th>
                <th>Dead</th>
              </tr>
            </thead>
            <tbody>
              {trends.map((pt) => (
                <tr key={pt.day}>
                  <td><code>{pt.day}</code></td>
                  <td>{pt.pageViews}</td>
                  <td>{pt.sessions}</td>
                  <td>{pt.rageClicks}</td>
                  <td>{pt.deadClicks}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {health && (
        <div className="card">
          <h2>Capture Health (24h)</h2>
          <div className="muted small">
            Batches: {health.batchesLast24h} (accepted {health.acceptedLast24h}, sampled out{" "}
            {health.sampledOutLast24h}) · Events: {health.eventsLast24h} · Last probe:{" "}
            {health.lastDoctorProbeAt ? new Date(health.lastDoctorProbeAt).toISOString() : "never"}
          </div>
        </div>
      )}
    </section>
  );
}
