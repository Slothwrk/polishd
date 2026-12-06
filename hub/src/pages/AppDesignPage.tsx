import { useState } from "react";
import { hubApi, type HubApp } from "../api-client";
import { AppAiPage } from "./AppAiPage";

interface AppDesignPageProps {
  appId: string;
  app?: HubApp;
  onNavigate: (path: string) => void;
}

export function AppDesignPage({ appId, app, onNavigate }: AppDesignPageProps) {
  const [origin, setOrigin] = useState(app?.origins[0] ?? "");
  const [routesText, setRoutesText] = useState("/");
  const [runId, setRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleStartSnapshots(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const routes = routesText
        .split(/[\n,]+/)
        .map((r) => r.trim())
        .filter(Boolean);
      const res = await hubApi.requestSnapshots(appId, { origin: origin.trim(), routes });
      setRunId(res.runId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to queue snapshot run");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="page">
      <div className="page-header">
        <div>
          <h1>Design & AI — {app?.name ?? appId}</h1>
          <p className="muted">Queued snapshot captures, opt-in AI review, and GitHub filing.</p>
        </div>
        <button type="button" onClick={() => onNavigate(`/apps/${appId}`)}>
          Back to analytics
        </button>
      </div>

      {error && <p className="banner-error">{error}</p>}
      {runId && <p className="banner-info">Queued snapshot run: {runId}</p>}

      <form className="card form-grid" onSubmit={handleStartSnapshots}>
        <h2>Queue Snapshot Run</h2>
        <label>
          Registered Origin
          <input
            type="url"
            value={origin}
            onChange={(e) => setOrigin(e.target.value)}
            placeholder="https://example.com"
            required
          />
        </label>
        <label>
          Routes (comma or newline separated)
          <textarea
            rows={2}
            value={routesText}
            onChange={(e) => setRoutesText(e.target.value)}
            required
          />
        </label>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Queueing…" : "Queue Snapshots"}
        </button>
      </form>

      <AppAiPage appId={appId} />
    </section>
  );
}
