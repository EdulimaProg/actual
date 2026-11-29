import { describe, expect, it } from 'vitest';

import { calculateStatistic } from './statistics';

const rows = (values: number[]) =>
  values.map((amount, index) => ({
    amount,
    date: `2024-01-${String(index + 1).padStart(2, '0')}`,
  }));

describe('calculateStatistic', () => {
  it('rejects impossible calendar dates for frequency and moving averages', () => {
    expect(
      calculateStatistic([], {
        operation: 'frequency',
        startDate: '2023-02-29',
        endDate: '2023-03-01',
      }).reason,
    ).toBe('invalid-parameters');
    expect(
      calculateStatistic(rows([100]), {
        operation: 'movingAverage',
        endDate: '2023-02-29',
      }).reason,
    ).toBe('invalid-parameters');
  });
  it('distinguishes a query with no rows from rows excluded by monetary interpretation', () => {
    expect(
      calculateStatistic([], { operation: 'mean', amountMode: 'expense' })
        .reason,
    ).toBe('no-transactions');
    expect(
      calculateStatistic(rows([100]), {
        operation: 'mean',
        amountMode: 'expense',
      }).reason,
    ).toBe('no-matching-amounts');
  });
  it('reports selected, detected, excluded and moving-window sample sizes', () => {
    const data = rows([-100, -100, -100, -100, -10000, 500]);
    const result = calculateStatistic(data, {
      operation: 'movingAverage',
      amountMode: 'expense',
      outlierMethod: 'iqr',
      excludeOutliers: true,
      windowDays: 2,
      endDate: '2024-01-06',
    });
    expect(result.sample).toEqual({
      found: 6,
      interpreted: 5,
      outliers: 1,
      excluded: 1,
      used: 0,
      inWindow: 1,
      usedInWindow: 0,
    });
    expect(data[4].amount).toBe(-10000);
  });

  it('distinguishes detected outliers from excluded outliers', () => {
    const result = calculateStatistic(rows([100, 100, 100, 100, 10000]), {
      operation: 'mean',
      outlierMethod: 'iqr',
    });
    expect(result.sample).toMatchObject({
      found: 5,
      interpreted: 5,
      outliers: 1,
      excluded: 0,
      used: 5,
    });
  });
  it('counts moving-window observations even when all values were excluded', () => {
    const result = calculateStatistic(rows([0, 100]), {
      operation: 'movingAverage',
      outlierMethod: 'iqr',
      outlierThreshold: 0,
      excludeOutliers: true,
      windowDays: 2,
      endDate: '2024-01-02',
    });
    expect(result.reason).toBe('all-excluded');
    expect(result.sample).toMatchObject({ inWindow: 2, usedInWindow: 0 });
  });
  it('returns zero for an empty count and valid frequency without masking invalid dates', () => {
    expect(calculateStatistic([], { operation: 'count' }).values).toEqual([0]);
    expect(
      calculateStatistic([], {
        operation: 'frequency',
        startDate: '2024-01-01',
        endDate: '2024-01-31',
      }).values,
    ).toEqual([0]);
    expect(
      calculateStatistic([], {
        operation: 'frequency',
        startDate: '2024-02-01',
        endDate: '2024-01-01',
      }).reason,
    ).toBe('invalid-parameters');
    expect(calculateStatistic([], { operation: 'mean' }).values).toEqual([]);
    expect(
      calculateStatistic([], { operation: 'outliers', outlierMethod: 'iqr' })
        .reason,
    ).toBe('no-transactions');
  });

  it('returns zero count and frequency when every observation is excluded', () => {
    const options = {
      outlierMethod: 'iqr' as const,
      outlierThreshold: 0,
      excludeOutliers: true,
    };
    expect(
      calculateStatistic(rows([0, 100]), { ...options, operation: 'count' })
        .values,
    ).toEqual([0]);
    expect(
      calculateStatistic(rows([0, 100]), {
        ...options,
        operation: 'frequency',
        startDate: '2024-01-01',
        endDate: '2024-01-02',
      }).values,
    ).toEqual([0]);
    expect(
      calculateStatistic(rows([0, 100]), { ...options, operation: 'mean' })
        .reason,
    ).toBe('all-excluded');
  });
  it.each([
    ['min', 1200],
    ['max', 2500],
    ['median', 1300],
    ['mean', 5000 / 3],
    ['percentile', 2260],
    ['count', 3],
  ] as const)('calculates expense costs for %s', (operation, expected) => {
    const result = calculateStatistic(rows([-1200, -1300, -2500]), {
      operation,
      amountMode: 'expense',
      percentile: 90,
    });
    expect(result.values[0]).toBeCloseTo(expected);
  });

  it('selects monetary modes before statistics without mutating transactions', () => {
    const data = rows([-1200, -1300, 500, 0]);
    expect(calculateStatistic(data, { operation: 'min' }).values).toEqual([
      -1300,
    ]);
    expect(
      calculateStatistic(data, { operation: 'mean', amountMode: 'absolute' })
        .values,
    ).toEqual([750]);
    expect(
      calculateStatistic(data, { operation: 'count', amountMode: 'income' })
        .values,
    ).toEqual([1]);
    expect(
      calculateStatistic(data, { operation: 'max', amountMode: 'income' })
        .values,
    ).toEqual([500]);
    expect(data.map(row => row.amount)).toEqual([-1200, -1300, 500, 0]);
  });

  it('uses transformed values for moving averages and outlier detection', () => {
    const data = rows([-100, -100, -100, -100, -10000, 100000]);
    expect(
      calculateStatistic(data, {
        operation: 'outliers',
        amountMode: 'expense',
        outlierMethod: 'iqr',
      }).values,
    ).toEqual([1]);
    expect(
      calculateStatistic(data, {
        operation: 'movingAverage',
        amountMode: 'expense',
        endDate: '2024-01-06',
        windowDays: 7,
        outlierMethod: 'iqr',
        excludeOutliers: true,
      }).values,
    ).toEqual([100]);
  });

  it('calculates modes, deviation and frequency over expense costs', () => {
    const data = rows([-100, -100, -300, 500]);
    expect(
      calculateStatistic(data, { operation: 'mode', amountMode: 'expense' })
        .values,
    ).toEqual([100]);
    expect(
      calculateStatistic(data, { operation: 'stddev', amountMode: 'expense' })
        .values[0],
    ).toBeCloseTo(Math.sqrt(80000 / 9));
    expect(
      calculateStatistic(data, {
        operation: 'frequency',
        amountMode: 'expense',
        startDate: '2024-01-01',
        endDate: '2024-01-03',
      }).values,
    ).toEqual([1]);
  });

  it('does not exclude detected outliers unless requested', () => {
    const data = rows([-100, -100, -100, -100, -10000, 50000]);
    expect(
      calculateStatistic(data, {
        operation: 'count',
        amountMode: 'expense',
        outlierMethod: 'iqr',
      }).values,
    ).toEqual([5]);
    expect(
      calculateStatistic(data, {
        operation: 'count',
        amountMode: 'expense',
        outlierMethod: 'iqr',
        excludeOutliers: true,
      }).values,
    ).toEqual([4]);
  });

  it('reports distinct reasons for empty and undefined results', () => {
    expect(calculateStatistic([], { operation: 'mean' }).reason).toBe(
      'no-transactions',
    );
    expect(calculateStatistic(rows([1, 2]), { operation: 'mode' }).reason).toBe(
      'no-mode',
    );
    expect(
      calculateStatistic(rows([1]), {
        operation: 'movingAverage',
        endDate: '2024-02-01',
        windowDays: 2,
      }).reason,
    ).toBe('empty-window');
    expect(
      calculateStatistic(rows([1]), {
        operation: 'percentile',
        percentile: 101,
      }).reason,
    ).toBe('invalid-parameters');
    expect(
      calculateStatistic(rows([0, 100]), {
        operation: 'mean',
        outlierMethod: 'iqr',
        outlierThreshold: 0,
        excludeOutliers: true,
      }).reason,
    ).toBe('all-excluded');
    expect(
      calculateStatistic(rows([0]), { operation: 'weightedMean' }).reason,
    ).toBe('undefined');
  });

  it('validates statistical parameters even when no transactions match', () => {
    expect(
      calculateStatistic([], { operation: 'percentile', percentile: 101 })
        .reason,
    ).toBe('invalid-parameters');
    expect(
      calculateStatistic([], {
        operation: 'movingAverage',
        endDate: '2024-01-01',
        windowDays: 0,
      }).reason,
    ).toBe('invalid-parameters');
  });

  it('does not return non-finite weighted or moving averages', () => {
    const data = rows([1e308, 1e308]);
    expect(calculateStatistic(data, { operation: 'weightedMean' }).reason).toBe(
      'undefined',
    );
    expect(
      calculateStatistic(data, {
        operation: 'weightedMean',
        weighting: 'equal',
      }).reason,
    ).toBe('undefined');
    expect(
      calculateStatistic(data, {
        operation: 'movingAverage',
        endDate: '2024-01-02',
      }).reason,
    ).toBe('undefined');
  });

  it('distinguishes values excluded from a moving window by outlier filtering', () => {
    const data = [
      { date: '2024-01-01', amount: 100 },
      { date: '2024-01-02', amount: 100 },
      { date: '2024-01-03', amount: 100 },
      { date: '2024-01-04', amount: 10000 },
    ];
    expect(
      calculateStatistic(data, {
        operation: 'movingAverage',
        windowDays: 1,
        endDate: '2024-01-04',
        outlierMethod: 'iqr',
        excludeOutliers: true,
      }).reason,
    ).toBe('all-excluded');
  });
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
