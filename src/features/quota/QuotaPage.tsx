/**
 * 额度查询页（运营驾驶舱）：页头 → 提供商 tabs → 资金池汇总（按提供商）→
 * KPI 条（计数 + 状态过滤）→ 工具栏（搜索 / 排序 / 视图）→ 账本（默认）、
 * 卡片或额度窗口时间线。
 *
 * 列表管线：归类 → tab → 搜索 →（汇总与 KPI 在此统计）→ 状态过滤 → 排序 → 分页。
 * 三个视图读同一页凭证、同一份账本快照（ledgerModel）、同一套节奏（paceModel）
 * 与同一个健康状态（health），所以一条凭证在哪个视图里说的都是同一件事。
 *
 * 保留的行为契约（重设计不改）：
 * - 现有提供商保持点击加载；Devin 首次可见时主动查询一次，不轮询；
 * - cacheGeneration 会话隔离 + request-id 去重（见 useQuotaBatchLoader）；
 * - 文件列表变化后按 provider 剪枝额度缓存（已删文件不残留）；
 * - useHeaderRefresh 单槽位：本页唯一注册者，全局刷新 = 重取文件列表。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { authFilesApi } from '@/services/api';
import { Button } from '@/components/ui/Button';
import { CardLayoutSwitch } from '@/components/ui/CardLayoutSwitch';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconGrid3x3, IconRows3, IconSearch, IconTimer, IconX } from '@/components/ui/icons';
import { Select } from '@/components/ui/Select';
import { Skeleton } from '@/components/ui/Skeleton';
import { StackedColumns } from '@/components/ui/StackedColumns';
import { readCardLayout, writeCardLayout, type CardLayout } from '@/components/ui/cardLayout';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { useNow } from '@/hooks/useNow';
import { useRevealGroup } from '@/hooks/motion';
import { useAuthStore, useQuotaStore, useThemeStore } from '@/stores';
import type { AuthFileItem, ClaudeQuotaState, ResolvedTheme } from '@/types';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import { ProviderTabs } from '@/features/authFiles/components/ProviderTabs';
import { QuotaHeader } from './components/QuotaHeader';
import { QuotaCard } from './components/QuotaCard';
import { QuotaKpiStrip } from './components/QuotaKpiStrip';
import { QuotaTimeline } from './components/QuotaTimeline';
import { QuotaLedger } from './components/QuotaLedger';
import { QuotaSummaryStrip, type QuotaSummaryGroup } from './components/QuotaSummaryStrip';
import {
  CARD_ENTRANCE_BUDGET_MS,
  QUOTA_CARD_LAYOUT_KEY,
  QUOTA_COMPACT_COLUMNS,
  QUOTA_DEFAULT_CARD_LAYOUT,
  QUOTA_PAGE_SIZE,
  QUOTA_STACKED_COLUMNS,
  QUOTA_SORT_MODES,
  QUOTA_TAB_ORDER,
  QUOTA_VIEW_MODES,
  type QuotaSortMode,
  type QuotaTabId,
  type QuotaViewMode,
} from './constants';
import {
  countQuotaHealth,
  matchesHealthFilter,
  resolveQuotaHealth,
  type QuotaHealth,
  type QuotaHealthFilter,
} from './health';
import { credentialBlockFromAuthFile, ledgerPausesFromCooldowns } from './laneModel';
import { createListingLoader } from './listingLoader';
import { summarizeProvider, type LedgerSnapshot } from './ledgerModel';
import { maskEmailsInText } from './maskEmail';
import {
  buildTabCounts,
  canRefreshQuotaAfterList,
  classifyQuotaFiles,
  filterEntriesByTab,
  filterEntriesBySearch,
  paginate,
  sortQuotaEntries,
  type QuotaFileEntry,
} from './logic';
import { nextRecoveryMs } from './resetSchedule';
import { QUOTA_ADAPTERS, getQuotaSetter, type QuotaCardState } from './providers';
import { hasClaudeUsageData } from './providers/claude/data';
import {
  codexCreditOverageKey,
  countCodexCreditOverageKeys,
} from './providers/codex/creditOverage';
import type { QuotaProviderType } from './providers/types';
import { useDevinQuotaAutoLoad } from './providers/devin/useDevinQuotaAutoLoad';
import { useQuotaActions } from './hooks/useQuotaActions';
import { useQuotaBatchLoader } from './hooks/useQuotaBatchLoader';
import { readQuotaUiState, writeQuotaUiState } from './uiState';
import styles from './QuotaPage.module.scss';

const TAB_IDS: string[] = ['all', ...QUOTA_TAB_ORDER];
const SKELETON_CARD_COUNT = 6;
const SKELETON_ROW_COUNT = 5;

/** One identity for the React key, the expanded-card set, the snapshots and the health lookup. */
const entryKey = (entry: QuotaFileEntry) => `${entry.type}:${getQuotaCacheKey(entry.file)}`;

const VIEW_ICONS = { ledger: IconRows3, cards: IconGrid3x3, timeline: IconTimer } as const;

const UNLOADED_HEALTH: QuotaHealth = {
  status: 'unloaded',
  loading: false,
  lowestRemaining: null,
  overPace: false,
};

export function QuotaPage() {
  const { t } = useTranslation();
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const resolvedTheme: ResolvedTheme = useThemeStore((state) => state.resolvedTheme);

  const [files, setFiles] = useState<AuthFileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<QuotaTabId>(() => readQuotaUiState()?.tab ?? 'all');
  const [sortMode, setSortMode] = useState<QuotaSortMode>(
    () => readQuotaUiState()?.sortMode ?? 'default'
  );
  const [view, setView] = useState<QuotaViewMode>(() => readQuotaUiState()?.view ?? 'ledger');
  const [showEmails, setShowEmails] = useState(() => readQuotaUiState()?.showEmails ?? false);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [layout, setLayout] = useState<CardLayout>(() =>
    readCardLayout(QUOTA_CARD_LAYOUT_KEY, QUOTA_DEFAULT_CARD_LAYOUT)
  );
  // Not persisted: quota is in memory, so after a reload every credential is
  // unloaded and a remembered "exhausted" filter would open on an empty list.
  const [healthFilter, setHealthFilter] = useState<QuotaHealthFilter>('all');
  // Compact cards the user opened to full size; not persisted.
  const [expandedCards, setExpandedCards] = useState<ReadonlySet<string>>(() => new Set());
  const searchInputRef = useRef<HTMLInputElement>(null);
  // 页头 + tabs 的入场级联（标题 → meta → 动作 → tabs，级差 70ms）
  const revealRef = useRevealGroup<HTMLDivElement>();

  const disableControls = connectionStatus !== 'connected';

  /* ---------- 文件列表 ---------- */

  const sessionGeneration = useQuotaStore((state) => state.cacheGeneration);
  const [filesGeneration, setFilesGeneration] = useState<number | null>(null);
  const [listLoader] = useState(createListingLoader);
  const loadFiles = useCallback(
    async ({ background = false }: { background?: boolean } = {}) => {
      if (connectionStatus !== 'connected') {
        listLoader.cancel();
        setFiles([]);
        setFilesGeneration(null);
        setLoading(false);
        return;
      }
      await listLoader.load({
        background,
        fetch: () => authFilesApi.list(),
        isSessionCurrent: () => sessionGeneration === useQuotaStore.getState().cacheGeneration,
        commit: (data) => {
          setFiles(data?.files || []);
          setFilesGeneration(sessionGeneration);
        },
        setLoading,
        setError,
        errorMessage: (err) =>
          err instanceof Error ? err.message : t('notification.refresh_failed'),
      });
    },
    [connectionStatus, listLoader, sessionGeneration, t]
  );

  const reloadFilesInBackground = useCallback(() => {
    void loadFiles({ background: true });
  }, [loadFiles]);

  useHeaderRefresh(loadFiles);

  useEffect(() => {
    void loadFiles();
    return () => {
      listLoader.cancel();
    };
  }, [listLoader, loadFiles]);

  /* ---------- 额度缓存 ----------
   * 排在归类/排序之前：「最快恢复优先」要读它算排序键。 */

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

  const quotaByType = useMemo<Record<QuotaProviderType, Record<string, QuotaCardState>>>(
    () =>
      ({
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
      }) as unknown as Record<QuotaProviderType, Record<string, QuotaCardState>>,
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

  const getQuota = useCallback(
    (entry: QuotaFileEntry): QuotaCardState | undefined =>
      quotaByType[entry.type][getQuotaCacheKey(entry.file)],
    [quotaByType]
  );

  /* ---------- 归类 / 过滤 / 排序 / 分页 ---------- */

  // 分钟时钟常开：汇总条、账本倒计时与 KPI 的「超速」计数都随时间推移而变。
  // 但默认序、无状态过滤时，下面的 sortNow / healthFilterSource 都不随它变化，
  // pageItems 身份保持稳定，不会每分钟空转「刷新本页额度」的 loading 下降沿 effect。
  const now = useNow();
  const sortNow = sortMode === 'default' ? 0 : now;

  const entries = useMemo(() => classifyQuotaFiles(files), [files]);
  const tabCounts = useMemo(() => buildTabCounts(entries), [entries]);
  // Account-level settings span every page and tab, so count over all entries.
  const codexCreditOverageCounts = useMemo(
    () =>
      countCodexCreditOverageKeys(
        entries.filter((entry) => entry.type === 'codex').map((entry) => entry.file)
      ),
    [entries]
  );
  // Scoped by tab and search, before the status filter: the list the summary and KPI strips count.
  const scopedEntries = useMemo(
    () => filterEntriesBySearch(filterEntriesByTab(entries, tab), search),
    [entries, tab, search]
  );

  /* ---------- 账本快照 ----------
   * 一条凭证的额度窗口摊平成账本读数（ledgerModel）。三个消费者共用：
   * - 账本 / 汇总条 / 卡片节奏：只用成功加载的快照，并入代理的冷却（暂停）与
   *   凭证可用性 —— 车道据此区分「仅暂停某模型」与「整个账号被暂停」；代理不会
   *   选用已停用或不可用的凭证，缓存的额度仅供参考。
   * - 健康状态：Claude 在刷新中 / 读取失败后仍保留上次观测，这些读数也算数，
   *   所以刷新时凭证不会在状态之间跳变。 */

  const { ledgerSnapshots, ledgerReadings } = useMemo(() => {
    const snapshots = new Map<string, LedgerSnapshot>();
    const readings = new Map<string, LedgerSnapshot>();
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
      readings.set(entryKey(entry), reading);
      if (loaded) {
        const pauses = ledgerPausesFromCooldowns(entry.file.cooldownSnapshot);
        snapshots.set(entryKey(entry), {
          ...reading,
          pauses,
          block: credentialBlockFromAuthFile(entry.file, pauses),
        });
      }
    });
    return { ledgerSnapshots: snapshots, ledgerReadings: readings };
  }, [entries, quotaByType, t]);

  const snapshotFor = useCallback(
    (entry: QuotaFileEntry) => ledgerSnapshots.get(entryKey(entry)) ?? null,
    [ledgerSnapshots]
  );

  /* ---------- 健康状态（KPI 计数 / 状态过滤 / 行与卡片的状态标记） ---------- */

  const healthByKey = useMemo(() => {
    const map = new Map<string, QuotaHealth>();
    scopedEntries.forEach((entry) => {
      const key = entryKey(entry);
      map.set(
        key,
        resolveQuotaHealth(
          entry.type,
          getQuota(entry)?.status,
          ledgerReadings.get(key)?.windows ?? null,
          now
        )
      );
    });
    return map;
  }, [scopedEntries, getQuota, ledgerReadings, now]);
  const healthCounts = useMemo(() => countQuotaHealth(healthByKey.values()), [healthByKey]);
  const healthFor = useCallback(
    (entry: QuotaFileEntry) => healthByKey.get(entryKey(entry)) ?? UNLOADED_HEALTH,
    [healthByKey]
  );
  // Null while unfiltered, so the minute tick above cannot change the list's identity.
  const healthFilterSource = healthFilter === 'all' ? null : healthByKey;
  const filteredEntries = useMemo(
    () =>
      healthFilterSource === null
        ? scopedEntries
        : scopedEntries.filter((entry) => {
            const health = healthFilterSource.get(entryKey(entry));
            return health !== undefined && matchesHealthFilter(health, healthFilter);
          }),
    [scopedEntries, healthFilter, healthFilterSource]
  );
  const handleSearchChange = useCallback((value: string) => {
    setSearch(value);
    setPage(1);
  }, []);

  const resolveNextRecovery = useCallback(
    (entry: QuotaFileEntry) => nextRecoveryMs(entry.type, getQuota(entry), sortNow),
    [getQuota, sortNow]
  );
  // 排序在分页之前：否则「最快恢复」只在当前页内成立。
  const sortedEntries = useMemo(
    () => sortQuotaEntries(filteredEntries, sortMode, resolveNextRecovery),
    [filteredEntries, sortMode, resolveNextRecovery]
  );

  const { pageItems, currentPage, totalPages } = useMemo(
    () => paginate(sortedEntries, page, QUOTA_PAGE_SIZE),
    [sortedEntries, page]
  );

  const handleTabChange = useCallback((next: string) => {
    setTab(next as QuotaTabId);
    setPage(1);
    writeQuotaUiState({ tab: next as QuotaTabId });
  }, []);

  const handleSortModeChange = useCallback((next: string) => {
    setSortMode(next as QuotaSortMode);
    setPage(1);
    writeQuotaUiState({ sortMode: next as QuotaSortMode });
  }, []);

  const handleHealthFilterChange = useCallback((next: QuotaHealthFilter) => {
    setHealthFilter(next);
    setPage(1);
  }, []);

  const handleViewChange = useCallback((next: QuotaViewMode) => {
    setView(next);
    writeQuotaUiState({ view: next });
  }, []);

  const handleToggleEmails = useCallback(() => {
    setShowEmails((current) => {
      writeQuotaUiState({ showEmails: !current });
      return !current;
    });
  }, []);

  // 时间线泳道与卡片/账本同一遮蔽规则。
  const displayNameFor = useCallback(
    (name: string) => (showEmails ? name : maskEmailsInText(name)),
    [showEmails]
  );

  /* ---------- 提供商汇总 ---------- */

  // 汇总当前 tab + 搜索范围内的全部凭证（不受分页与状态过滤影响）：资金池是
  // 整个提供商的余量，按状态筛出几条凭证时它不该跟着缩水。
  const summaryGroups = useMemo<QuotaSummaryGroup[]>(
    () =>
      QUOTA_TAB_ORDER.map((provider): QuotaSummaryGroup | null => {
        const providerEntries = scopedEntries.filter((entry) => entry.type === provider);
        if (providerEntries.length === 0) return null;
        // 已加载与未加载的凭证都计入：不可用与额度是否加载无关。
        const unavailable = providerEntries.filter(
          (entry) =>
            credentialBlockFromAuthFile(
              entry.file,
              ledgerPausesFromCooldowns(entry.file.cooldownSnapshot)
            ) !== null
        ).length;
        return {
          provider,
          summary: summarizeProvider(providerEntries.map(snapshotFor), now),
          unavailable,
        };
      }).filter((group): group is QuotaSummaryGroup => group !== null),
    [scopedEntries, snapshotFor, now]
  );

  const handleLayoutChange = useCallback((next: CardLayout) => {
    setLayout(next);
    writeCardLayout(QUOTA_CARD_LAYOUT_KEY, next);
  }, []);

  const toggleExpandedCard = useCallback((key: string) => {
    setExpandedCards((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);
  const sortOptions = useMemo(
    () =>
      QUOTA_SORT_MODES.map((mode) => ({ value: mode, label: t(`quota_management.sort_${mode}`) })),
    [t]
  );

  // Page-wide, unlike the KPI strip: the header describes the whole credential set.
  const loadedCount = useMemo(
    () =>
      entries.filter(
        (entry) => quotaByType[entry.type][getQuotaCacheKey(entry.file)]?.status === 'success'
      ).length,
    [entries, quotaByType]
  );

  // 剪枝：文件列表落定后，各 provider 缓存只保留仍存在的凭证
  useEffect(() => {
    if (loading || error || filesGeneration !== sessionGeneration) return;
    const survivorsByType = new Map<QuotaProviderType, Set<string>>(
      QUOTA_TAB_ORDER.map((type) => [type, new Set<string>()])
    );
    entries.forEach((entry) => survivorsByType.get(entry.type)?.add(getQuotaCacheKey(entry.file)));

    QUOTA_TAB_ORDER.forEach((type) => {
      const survivors = survivorsByType.get(type) ?? new Set<string>();
      const setQuota = getQuotaSetter(QUOTA_ADAPTERS[type]);
      setQuota((prev) => {
        const staleKeys = Object.keys(prev).filter((name) => !survivors.has(name));
        if (staleKeys.length === 0) return prev;
        const next = { ...prev };
        staleKeys.forEach((name) => delete next[name]);
        return next;
      });
    });
  }, [entries, error, filesGeneration, loading, sessionGeneration]);

  /* ---------- 加载与操作 ---------- */

  const { batchLoading, loadQuota } = useQuotaBatchLoader();
  const { resettingQuotaName, refreshQuota, resetQuota } = useQuotaActions(
    disableControls,
    reloadFilesInBackground
  );

  const pendingRefreshRef = useRef<number | null>(null);
  const prevLoadingRef = useRef(loading);

  // 刷新本页额度：先重取文件列表，待其落定（loading 下降沿）再批量拉当前页额度
  const handleRefreshPage = useCallback(() => {
    if (disableControls) return;
    pendingRefreshRef.current = sessionGeneration;
    void loadFiles();
  }, [disableControls, loadFiles, sessionGeneration]);

  useEffect(() => {
    const wasLoading = prevLoadingRef.current;
    prevLoadingRef.current = loading;

    const requestedSession = pendingRefreshRef.current;
    if (requestedSession === null) return;
    if (requestedSession !== sessionGeneration) {
      pendingRefreshRef.current = null;
      return;
    }
    if (loading || !wasLoading) return;

    pendingRefreshRef.current = null;
    if (
      canRefreshQuotaAfterList(
        requestedSession,
        sessionGeneration,
        filesGeneration,
        Boolean(error),
        disableControls
      )
    ) {
      void loadQuota(pageItems);
    }
  }, [disableControls, error, filesGeneration, loading, loadQuota, pageItems, sessionGeneration]);

  useDevinQuotaAutoLoad(
    pageItems,
    disableControls ||
      loading ||
      batchLoading ||
      Boolean(error) ||
      filesGeneration !== sessionGeneration,
    loadQuota
  );

  const canUseActions = !disableControls && !loading && filesGeneration === sessionGeneration;

  // The timeline has no per-row "click to load", so it offers the page's unloaded
  // credentials as one batch. Same loader, same guards, as "refresh all".
  const unloadedOnPage = useMemo(
    () => pageItems.filter((entry) => (getQuota(entry)?.status ?? 'idle') === 'idle'),
    [pageItems, getQuota]
  );
  const loadUnloadedOnPage = useCallback(() => {
    if (!canUseActions) return;
    void loadQuota(unloadedOnPage);
  }, [canUseActions, loadQuota, unloadedOnPage]);

  /* ---------- 首屏卡片一次性级联入场 ----------
   * 首批数据渲染后立即翻转 cardsAnimated；已挂载的卡片在挂载时捕获过自己的
   * 延迟（QuotaCard 内 useState 初始化），后续切 tab/翻页/刷新新挂载的卡片
   * 拿到 null —— 不重播。 */

  const [cardsAnimated, setCardsAnimated] = useState(false);
  const enableCardEntrance = !cardsAnimated && !loading && pageItems.length > 0;
  useEffect(() => {
    if (enableCardEntrance) {
      setCardsAnimated(true);
    }
  }, [enableCardEntrance]);
  const cardEntranceDelay = (index: number): number | null => {
    if (!enableCardEntrance) return null;
    if (pageItems.length <= 1) return 0;
    return Math.round((index / (pageItems.length - 1)) * CARD_ENTRANCE_BUDGET_MS);
  };

  /* ---------- 渲染 ---------- */

  const renderCard = (entry: QuotaFileEntry, index: number) => {
    const key = entryKey(entry);
    return (
      <QuotaCard
        key={key}
        entry={entry}
        quota={getQuota(entry)}
        snapshot={snapshotFor(entry)}
        health={healthFor(entry)}
        resolvedTheme={resolvedTheme}
        maskEmails={!showEmails}
        canRefresh={canUseActions && !entry.file.disabled}
        resetting={resettingQuotaName === getQuotaCacheKey(entry.file)}
        entranceDelayMs={cardEntranceDelay(index)}
        creditOverageSharedCount={
          entry.type === 'codex'
            ? codexCreditOverageCounts.get(codexCreditOverageKey(entry.file) ?? '')
            : undefined
        }
        glance={layout === 'compact' ? !expandedCards.has(key) : undefined}
        onToggleGlance={() => toggleExpandedCard(key)}
        onRefresh={() => void refreshQuota(entry.file, QUOTA_ADAPTERS[entry.type])}
        onReset={() => resetQuota(entry.file, QUOTA_ADAPTERS[entry.type])}
      />
    );
  };

  const isEmpty = !loading && filteredEntries.length === 0;
  // The status filter is what emptied the list, not the tab or the search.
  const emptiedByHealthFilter = isEmpty && healthFilter !== 'all' && scopedEntries.length > 0;
  const loadUnloadedButton = (
    <Button
      variant="secondary"
      size="sm"
      onClick={loadUnloadedOnPage}
      disabled={!canUseActions || batchLoading}
    >
      {t('quota_management.timeline_load', { count: unloadedOnPage.length })}
    </Button>
  );

  return (
    <div className={styles.page} ref={revealRef}>
      <QuotaHeader
        totalCount={entries.length}
        loadedCount={loadedCount}
        refreshing={loading || batchLoading}
        disableControls={disableControls}
        onRefreshPage={handleRefreshPage}
        showEmails={showEmails}
        onToggleEmails={handleToggleEmails}
      />

      <section className={styles.workbench}>
        {/* 提供商导航与搜索工具栏分层，避免不同控件争夺视觉焦点。 */}
        <div className={styles.tabsRow} data-reveal>
          <ProviderTabs
            types={TAB_IDS}
            counts={tabCounts}
            active={tab}
            resolvedTheme={resolvedTheme}
            onChange={handleTabChange}
          />
        </div>

        {!loading && (
          <QuotaSummaryStrip groups={summaryGroups} resolvedTheme={resolvedTheme} now={now} />
        )}

        <QuotaKpiStrip
          counts={healthCounts}
          // A failed read is not a loaded quota: same meaning as the header's count.
          loadedCount={healthCounts.healthy + healthCounts.low + healthCounts.exhausted}
          value={healthFilter}
          onChange={handleHealthFilterChange}
        />

        <div className={styles.toolbar}>
          <div className={styles.search}>
            <IconSearch size={16} className={styles.searchIcon} aria-hidden="true" />
            <input
              ref={searchInputRef}
              className={styles.searchInput}
              type="search"
              value={search}
              onChange={(event) => handleSearchChange(event.target.value)}
              placeholder={t('quota_management.search_placeholder')}
              aria-label={t('quota_management.search_label')}
            />
            {search && (
              <button
                type="button"
                className={styles.clearSearch}
                aria-label={t('quota_management.search_clear')}
                title={t('quota_management.search_clear')}
                onClick={() => {
                  handleSearchChange('');
                  searchInputRef.current?.focus();
                }}
              >
                <IconX size={14} aria-hidden="true" />
              </button>
            )}
          </div>
          <div className={styles.viewControls}>
            <div className={styles.sort}>
              <Select
                value={sortMode}
                options={sortOptions}
                onChange={handleSortModeChange}
                ariaLabel={t('quota_management.sort_label')}
                size="sm"
              />
            </div>
            <QuotaViewSwitch value={view} onChange={handleViewChange} />
            {/* Layout only arranges cards; hidden rather than disabled in the other views. */}
            {view === 'cards' && <CardLayoutSwitch value={layout} onChange={handleLayoutChange} />}
          </div>
        </div>

        {error && (
          <div className={styles.errorBanner} role="alert">
            {error}
          </div>
        )}

        {loading ? (
          view !== 'cards' ? (
            <div className={styles.ledgerSkeleton} aria-hidden="true">
              {Array.from({ length: SKELETON_ROW_COUNT }, (_, index) => (
                <Skeleton key={index} height={64} rounded={10} />
              ))}
            </div>
          ) : (
            <div className={styles.grid} aria-hidden="true">
              {Array.from({ length: SKELETON_CARD_COUNT }, (_, index) => (
                <Skeleton key={index} height={168} rounded={14} />
              ))}
            </div>
          )
        ) : isEmpty ? (
          <EmptyState
            title={
              emptiedByHealthFilter
                ? t('quota_management.filter_empty_title', {
                    status: t(`quota_management.health_${healthFilter}`),
                  })
                : search.trim()
                  ? t('quota_management.search_empty_title')
                  : tab === 'all'
                    ? t('quota_management.empty_title')
                    : t(`${QUOTA_ADAPTERS[tab].i18nPrefix}.empty_title`)
            }
            description={
              emptiedByHealthFilter
                ? t('quota_management.filter_empty_desc')
                : search.trim()
                  ? t('quota_management.search_empty_desc')
                  : tab === 'all'
                    ? t('quota_management.empty_desc')
                    : t(`${QUOTA_ADAPTERS[tab].i18nPrefix}.empty_desc`)
            }
            action={
              emptiedByHealthFilter ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => handleHealthFilterChange('all')}
                >
                  {t('quota_management.filter_clear')}
                </Button>
              ) : search.trim() ? (
                <Button variant="secondary" size="sm" onClick={() => handleSearchChange('')}>
                  {t('quota_management.search_clear')}
                </Button>
              ) : tab === 'all' ? undefined : (
                <Button variant="secondary" size="sm" onClick={() => handleTabChange('all')}>
                  {t('auth_files.filter_all')}
                </Button>
              )
            }
          />
        ) : view === 'ledger' ? (
          <QuotaLedger
            entries={pageItems}
            quotaFor={getQuota}
            snapshotFor={snapshotFor}
            healthFor={healthFor}
            resolvedTheme={resolvedTheme}
            now={now}
            canUseActions={canUseActions}
            resettingName={resettingQuotaName}
            maskEmails={!showEmails}
            onRefresh={(entry) => void refreshQuota(entry.file, QUOTA_ADAPTERS[entry.type])}
            onReset={(entry) => resetQuota(entry.file, QUOTA_ADAPTERS[entry.type])}
          />
        ) : view === 'timeline' ? (
          // 时间线只比较当前页凭证，避免大量凭证一次性生成无界泳道。
          <QuotaTimeline
            entries={pageItems}
            quotaFor={getQuota}
            displayNameFor={displayNameFor}
            resolvedTheme={resolvedTheme}
            fallback={
              <EmptyState
                title={t('quota_management.timeline_empty_title')}
                description={t('quota_management.timeline_empty_desc')}
                action={unloadedOnPage.length > 0 ? loadUnloadedButton : undefined}
              />
            }
            footer={
              unloadedOnPage.length > 0 ? (
                <div className={styles.timelineNote}>
                  <span>
                    {t('quota_management.timeline_unloaded', { count: unloadedOnPage.length })}
                  </span>
                  {loadUnloadedButton}
                </div>
              ) : undefined
            }
          />
        ) : (
          // One container for every layout, so switching layouts never remounts the cards.
          <StackedColumns
            stacked={layout !== 'even'}
            className={layout === 'even' ? styles.grid : undefined}
            {...(layout === 'compact' ? QUOTA_COMPACT_COLUMNS : QUOTA_STACKED_COLUMNS)}
            items={pageItems.map((entry, index) => ({
              key: entryKey(entry),
              node: renderCard(entry, index),
              settled: getQuota(entry)?.status !== 'loading',
            }))}
          />
        )}

        {!loading && filteredEntries.length > QUOTA_PAGE_SIZE && (
          <div className={styles.pagination}>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPage(Math.max(1, currentPage - 1))}
              disabled={currentPage <= 1}
            >
              {t('auth_files.pagination_prev')}
            </Button>
            <div className={styles.pageInfo}>
              {t('auth_files.pagination_info', {
                current: currentPage,
                total: totalPages,
                count: filteredEntries.length,
              })}
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPage(Math.min(totalPages, currentPage + 1))}
              disabled={currentPage >= totalPages}
            >
              {t('auth_files.pagination_next')}
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}

/**
 * Ledger / Cards / Timeline: a radio group with the same keyboard model as
 * CardLayoutSwitch (arrow keys move the choice, one tab stop).
 */
function QuotaViewSwitch({
  value,
  onChange,
}: {
  value: QuotaViewMode;
  onChange: (view: QuotaViewMode) => void;
}) {
  const { t } = useTranslation();
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0;
    if (step === 0) return;
    event.preventDefault();
    const count = QUOTA_VIEW_MODES.length;
    const next = (QUOTA_VIEW_MODES.indexOf(value) + step + count) % count;
    onChange(QUOTA_VIEW_MODES[next]);
    optionRefs.current[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={t('quota_management.view_label')}
      className={styles.viewSwitch}
      onKeyDown={handleKeyDown}
    >
      {QUOTA_VIEW_MODES.map((option, index) => {
        const Icon = VIEW_ICONS[option];
        const checked = value === option;
        return (
          <button
            key={option}
            ref={(node) => {
              optionRefs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className={styles.viewOption}
            onClick={() => onChange(option)}
          >
            <Icon size={14} aria-hidden="true" />
            {t(`quota_management.view_${option}`)}
          </button>
        );
      })}
    </div>
  );
}
