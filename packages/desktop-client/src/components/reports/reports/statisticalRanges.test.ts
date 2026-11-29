import * as monthUtils from '@actual-app/core/shared/months';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as ranges from './statisticalRanges';

describe('statistical ranges', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  it('provides a resolver for statistical periods', () => {
    expect(Reflect.get(ranges, 'resolveStatisticalRange')).toEqual(
      expect.any(Function),
    );
  });
  it('provides a shared clock hook for dynamic statistical periods', () => {
    expect(Reflect.get(ranges, 'useStatisticalToday')).toEqual(
      expect.any(Function),
    );
  });
  it('updates subscribers at midnight and releases the shared timer', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59));
    const day = vi
      .spyOn(monthUtils, 'currentDay')
      .mockReturnValue('2026-12-31');
    const first = renderHook(() => ranges.useStatisticalToday());
    const second = renderHook(() => ranges.useStatisticalToday());
    expect(first.result.current).toBe('2026-12-31');
    expect(vi.getTimerCount()).toBe(1);
    day.mockReturnValue('2027-01-01');
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(first.result.current).toBe('2027-01-01');
    expect(second.result.current).toBe('2027-01-01');
    first.unmount();
    second.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('resolves month to date and completed months across years', () => {
    const resolve = Reflect.get(ranges, 'resolveStatisticalRange');
    expect(
      resolve(undefined, undefined, { type: 'month-to-date' }, '2026-11-29'),
    ).toEqual(['2026-11-01', '2026-11-29', 'static']);
    expect(
      resolve(
        undefined,
        undefined,
        { type: 'last-complete-months', months: 3 },
        '2026-01-15',
      ),
    ).toEqual(['2025-10-01', '2025-12-31', 'static']);
    expect(
      resolve(
        undefined,
        undefined,
        { type: 'last-complete-months', months: 0 },
        '2026-01-15',
      ),
    ).toBeNull();
    expect(
      resolve(
        undefined,
        undefined,
        { type: 'last-complete-months', months: Number.MAX_SAFE_INTEGER },
        '2026-01-15',
      ),
    ).toBeNull();
    expect(
      Reflect.apply(resolve, undefined, [
        undefined,
        undefined,
        null,
        '2026-01-15',
      ]),
    ).toBeNull();
  });
  it('builds inclusive sliding day and month windows using existing timeframes', () => {
    const makeRange = Reflect.get(ranges, 'makeStatisticalSlidingTimeFrame');
    expect(makeRange?.('days', 30, '2026-11-29')).toEqual({
      start: '2026-10-31',
      end: '2026-11-29',
      mode: 'sliding-window',
    });
    expect(makeRange?.('months', 3, '2026-11-29')).toEqual({
      start: '2026-09',
      end: '2026-11',
      mode: 'sliding-window',
    });
    expect(makeRange?.('days', 0, '2026-11-29')).toBeNull();
  });
});
