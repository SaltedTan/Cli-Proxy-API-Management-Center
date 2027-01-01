import { useMemo } from 'react';
import { useQuotaStore } from '@/stores';
import type { QuotaByType } from '../summaryGroups';

/** The quota cache of every provider, keyed by provider type; stable until one changes. */
export function useQuotaByType(): QuotaByType {
  const antigravityQuota = useQuotaStore((state) => state.antigravityQuota);
  const claudeQuota = useQuotaStore((state) => state.claudeQuota);
  const codexQuota = useQuotaStore((state) => state.codexQuota);
  const devinQuota = useQuotaStore((state) => state.devinQuota);
  const kimiQuota = useQuotaStore((state) => state.kimiQuota);
  const copilotQuota = useQuotaStore((state) => state.copilotQuota);
  const googleUltraQuota = useQuotaStore((state) => state.googleUltraQuota);
  const metaQuota = useQuotaStore((state) => state.metaQuota);
  const pluginQuota = useQuotaStore((state) => state.pluginQuota);
  const xaiQuota = useQuotaStore((state) => state.xaiQuota);

  return useMemo(
    () => ({
      antigravity: antigravityQuota,
      claude: claudeQuota,
      codex: codexQuota,
      devin: devinQuota,
      kimi: kimiQuota,
      copilot: copilotQuota,
      'google-ultra': googleUltraQuota,
      meta: metaQuota,
      plugin: pluginQuota,
      xai: xaiQuota,
    }),
    [
      antigravityQuota,
      claudeQuota,
      codexQuota,
      devinQuota,
      kimiQuota,
      copilotQuota,
      googleUltraQuota,
      metaQuota,
      pluginQuota,
      xaiQuota,
    ]
  );
}
