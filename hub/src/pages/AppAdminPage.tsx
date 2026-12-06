import { useEffect, useState, type FormEvent } from "react";
import { hubApi, type HubApp, type HubKey } from "../api-client";
import { ConfirmDangerDialog } from "../components/ConfirmDangerDialog";
import { KeyCreateDialog } from "../components/KeyCreateDialog";

interface Props {
  appId: string;
  onRefreshApps: () => void;
  onNavigate: (path: string) => void;
}

export function AppAdminPage({ appId, onRefreshApps, onNavigate }: Props) {
  const [app, setApp] = useState<HubApp | null>(null);
  const [keys, setKeys] = useState<HubKey[]>([]);
  const [name, setName] = useState("");
  const [origins, setOrigins] = useState("");
  const [retentionDays, setRetentionDays] = useState("30");
  const [sampleRate, setSampleRate] = useState("1");
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [newPlaintext, setNewPlaintext] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    run: () => Promise<void>;
  } | null>(null);

  const load = async () => {
    setError(null);
    try {
      const [appRes, keyRes] = await Promise.all([hubApi.getApp(appId), hubApi.listKeys(appId)]);
      setApp(appRes.app);
      setKeys(keyRes.keys);
      setName(appRes.app.name);
      setOrigins(appRes.app.origins.join(", "));
      setRetentionDays(String(appRes.app.retentionDays));
      setSampleRate(String(appRes.app.captureSampleRate));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load app settings");
    }
  };

  useEffect(() => {
    void load();
  }, [appId]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusMsg(null);
    const trimmedRetention = retentionDays.trim();
    const trimmedSampleRate = sampleRate.trim();
    const parsedRetention = trimmedRetention === "" ? Number.NaN : Number(trimmedRetention);
    const parsedSampleRate = trimmedSampleRate === "" ? Number.NaN : Number(trimmedSampleRate);
    if (!Number.isInteger(parsedRetention) || parsedRetention < 7 || parsedRetention > 365) {
      setError("Retention days must be an integer between 7 and 365.");
      return;
    }
    if (!Number.isFinite(parsedSampleRate) || parsedSampleRate < 0 || parsedSampleRate > 1) {
      setError("Sample rate must be a number between 0 and 1.");
      return;
    }
    try {
      const res = await hubApi.updateApp(appId, {
        name: name.trim(),
        origins: origins
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        retentionDays: parsedRetention,
        captureSampleRate: parsedSampleRate,
      });
      setApp(res.app);
      setStatusMsg("Settings saved.");
      onRefreshApps();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save settings");
    }
  };

  const handleCreateKey = async () => {
    setError(null);
    try {
      const res = await hubApi.createKey(appId);
      setNewPlaintext(res.plaintext);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create ingest key");
    }
  };

  return (
    <section className="page">
      <div className="page-head">
        <div>
          <h1>{app?.name ?? appId} — Admin</h1>
          <div className="tabs">
            <button type="button" onClick={() => onNavigate(`/apps/${appId}`)}>
              Analytics
            </button>
            <button type="button" className="active">
              Admin & Keys
            </button>
          </div>
        </div>
        {app && (
          <button
            type="button"
            className={app.enabled ? "danger" : "primary"}
            onClick={() =>
              setConfirmAction({
                title: app.enabled ? "Disable app?" : "Enable app?",
                description: app.enabled
                  ? "Ingest requests for this app will immediately return 403 until re-enabled."
                  : "Ingest requests for this app will resume accepting batches.",
                confirmLabel: app.enabled ? "Disable" : "Enable",
                run: async () => {
                  if (app.enabled) await hubApi.disableApp(appId);
                  else await hubApi.enableApp(appId);
                  await load();
                  onRefreshApps();
                },
              })
            }
          >
            {app.enabled ? "Disable app" : "Enable app"}
          </button>
        )}
      </div>

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      {statusMsg && <div className="info-banner">{statusMsg}</div>}

      <form className="card form-card" onSubmit={handleSave}>
        <h2>Configuration</h2>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label>
          HTTPS Origins (comma-separated)
          <input value={origins} onChange={(e) => setOrigins(e.target.value)} required />
        </label>
        <div className="form-row">
          <label>
            Retention (days, 7–365)
            <input
              type="number"
              min={7}
              max={365}
              step={1}
              required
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
              step="any"
              required
              value={sampleRate}
              onChange={(e) => setSampleRate(e.target.value)}
            />
          </label>
        </div>
        <button type="submit" className="primary">
          Save settings
        </button>
      </form>

      <div className="card">
        <div className="card-head">
          <h2>Ingest Keys</h2>
          <button type="button" className="primary" onClick={handleCreateKey}>
            Create key
          </button>
        </div>
        {keys.length === 0 ? (
          <p className="muted">No ingest keys yet.</p>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Prefix</th>
                <th>Status</th>
                <th>Last used</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id}>
                  <td>
                    <code>{k.prefix}…</code>
                  </td>
                  <td>{k.active ? "Active" : "Revoked"}</td>
                  <td>{k.lastUsedAt ? new Date(k.lastUsedAt).toISOString() : "Never"}</td>
                  <td className="row-actions">
                    {k.active && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmAction({
                              title: "Rotate ingest key?",
                              description: `Key ${k.prefix}… will be revoked immediately and replaced with a new key.`,
                              confirmLabel: "Rotate key",
                              run: async () => {
                                const res = await hubApi.rotateKey(appId, k.id);
                                setNewPlaintext(res.plaintext);
                                await load();
                              },
                            })
                          }
                        >
                          Rotate
                        </button>
                        <button
                          type="button"
                          className="danger"
                          onClick={() =>
                            setConfirmAction({
                              title: "Revoke ingest key?",
                              description: `Key ${k.prefix}… will stop authenticating immediately.`,
                              confirmLabel: "Revoke key",
                              run: async () => {
                                await hubApi.revokeKey(appId, k.id);
                                await load();
                              },
                            })
                          }
                        >
                          Revoke
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <KeyCreateDialog plaintext={newPlaintext} onDismiss={() => setNewPlaintext(null)} />

      <ConfirmDangerDialog
        open={confirmAction !== null}
        title={confirmAction?.title ?? ""}
        description={confirmAction?.description ?? ""}
        confirmLabel={confirmAction?.confirmLabel ?? "Confirm"}
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => {
          const action = confirmAction;
          setConfirmAction(null);
          if (action) {
            void action.run().catch((err) => {
              setError(err instanceof Error ? err.message : "Action failed");
            });
          }
        }}
      />
    </section>
  );
}
