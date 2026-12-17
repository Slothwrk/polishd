import { useState, type FormEvent } from "react";
import { hubApi, type HubApp } from "../api-client";

interface Props {
  apps: HubApp[];
  loadError?: { status?: number; message: string } | null;
  onRefresh: () => void;
  onNavigate: (path: string) => void;
}

export function FleetPage({ apps, loadError, onRefresh, onNavigate }: Props) {
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [origin, setOrigin] = useState("");
  const [retentionDays, setRetentionDays] = useState("30");
  const [sampleRate, setSampleRate] = useState("1");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const res = await hubApi.createApp({
        slug: slug.trim(),
        name: name.trim(),
        origins: origin
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        retentionDays: Number(retentionDays),
        captureSampleRate: Number(sampleRate),
      });
      setSlug("");
      setName("");
      setOrigin("");
      onRefresh();
      onNavigate(`/apps/${res.app.id}/admin`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create app");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="page">
      <h1>Fleet</h1>
      <p className="muted">All registered applications sending first-party analytics to this hub.</p>

      {loadError && (
        <div className="error-banner" role="alert" data-testid="fleet-auth-error">
          {loadError.message}
        </div>
      )}

      {!loadError && (
        <div className="card-grid">
          {apps.length === 0 ? (
            <div className="card muted">No apps registered yet. Create one below.</div>
          ) : (
            apps.map((a) => (
              <div className="card" key={a.id}>
                <div className="card-head">
                  <strong>{a.name}</strong>
                  <span className={a.enabled ? "badge ok" : "badge off"}>
                    {a.enabled ? "Active" : "Disabled"}
                  </span>
                </div>
                <div className="muted small">
                  {a.slug} · {a.origins.join(", ")}
                </div>
                <div className="muted small">
                  Retention: {a.retentionDays}d · Sample: {Math.round(a.captureSampleRate * 100)}%
                </div>
                <div className="row-actions">
                  <button type="button" onClick={() => onNavigate(`/apps/${a.id}`)}>
                    Analytics
                  </button>
                  <button type="button" onClick={() => onNavigate(`/apps/${a.id}/admin`)}>
                    Admin & Keys
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      <form className="card form-card" onSubmit={handleSubmit}>
        <h2>Register app</h2>
        {error && <div className="error-banner" role="alert">{error}</div>}
        <label>
          Slug
          <input
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            placeholder="spen-prod"
            required
          />
        </label>
        <label>
          Name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Spen"
            required
          />
        </label>
        <label>
          HTTPS Origins (comma-separated)
          <input
            value={origin}
            onChange={(e) => setOrigin(e.target.value)}
            placeholder="https://spen.example"
            required
          />
        </label>
        <div className="form-row">
          <label>
            Retention (days, 7–365)
            <input
              type="number"
              min={7}
              max={365}
              value={retentionDays}
              onChange={(e) => setRetentionDays(e.target.value)}
            />
          </label>
          <label>
            Sample rate (0–1)
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={sampleRate}
              onChange={(e) => setSampleRate(e.target.value)}
            />
          </label>
        </div>
        <button type="submit" className="primary" disabled={saving}>
          {saving ? "Creating..." : "Create app"}
        </button>
      </form>
    </section>
  );
}
