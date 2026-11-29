import { describe, expect, it } from 'vitest';

import { calculateStatistic } from './statistics';

const rows = (values: number[]) =>
  values.map((amount, index) => ({
    amount,
    date: `2024-01-${String(index + 1).padStart(2, '0')}`,
  }));

describe('calculateStatistic', () => {
  it.each([
    ['mean', [100, 200, 300], 200],
    ['median', [100, 200, 300], 200],
    ['median', [100, 200], 150],
    ['min', [-100, 0, 300], -100],
    ['max', [-100, 0, 300], 300],
    ['range', [-100, 0, 300], 400],
    ['count', [100, 200, 300], 3],
    ['variance', [100, 200, 300], 6666.666666666667],
    ['stddev', [100, 200, 300], Math.sqrt(6666.666666666667)],
    ['iqr', [100, 200, 300, 400], 150],
  ] as const)(
    '%s returns the expected value',
    (operation, values, expected) => {
      expect(
        calculateStatistic(rows([...values]), { operation }).values[0],
      ).toBeCloseTo(expected);
    },
  );

  it('interpolates percentiles and quartiles', () => {
    expect(
      calculateStatistic(rows([100, 200, 300, 400]), {
        operation: 'percentile',
        percentile: 25,
      }).values,
    ).toEqual([175]);
    expect(
      calculateStatistic(rows([100, 200, 300, 400]), {
        operation: 'quartile',
        quartile: 3,
      }).values,
    ).toEqual([325]);
  });

  it('returns all modes and no mode when every value is unique', () => {
    expect(
      calculateStatistic(rows([1, 1, 2, 2, 3]), { operation: 'mode' }).values,
    ).toEqual([1, 2]);
    expect(
      calculateStatistic(rows([1, 2, 3]), { operation: 'mode' }).values,
    ).toEqual([]);
  });

  it('detects and excludes outliers without changing the original rows', () => {
    const data = rows([100, 100, 100, 100, 10000]);
    expect(
      calculateStatistic(data, {
        operation: 'outliers',
        outlierMethod: 'iqr',
        outlierThreshold: 1.5,
      }).values,
    ).toEqual([1]);
    expect(
      calculateStatistic(data, {
        operation: 'mean',
        outlierMethod: 'hampel',
        outlierThreshold: 3,
        excludeOutliers: true,
      }).values,
    ).toEqual([100]);
    expect(data).toHaveLength(5);
    expect(data[4].amount).toBe(10000);
  });

  it('does not report an outlier count when detection is disabled', () => {
    expect(
      calculateStatistic(rows([1, 2, 100]), { operation: 'outliers' }).values,
    ).toEqual([]);
  });

  it('returns undefined results for empty inputs and invalid parameters', () => {
    expect(calculateStatistic([], { operation: 'mean' }).values).toEqual([]);
    expect(
      calculateStatistic(rows([1]), {
        operation: 'percentile',
        percentile: 101,
      }).values,
    ).toEqual([]);
  });

  it('uses absolute transaction amounts as weights', () => {
    expect(
      calculateStatistic(rows([100, 300]), { operation: 'weightedMean' })
        .values,
    ).toEqual([250]);
    expect(
      calculateStatistic(rows([0, 0]), { operation: 'weightedMean' }).values,
    ).toEqual([]);
  });

  it('supports equal weights', () => {
    expect(
      calculateStatistic(rows([100, 300]), {
        operation: 'weightedMean',
        weighting: 'equal',
      }).values,
    ).toEqual([200]);
  });

  it('uses the last calendar days of the selected interval for a moving average', () => {
    const data = [
      { date: '2024-01-01', amount: 100 },
      { date: '2024-01-09', amount: 300 },
      { date: '2024-01-10', amount: 500 },
    ];
    expect(
      calculateStatistic(data, {
        operation: 'movingAverage',
        windowDays: 2,
        endDate: '2024-01-10',
      }).values,
    ).toEqual([400]);
  });

  it('calculates frequency per day or week over the inclusive selected interval', () => {
    const data = rows([1, 2]);
    expect(
      calculateStatistic(data, {
        operation: 'frequency',
        frequencyUnit: 'week',
        startDate: '2024-01-01',
        endDate: '2024-01-14',
      }).values,
    ).toEqual([1]);
  });

  it('rejects an invalid frequency interval even with no transactions', () => {
    expect(
      calculateStatistic([], {
        operation: 'frequency',
        startDate: '2024-02-01',
        endDate: '2024-01-01',
      }).values,
    ).toEqual([]);
  });

  it('handles repeated values, negative values, and invalid outlier parameters', () => {
    expect(
      calculateStatistic(rows([-300, -300, -300]), { operation: 'stddev' })
        .values,
    ).toEqual([0]);
    expect(
      calculateStatistic(rows([-300, -300, -300]), { operation: 'mode' })
        .values,
    ).toEqual([-300]);
    expect(
      calculateStatistic(rows([1, 2]), {
        operation: 'mean',
        outlierMethod: 'iqr',
        outlierThreshold: -1,
      }).values,
    ).toEqual([]);
  });

  it('ignores an inactive outlier threshold', () => {
    expect(
      calculateStatistic(rows([100, 300]), {
        operation: 'mean',
        outlierThreshold: -1,
      }).values,
    ).toEqual([200]);
  });

  it('does not substitute zero when filtering removes every value', () => {
    expect(
      calculateStatistic(rows([0, 100]), {
        operation: 'mean',
        outlierMethod: 'iqr',
        outlierThreshold: 0,
        excludeOutliers: true,
      }).values,
    ).toEqual([]);
  });

  it('handles large datasets without overflowing the call stack', () => {
    const data = Array.from({ length: 200000 }, (_, amount) => ({
      amount,
      date: '2024-01-01',
    }));
    expect(calculateStatistic(data, { operation: 'mode' }).values).toEqual([]);
  });
});
