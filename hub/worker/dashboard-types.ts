import type { AccessAuthEnv, AccessIdentity } from "../shared/access-jwt";

export interface DashboardRuntimeEnv extends DashboardEnv, AccessAuthEnv {
  ALERT_WEBHOOK_URL?: string;
  SHOTS_SERVICE_URL?: string;
  SHOTS_SERVICE_SECRET?: string;
  AI_API_KEY?: string;
  AI_PROVIDER?: string;
  AI_MODEL?: string;
  GITHUB_TOKEN?: string;
}

export interface DashboardAppEnv {
  Bindings: DashboardRuntimeEnv;
  Variables: {
    actor: AccessIdentity;
  };
}
