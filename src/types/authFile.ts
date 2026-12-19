/**
 * Auth-file types.
 */

import type { RecentRequestBucket } from '@/utils/recentRequests';

export type AuthFileType =
  | 'qwen'
  | 'kimi'
  | 'gemini'
  | 'aistudio'
  | 'claude'
  | 'codex'
  | 'devin'
  | 'meta'
  | 'copilot'
  | 'antigravity'
  | 'google-ultra'
  | 'xai'
  | 'iflow'
  | 'vertex'
  | 'empty'
  | 'unknown';

export interface AuthFileCooldown {
  scope: 'model' | 'credential';
  modelKey?: string;
  reason: string;
  retryAt: string;
  remainingSeconds: number;
  backoffLevel?: number;
  httpStatus?: number;
}

export interface AuthFileCooldownSnapshot {
  /** Server observation time, not the start of the cooldown. */
  observedAt?: string;
  /** Local receipt time anchors relative timers without relying on synchronized clocks. */
  receivedAtMs: number;
  /** null = runtime state unknown; [] = known, with no active timers. */
  records: AuthFileCooldown[] | null;
}

/** Last failed OAuth token refresh; the backend clears it after a successful refresh. */
export interface AuthFileRefreshError {
  /** Sanitized backend diagnostic; plain text, never markup. */
  message: string;
  code?: string;
  httpStatus?: number;
  /** When the refresh failed (ISO timestamp). */
  failedAt?: string;
  /** When the backend next attempts a refresh (ISO timestamp). */
  nextRefreshAfter?: string;
}

/** The backend's sign-in verdict for a credential; unknown fields stay undefined. */
export interface CredentialRecovery {
  requiresSignIn?: boolean;
  /** `next_action`; `sign_in` accompanies requiresSignIn. */
  action?: string;
  /** `renewal_state`; only `expired_sign_in_required` changes the wording. */
  renewal?: string;
}

export interface AuthFileItem {
  recovery?: CredentialRecovery;
  name: string;
  siwcBindSupported?: boolean;
  useSiwc?: boolean;
  siwcBound?: boolean;
  siwcStatus?: 'off' | 'valid' | 'invalid';
  siwcExpiresAt?: string;
  type?: AuthFileType | string;
  provider?: string;
  /**
   * Account email supplied by the file scanner or credential registry.
   * Never display or search account/account_type: API-key credentials may expose
   * the API key itself through those fields.
   */
  email?: string;
  /** GCP / Vertex project ID, used when account email is absent. */
  projectId?: string;
  /** 凭证所属组织（团队）名；同一邮箱加入多个团队时靠它区分。 */
  organizationName?: string;
  size?: number;
  authIndex?: string | number | null;
  /** Generic plugin quota capability advertised by CPA's auth-files API. */
  supportsQuota?: boolean;
  quotaProvider?: string;
  /** Backend-selected quota plugin; authoritative when supplied by v8 credentials. */
  quotaPluginId?: string;
  runtimeOnly?: boolean | string;
  disabled?: boolean;
  unavailable?: boolean;
  /**
   * Why `unavailable` is set: `auth` (a persistent auth failure) and `cooldown`
   * (a credential-wide cooldown) refuse every model; `models` means only the
   * models with a recorded cooldown are refused. Absent on older servers.
   */
  unavailable_reason?: 'auth' | 'cooldown' | 'models';
  status?: string;
  statusMessage?: string;
  lastRefresh?: string | number;
  modified?: number;
  priority?: number;
  weight?: number;
  note?: string;
  success?: unknown;
  failed?: unknown;
  /** Cumulative success/failure counts normalized by the API boundary. */
  successCount?: number;
  failureCount?: number;
  recent_requests?: RecentRequestBucket[];
  recentRequests?: RecentRequestBucket[];
  /** Absent on older servers. Never interpreted as credential health. */
  cooldownSnapshot?: AuthFileCooldownSnapshot;
  /** Absent when the last refresh succeeded or the server does not report it. */
  refreshError?: AuthFileRefreshError;
  [key: string]: unknown;
}

export interface AuthFilesResponse {
  files: AuthFileItem[];
  total?: number;
  observed_at?: unknown;
  observedAt?: string;
}
