import { useLayoutEffect } from 'react';
import type { ReactNode } from 'react';

import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TestProviders } from '#mocks';

import { StatisticalCard } from './StatisticalCard';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  liveQuery: vi.fn(),
  day: '2017-01-01',
}));

vi.mock('@actual-app/core/platform/client/connection', () => ({
  send: mocks.send,
}));
vi.mock('#queries/liveQuery', () => ({ liveQuery: mocks.liveQuery }));
vi.mock('#components/reports/ReportCard', () => ({
  ReportCard: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('#hooks/useFormat', () => ({
  useFormat: () => (value: number) => `${value}.00`,
}));
vi.mock('./statisticalRanges', async importOriginal => ({
  ...(await importOriginal()),
  useStatisticalToday: () => mocks.day,
}));

describe('StatisticalCard query safety', () => {
  beforeEach(() => {
    mocks.send.mockReset();
    mocks.day = '2017-01-01';
    mocks.liveQuery.mockReset();
    mocks.liveQuery.mockReturnValue({ unsubscribe: vi.fn() });
  });

  it('does not query with silently dropped invalid conditions', async () => {
    mocks.send.mockResolvedValue({
      filters: [],
      errors: ['invalid-condition'],
    });
    render(
      <TestProviders>
        <StatisticalCard widgetId="card" meta={{}} onMetaChange={vi.fn()} />
      </TestProviders>,
    );
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(mocks.liveQuery).not.toHaveBeenCalled();
    expect(screen.getByText('Invalid transaction filters')).toBeInTheDocument();
  });

  it('shows optional sample information for the transactions actually queried', async () => {
    mocks.send.mockResolvedValue({ filters: [], errors: [] });
    mocks.liveQuery.mockImplementation((_query, { onData }) => {
      queueMicrotask(() => onData([{ amount: -100, date: '2017-01-01' }]));
      return { unsubscribe: vi.fn() };
    });
    render(
      <TestProviders>
        <StatisticalCard
          widgetId="card"
          meta={{ showSampleInfo: true }}
          onMetaChange={vi.fn()}
        />
      </TestProviders>,
    );
    expect(await screen.findByText(/Transactions found/)).toBeInTheDocument();
  });

  it('formats transaction counts as integers', async () => {
    mocks.send.mockResolvedValue({ filters: [], errors: [] });
    mocks.liveQuery.mockImplementation((_query, { onData }) => {
      queueMicrotask(() => onData([{ amount: -100, date: '2017-01-01' }]));
      return { unsubscribe: vi.fn() };
    });
    render(
      <TestProviders>
        <StatisticalCard
          widgetId="card"
          meta={{ operation: 'count' }}
          onMetaChange={vi.fn()}
        />
      </TestProviders>,
    );
    expect(await screen.findByText('1')).toBeInTheDocument();
  });

  it('uses the moving window sample for the small sample warning', async () => {
    mocks.send.mockResolvedValue({ filters: [], errors: [] });
    mocks.liveQuery.mockImplementation((_query, { onData }) => {
      queueMicrotask(() =>
        onData([
          { amount: -100, date: '2016-12-01' },
          { amount: -200, date: '2016-12-02' },
          { amount: -300, date: '2017-01-01' },
        ]),
      );
      return { unsubscribe: vi.fn() };
    });
    render(
      <TestProviders>
        <StatisticalCard
          widgetId="card"
          meta={{
            operation: 'movingAverage',
            windowDays: 1,
            showLowSampleWarning: true,
            minSampleSize: 2,
          }}
          onMetaChange={vi.fn()}
        />
      </TestProviders>,
    );
    expect(await screen.findByText('Small sample')).toBeInTheDocument();
  });

  it('uses the same resolved completed-month period on the dashboard', async () => {
    mocks.send.mockResolvedValue({ filters: [], errors: [] });
    render(
      <TestProviders>
        <StatisticalCard
          widgetId="card"
          meta={{
            statisticalPeriod: { type: 'last-complete-months', months: 1 },
          }}
          onMetaChange={vi.fn()}
        />
      </TestProviders>,
    );
    expect(
      await screen.findByText('2016-12-01 – 2016-12-31'),
    ).toBeInTheDocument();
  });

  it('refreshes a month-to-date card when the current day changes', () => {
    mocks.send.mockResolvedValue({ filters: [], errors: [] });
    const card = () => (
      <TestProviders>
        <StatisticalCard
          widgetId="card"
          meta={{ statisticalPeriod: { type: 'month-to-date' } }}
          onMetaChange={vi.fn()}
        />
      </TestProviders>
    );
    const view = render(card());
    expect(screen.getByText('2017-01-01 – 2017-01-01')).toBeInTheDocument();
    mocks.day = '2017-01-02';
    view.rerender(card());
    expect(screen.getByText('2017-01-01 – 2017-01-02')).toBeInTheDocument();
  });

  it('shows the sample when every amount was excluded', async () => {
    mocks.send.mockResolvedValue({ filters: [], errors: [] });
    mocks.liveQuery.mockImplementation((_query, { onData }) => {
      queueMicrotask(() =>
        onData([
          { amount: 0, date: '2017-01-01' },
          { amount: 100, date: '2017-01-01' },
        ]),
      );
      return { unsubscribe: vi.fn() };
    });
    render(
      <TestProviders>
        <StatisticalCard
          widgetId="card"
          meta={{
            showSampleInfo: true,
            outlierMethod: 'iqr',
            outlierThreshold: 0,
            excludeOutliers: true,
          }}
          onMetaChange={vi.fn()}
        />
      </TestProviders>,
    );
    expect(await screen.findByText(/All values excluded/)).toBeInTheDocument();
    expect(await screen.findByText(/Transactions found/)).toBeInTheDocument();
  });

  it('never displays an earlier query result after the period changes', async () => {
    mocks.send.mockResolvedValue({ filters: [], errors: [] });
    const callbacks: Array<(rows: { amount: number; date: string }[]) => void> =
      [];
    mocks.liveQuery.mockImplementation((_query, { onData }) => {
      callbacks.push(onData);
      return { unsubscribe: vi.fn() };
    });
    const view = render(
      <TestProviders>
        <StatisticalCard
          widgetId="card"
          meta={{
            timeFrame: { start: '2016-01', end: '2016-01', mode: 'static' },
          }}
          onMetaChange={vi.fn()}
        />
      </TestProviders>,
    );
    await waitFor(() => expect(callbacks).toHaveLength(1));
    act(() => callbacks[0]([{ amount: 111, date: '2016-01-01' }]));
    expect(screen.getByText('111.00')).toBeInTheDocument();
    view.rerender(
      <TestProviders>
        <StatisticalCard
          widgetId="card"
          meta={{
            timeFrame: { start: '2016-02', end: '2016-02', mode: 'static' },
          }}
          onMetaChange={vi.fn()}
        />
      </TestProviders>,
    );
    await waitFor(() => expect(callbacks).toHaveLength(2));
    act(() => callbacks[0]([{ amount: 999, date: '2016-01-01' }]));
    expect(screen.queryByText('111.00')).not.toBeInTheDocument();
    expect(screen.queryByText('999.00')).not.toBeInTheDocument();
    act(() => callbacks[1]([{ amount: 222, date: '2016-02-01' }]));
    expect(screen.getByText('222.00')).toBeInTheDocument();
  });

  it('does not commit an old result alongside a newly selected period', async () => {
    mocks.send.mockResolvedValue({ filters: [], errors: [] });
    const callbacks: Array<(rows: { amount: number; date: string }[]) => void> =
      [];
    mocks.liveQuery.mockImplementation((_query, { onData }) => {
      callbacks.push(onData);
      return { unsubscribe: vi.fn() };
    });
    const seen: boolean[] = [];
    function Probe({ period }: { period: string }) {
      useLayoutEffect(() => {
        seen.push(document.body.textContent?.includes('111.00') ?? false);
      }, [period]);
      return null;
    }
    const card = (period: string) => (
      <TestProviders>
        <StatisticalCard
          widgetId="card"
          meta={{ timeFrame: { start: period, end: period, mode: 'static' } }}
          onMetaChange={vi.fn()}
        />
        <Probe period={period} />
      </TestProviders>
    );
    const view = render(card('2016-01'));
    await waitFor(() => expect(callbacks).toHaveLength(1));
    act(() => callbacks[0]([{ amount: 111, date: '2016-01-01' }]));
    view.rerender(card('2016-02'));
    expect(seen.at(-1)).toBe(false);
  });
});
