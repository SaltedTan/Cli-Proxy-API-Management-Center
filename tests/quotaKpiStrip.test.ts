/**
 * KPI strip markup: counts, the pressed filter, and names that do not rely on
 * colour. Static markup only — pressing a tile needs a browser.
 */

import { beforeAll, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from '@/i18n';
import { QuotaKpiStrip } from '@/features/quota/components/QuotaKpiStrip';
import {
  QUOTA_HEALTH_FILTERS,
  type QuotaHealthCounts,
  type QuotaHealthFilter,
} from '@/features/quota/health';

const counts: QuotaHealthCounts = {
  all: 12,
  healthy: 5,
  low: 2,
  exhausted: 1,
  error: 1,
  unloaded: 3,
  over_pace: 2,
};

const render = (value: QuotaHealthFilter, over: Partial<QuotaHealthCounts> = {}) =>
  renderToStaticMarkup(
    createElement(QuotaKpiStrip, {
      counts: { ...counts, ...over },
      loadedCount: 9,
      value,
      onChange: () => undefined,
    })
  );

/** Each tile as { filter, pressed, text }, in document order. */
const tiles = (markup: string) =>
  [...markup.matchAll(/<button type="button"[^>]*data-health="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g)]
    .filter((match) => !match[0].includes('data-info-tip'))
    .map((match) => ({
      filter: match[1],
      pressed: /aria-pressed="true"/.test(match[0]),
      text: match[2]
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    }));

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

describe('QuotaKpiStrip', () => {
  test('renders one tile per filter, in order, each with its label and count', () => {
    const rendered = tiles(render('all'));

    expect(rendered.map((tile) => tile.filter)).toEqual([...QUOTA_HEALTH_FILTERS]);
    expect(rendered.map((tile) => tile.text)).toEqual([
      'All 12 9/12 loaded',
      'Healthy 5',
      'Low 2',
      'Exhausted 1',
      'Error 1',
      'Not loaded 3',
      'Over pace 2',
    ]);
  });

  test('marks exactly the active filter as pressed', () => {
    for (const filter of QUOTA_HEALTH_FILTERS) {
      const pressed = tiles(render(filter)).filter((tile) => tile.pressed);
      expect(pressed.map((tile) => tile.filter)).toEqual([filter]);
    }
  });

  test('names the strip, the filter group and the proportion bar for assistive tech', () => {
    const markup = render('all');

    expect(markup).toContain(`<section aria-label="${i18n.t('quota_management.kpi_label')}"`);
    expect(markup).toContain(`role="group" aria-label="${i18n.t('quota_management.kpi_filter')}"`);
    // The bar is an image whose name spells the mix out, so it never depends on colour.
    expect(markup).toContain(
      'role="img" aria-label="Healthy 5, Low 2, Exhausted 1, Error 1, Not loaded 3"'
    );
  });

  test('the proportion bar draws only statuses that have credentials, sized by count', () => {
    const markup = render('all', { low: 0, error: 0 });
    const bar = markup.slice(markup.indexOf('role="img"'));
    const segments = [...bar.matchAll(/data-health="([^"]+)" style="flex-grow:(\d+)"/g)].map(
      (match) => [match[1], Number(match[2])]
    );

    expect(segments).toEqual([
      ['healthy', 5],
      ['exhausted', 1],
      ['unloaded', 3],
    ]);
    // Over pace overlaps the statuses, so it is never a segment.
    expect(bar).not.toContain('data-health="over_pace"');
  });

  test('an empty list still shows its tiles but no proportion bar', () => {
    const empty = Object.fromEntries(QUOTA_HEALTH_FILTERS.map((filter) => [filter, 0]));
    const markup = renderToStaticMarkup(
      createElement(QuotaKpiStrip, {
        counts: empty as QuotaHealthCounts,
        loadedCount: 0,
        value: 'all',
        onChange: () => undefined,
      })
    );

    expect(tiles(markup)).toHaveLength(QUOTA_HEALTH_FILTERS.length);
    expect(markup).not.toContain('role="img"');
    // Zero-count tiles are flagged so the stylesheet can dim them.
    expect(markup.match(/data-empty=""/g)).toHaveLength(QUOTA_HEALTH_FILTERS.length);
  });

  test('explains its thresholds in an InfoTip rather than a visible sentence', () => {
    const markup = render('all');
    const hint = i18n.t('quota_management.kpi_hint');

    expect(markup).toContain(`hidden="">${hint}</span>`);
    expect(markup.split(hint)).toHaveLength(2);
  });

  test.each(['zh-CN', 'zh-TW', 'ru', 'vi', 'ko', 'tr'])(
    'localizes every tile in %s',
    async (language) => {
      await i18n.changeLanguage(language);
      try {
        const rendered = tiles(render('all'));
        QUOTA_HEALTH_FILTERS.forEach((filter, index) => {
          const label = i18n.t(`quota_management.health_${filter}`);
          expect(label).not.toContain('quota_management.');
          expect(rendered[index].text.startsWith(label)).toBe(true);
        });
      } finally {
        await i18n.changeLanguage('en');
      }
    }
  );
});
