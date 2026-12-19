/**
 * 额度提供商适配器 = 数据层（data.ts，React-free）+ 渲染体（*QuotaBody.tsx）。
 *
 * 页面侧以擦除泛型的 QuotaAdapter 视图统一消费（与 AuthFileQuotaSection 的
 * 窄接口 cast 同一模式）；具体状态类型由各 data.ts 的强类型导出承载。
 */

import type { ComponentType } from 'react';
import type { TFunction } from 'i18next';
import { useQuotaStore } from '@/stores';
import type { AntigravityQuotaState, AuthFileItem } from '@/types';
import type { QuotaBodyProps } from '../types';
import type { LedgerSnapshot } from '../ledgerModel';
import type { QuotaProviderType, QuotaStore } from './types';
import { ANTIGRAVITY_CONFIG } from './antigravity/data';
import { AntigravityQuotaBody } from './antigravity/AntigravityQuotaBody';
import { buildAntigravityLedger } from './antigravity/ledger';
import { CLAUDE_CONFIG } from './claude/data';
import { ClaudeQuotaBody } from './claude/ClaudeQuotaBody';
import { buildClaudeLedger } from './claude/ledger';
import { DEVIN_CONFIG } from './devin/data';
import { DevinQuotaBody } from './devin/DevinQuotaBody';
import { buildDevinLedger } from './devin/ledger';
import { CODEX_CONFIG } from './codex/data';
import { CodexQuotaBody } from './codex/CodexQuotaBody';
import { buildCodexLedger } from './codex/ledger';
import { COPILOT_CONFIG } from './copilot/data';
import { CopilotQuotaBody } from './copilot/CopilotQuotaBody';
import { GOOGLE_ULTRA_CONFIG } from './googleUltra/data';
import { GoogleUltraQuotaBody } from './googleUltra/GoogleUltraQuotaBody';
import { buildGoogleUltraLedger } from './googleUltra/ledger';
import { META_CONFIG } from './meta/data';
import { MetaQuotaBody } from './meta/MetaQuotaBody';
import { buildMetaLedger } from './meta/ledger';
import { KIMI_CONFIG } from './kimi/data';
import { KimiQuotaBody } from './kimi/KimiQuotaBody';
import { buildKimiLedger } from './kimi/ledger';
import { PLUGIN_CONFIG } from './plugin/data';
import { PluginQuotaBody } from './plugin/PluginQuotaBody';
import { XAI_CONFIG } from './xai/data';
import { XaiQuotaBody } from './xai/XaiQuotaBody';
import { buildXaiLedger } from './xai/ledger';
import { EMPTY_LEDGER } from '../ledgerModel';

const buildCopilotLedger = (quota: QuotaCardState, t: TFunction): LedgerSnapshot => {
  const data = (quota as { data?: { percentRemaining?: number; plan?: string; resetDate?: string } })
    .data;
  if (!data) return EMPTY_LEDGER;
  const remaining =
    typeof data.percentRemaining === 'number' && Number.isFinite(data.percentRemaining)
      ? Math.min(100, Math.max(0, data.percentRemaining))
      : null;
  return {
    plan: data.plan || null,
    windows:
      remaining !== null
        ? [
            {
              id: 'premium',
              label: t('copilot_quota.premium_requests'),
              remaining,
              resetAtMs: null,
              resetLabel: data.resetDate ?? null,
              periodHours: null,
            },
          ]
        : [],
  };
};

const buildPluginLedger = (quota: QuotaCardState): LedgerSnapshot => {
  const groups =
    (
      quota as {
        groups?: {
          id: string;
          label?: string;
          buckets?: {
            id: string;
            label?: string;
            remainingFraction?: number | null;
            resetAtMs?: number | null;
            periodHours?: number | null;
          }[];
        }[];
      }
    ).groups ?? [];
  return {
    plan: null,
    windows: groups.flatMap((group) =>
      (group.buckets ?? []).map((bucket) => ({
        id: `${group.id}:${bucket.id}`,
        label: bucket.label || group.label || bucket.id,
        remaining:
          typeof bucket.remainingFraction === 'number' && Number.isFinite(bucket.remainingFraction)
            ? Math.min(100, Math.max(0, bucket.remainingFraction * 100))
            : null,
        resetAtMs: typeof bucket.resetAtMs === 'number' ? bucket.resetAtMs : null,
        resetLabel: null,
        periodHours: typeof bucket.periodHours === 'number' ? bucket.periodHours : null,
      }))
    ),
  };
};

/** 所有 provider 额度状态的公共骨架（各 *QuotaState 的结构子集）。 */
export interface QuotaCardState {
  status: 'idle' | 'loading' | 'success' | 'error';
  error?: string;
  errorStatus?: number;
  validation?: AntigravityQuotaState['validation'];
}

export interface QuotaAdapter {
  type: QuotaProviderType;
  i18nPrefix: string;
  filterFn: (file: AuthFileItem) => boolean;
  fetchQuota: (file: AuthFileItem, t: TFunction) => Promise<unknown>;
  enrichQuota?: (file: AuthFileItem, data: unknown, t: TFunction) => Promise<unknown>;
  resetQuota?: (file: AuthFileItem, t: TFunction, creditId: string) => Promise<QuotaCardState>;
  canResetQuota?: (quota: QuotaCardState) => boolean;
  storeSelector: (state: QuotaStore) => Record<string, QuotaCardState>;
  storeSetter: keyof QuotaStore;
  buildLoadingState: () => QuotaCardState;
  buildSuccessState: (data: unknown) => QuotaCardState;
  buildErrorState: (message: string, status?: number, cause?: unknown) => QuotaCardState;
  Body: ComponentType<QuotaBodyProps<QuotaCardState>>;
  /** Flat window view for the ledger; called only for `status === 'success'`. */
  ledger: (quota: QuotaCardState, t: TFunction) => LedgerSnapshot;
}

export const QUOTA_ADAPTERS: Record<QuotaProviderType, QuotaAdapter> = {
  antigravity: {
    ...ANTIGRAVITY_CONFIG,
    Body: AntigravityQuotaBody,
    ledger: buildAntigravityLedger,
  } as unknown as QuotaAdapter,
  claude: {
    ...CLAUDE_CONFIG,
    Body: ClaudeQuotaBody,
    ledger: buildClaudeLedger,
  } as unknown as QuotaAdapter,
  codex: {
    ...CODEX_CONFIG,
    Body: CodexQuotaBody,
    ledger: buildCodexLedger,
  } as unknown as QuotaAdapter,
  devin: {
    ...DEVIN_CONFIG,
    Body: DevinQuotaBody,
    ledger: buildDevinLedger,
  } as unknown as QuotaAdapter,
  kimi: { ...KIMI_CONFIG, Body: KimiQuotaBody, ledger: buildKimiLedger } as unknown as QuotaAdapter,
  copilot: {
    ...COPILOT_CONFIG,
    Body: CopilotQuotaBody,
    ledger: buildCopilotLedger,
  } as unknown as QuotaAdapter,
  'google-ultra': {
    ...GOOGLE_ULTRA_CONFIG,
    Body: GoogleUltraQuotaBody,
    ledger: buildGoogleUltraLedger,
  } as unknown as QuotaAdapter,
  meta: { ...META_CONFIG, Body: MetaQuotaBody, ledger: buildMetaLedger } as unknown as QuotaAdapter,
  plugin: {
    ...PLUGIN_CONFIG,
    Body: PluginQuotaBody,
    ledger: buildPluginLedger,
  } as unknown as QuotaAdapter,
  xai: { ...XAI_CONFIG, Body: XaiQuotaBody, ledger: buildXaiLedger } as unknown as QuotaAdapter,
};

export type QuotaMapUpdater = (
  updater: (prev: Record<string, QuotaCardState>) => Record<string, QuotaCardState>
) => void;

/** 取 adapter 对应的 store setter（getState 直读，不建立订阅）。 */
export const getQuotaSetter = (adapter: QuotaAdapter): QuotaMapUpdater =>
  useQuotaStore.getState()[adapter.storeSetter] as unknown as QuotaMapUpdater;

/** 取 adapter 对应的额度缓存快照（getState 直读，不建立订阅）。 */
export const getQuotaMap = (adapter: QuotaAdapter): Record<string, QuotaCardState> =>
  adapter.storeSelector(useQuotaStore.getState() as unknown as QuotaStore);
