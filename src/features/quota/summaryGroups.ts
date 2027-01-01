/**
 * Ledger snapshots and the per-provider summary groups, shared by the quota page
 * and the dashboard. React-free, so the rules are directly testable.
 */

import type { TFunction } from 'i18next';
import type { ClaudeQuotaState } from '@/types';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import type { QuotaSummaryGroup } from './components/QuotaSummaryStrip';
import { QUOTA_TAB_ORDER } from './constants';
import { credentialBlockFromAuthFile, ledgerPausesFromCooldowns } from './laneModel';
import { summarizeProvider, type LedgerSnapshot } from './ledgerModel';
import type { QuotaFileEntry } from './logic';
import { QUOTA_ADAPTERS, type QuotaCardState } from './providers';
import { hasClaudeUsageData } from './providers/claude/data';
import type { QuotaProviderType } from './providers/types';
import { entryKey } from './uiState';

export type QuotaByType = Record<QuotaProviderType, Record<string, QuotaCardState>>;

/**
 * 一条凭证的额度窗口摊平成账本读数（ledgerModel），按 entryKey 索引：
 * - ledgerSnapshots（账本 / 汇总条 / 卡片节奏）：只用成功加载的快照，并入代理的
 *   冷却（暂停）与凭证可用性 —— 车道据此区分「仅暂停某模型」与「整个账号被暂停」；
 *   代理不会选用已停用或不可用的凭证，缓存的额度仅供参考。
 * - ledgerReadings（健康状态）：Claude 在刷新中 / 读取失败后仍保留上次观测，这些
 *   读数也算数，所以刷新时凭证不会在状态之间跳变。
 */
export function buildLedgerSnapshots(
  entries: readonly QuotaFileEntry[],
  quotaByType: QuotaByType,
  t: TFunction
) {
  const ledgerSnapshots = new Map<string, LedgerSnapshot>();
  const ledgerReadings = new Map<string, LedgerSnapshot>();
  entries.forEach((entry) => {
    const quota = quotaByType[entry.type][getQuotaCacheKey(entry.file)];
    if (!quota) return;
    const loaded = quota.status === 'success';
    const retained =
      entry.type === 'claude' &&
      quota.status !== 'idle' &&
      hasClaudeUsageData(quota as ClaudeQuotaState);
    if (!loaded && !retained) return;
    const reading = QUOTA_ADAPTERS[entry.type].ledger(quota, t);
    ledgerReadings.set(entryKey(entry), reading);
    if (loaded) {
      const pauses = ledgerPausesFromCooldowns(entry.file.cooldownSnapshot);
      ledgerSnapshots.set(entryKey(entry), {
        ...reading,
        pauses,
        block: credentialBlockFromAuthFile(entry.file, pauses),
      });
    }
  });
  return { ledgerSnapshots, ledgerReadings };
}

/** One group per provider that has entries, in tab order. */
export function summarizeQuotaEntries(
  entries: readonly QuotaFileEntry[],
  ledgerSnapshots: ReadonlyMap<string, LedgerSnapshot>,
  now: number
): QuotaSummaryGroup[] {
  return QUOTA_TAB_ORDER.flatMap((provider) => {
    const providerEntries = entries.filter((entry) => entry.type === provider);
    if (providerEntries.length === 0) return [];
    // 已加载与未加载的凭证都计入：不可用与额度是否加载无关。
    const unavailable = providerEntries.filter(
      (entry) =>
        credentialBlockFromAuthFile(
          entry.file,
          ledgerPausesFromCooldowns(entry.file.cooldownSnapshot)
        ) !== null
    ).length;
    const snapshots = providerEntries.map((entry) => ledgerSnapshots.get(entryKey(entry)) ?? null);
    return [{ provider, summary: summarizeProvider(snapshots, now), unavailable }];
  });
}

export function buildQuotaSummaryGroups({
  entries,
  quotaByType,
  now,
  t,
}: {
  entries: readonly QuotaFileEntry[];
  quotaByType: QuotaByType;
  now: number;
  t: TFunction;
}): QuotaSummaryGroup[] {
  const { ledgerSnapshots } = buildLedgerSnapshots(entries, quotaByType, t);
  return summarizeQuotaEntries(entries, ledgerSnapshots, now);
}

export const countLoadedQuotas = (
  entries: readonly QuotaFileEntry[],
  quotaByType: QuotaByType
): number =>
  entries.filter(
    (entry) => quotaByType[entry.type][getQuotaCacheKey(entry.file)]?.status === 'success'
  ).length;
