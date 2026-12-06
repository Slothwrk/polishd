import { useState } from "react";
import { hubApi, type HubApp } from "../api-client";

interface PrivacyPageProps {
  appId: string;
  app?: HubApp;
  onNavigate: (path: string) => void;
  onDeleted: () => void;
}

export function PrivacyPage({ appId, app, onNavigate, onDeleted }: PrivacyPageProps) {
  const [exportId, setExportId] = useState<string | null>(null);
  const [confirmSlug, setConfirmSlug] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleCreateExport() {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const res = await hubApi.createExport(appId);
      setExportId(res.exportId);
      setStatus(`Export ready: ${res.exportId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create export");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteApp(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await hubApi.deleteApp(appId, confirmSlug.trim());
      onDeleted();
      onNavigate("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete app data");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="page">
      <div className="page-header">
        <div>
          <h1>Privacy & Retention — {app?.name ?? appId}</h1>
          <p className="muted">
            Raw event retention: {app?.retentionDays ?? "—"} days. Rollups retained up to 13 months.
          </p>
        </div>
        <button type="button" onClick={() => onNavigate(`/apps/${appId}`)}>
          Back to analytics
        </button>
      </div>

      {status && <p className="banner-info">{status}</p>}
      {error && <p className="banner-error">{error}</p>}

      <div className="card">
        <h2>Export App Telemetry</h2>
        <p className="muted">
          Generates a private NDJSON export in R2 (expires in 24h) containing app metadata, rollups,
          and raw events. Never includes ingest keys or secrets.
        </p>
        <div className="row-actions">
          <button type="button" className="btn-primary" disabled={busy} onClick={handleCreateExport}>
            {busy ? "Working…" : "Create JSONL Export"}
          </button>
          {exportId && (
            <a
              className="btn-primary"
              href={`/api/apps/${encodeURIComponent(appId)}/exports/${encodeURIComponent(exportId)}/download`}
            >
              Download {exportId}.jsonl
            </a>
          )}
        </div>
      </div>

      <form className="card form-grid" onSubmit={handleDeleteApp}>
        <h2>Delete App & All Telemetry</h2>
        <p className="muted">
          Permanently disables the app, revokes all ingest keys, deletes all events, rollups,
          snapshots, and exports, and leaves only a minimal audit tombstone.
        </p>
        <label>
          Type <code>{app?.slug ?? appId}</code> to confirm deletion
          <input
            type="text"
            value={confirmSlug}
            onChange={(e) => setConfirmSlug(e.target.value)}
            placeholder={app?.slug ?? "app-slug"}
            required
          />
        </label>
        <button
          type="submit"
          className="btn-danger"
          disabled={busy || (app ? confirmSlug.trim() !== app.slug : !confirmSlug.trim())}
        >
          Permanently Delete App Data
        </button>
      </form>
    </section>
  );
}
