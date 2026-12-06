import type { HubApp } from "../api-client";

interface Props {
  apps: HubApp[];
  currentAppId?: string;
  onNavigate: (path: string) => void;
}

export function AppSwitcher({ apps, currentAppId, onNavigate }: Props) {
  return (
    <div className="app-switcher">
      <label htmlFor="hub-app-select" className="muted">
        App
      </label>
      <select
        id="hub-app-select"
        value={currentAppId ?? ""}
        onChange={(e) => {
          const id = e.target.value;
          onNavigate(id ? `/apps/${id}` : "/");
        }}
      >
        <option value="">All apps (Fleet)</option>
        {apps.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name} ({a.slug}){a.enabled ? "" : " [disabled]"}
          </option>
        ))}
      </select>
    </div>
  );
}
