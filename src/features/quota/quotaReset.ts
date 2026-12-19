import type { TFunction } from 'i18next';
import { apiClient } from '@/services/api';
import { captureQuotaCacheGeneration, commitIfQuotaCacheCurrent } from '@/stores/useQuotaStore';
import type { AuthFileItem, NotificationType } from '@/types';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import { getQuotaSetter, type QuotaAdapter } from './providers';

/**
 * Redeem the chosen reset credit and commit the resulting quota state.
 *
 * Once the adapter resolves, the credit is spent. A resolved error state means
 * the redemption went through but a follow-up step (the cooldown clear or the
 * quota read) did not; the card shows that state and the operator is warned
 * not to redeem another reset. A redemption may also have cleared the proxy's
 * cooldowns on the credential, which the auth-file listing keeps reporting
 * until it is fetched again, so `reloadFiles` (when given) refetches it after
 * every resolved reset. Nothing is committed or reloaded once the session or
 * the management connection changed mid-flight: the result describes the
 * previous connection.
 */
export async function runQuotaReset(
  adapter: QuotaAdapter,
  file: AuthFileItem,
  creditId: string,
  t: TFunction,
  notify: (message: string, type: NotificationType) => void,
  reloadFiles?: () => void
): Promise<void> {
  const resetQuotaFn = adapter.resetQuota;
  if (!resetQuotaFn) return;
  const cacheKey = getQuotaCacheKey(file);
  const cacheGeneration = captureQuotaCacheGeneration(file.name);
  const connectionRevision = apiClient.getConnectionRevision();
  const setQuota = getQuotaSetter(adapter);
  try {
    const state = await resetQuotaFn(file, t, creditId);
    if (connectionRevision !== apiClient.getConnectionRevision()) return;
    commitIfQuotaCacheCurrent(cacheGeneration, () => {
      setQuota((prev) => ({
        ...prev,
        [cacheKey]: state,
      }));
      if (state.status === 'error') {
        notify(state.error ?? t('common.unknown_error'), 'warning');
      } else {
        notify(t('codex_quota.reset_success', { name: file.name }), 'success');
      }
      reloadFiles?.();
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : t('common.unknown_error');
    commitIfQuotaCacheCurrent(cacheGeneration, () => {
      notify(t('codex_quota.reset_failed', { name: file.name, message }), 'error');
    });
  }
}
