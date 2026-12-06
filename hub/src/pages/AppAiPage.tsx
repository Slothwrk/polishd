import { useState } from "react";
import { hubApi } from "../api-client";

export function AppAiPage({ appId }: { appId: string }) {
  const [scope, setScope] = useState<"7d" | "30d">("30d");
  const [runId, setRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleRunAi() {
    setBusy(true);
    setError(null);
    try {
      const res = await hubApi.runAiReview(appId, scope);
      setRunId(res.runId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI review unavailable");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card form-grid">
      <h2>Opt-In AI Review</h2>
      <p className="muted">
        Sends only redacted aggregate analytics summaries to the configured provider when AI is
        explicitly enabled for this app.
      </p>
      {error && <p className="banner-error">{error}</p>}
      {runId && <p className="banner-info">Queued AI run: {runId}</p>}
      <div className="row-actions">
        <select value={scope} onChange={(e) => setScope(e.target.value as "7d" | "30d")}>
          <option value="7d">Last 7 days</option>
          <option value="30d">Last 30 days</option>
        </select>
        <button type="button" className="btn-primary" disabled={busy} onClick={handleRunAi}>
          {busy ? "Queueing…" : "Run AI Review"}
        </button>
      </div>
    </div>
  );
}
