import { isValidYearMonthDay } from '@actual-app/core/shared/months';
import type {
  StatisticalOperation,
  StatisticalWidget,
} from '@actual-app/core/types/models';

// Amounts are integer cents. Percentiles use linear interpolation (as in the
// Monte Carlo report); variance and standard deviation describe the population.
// Hampel uses the crossover report's 1.4826 MAD scale. The moving average is
// over transactions in the last N calendar days of the selected range, and
// frequency divides by the inclusive length of that range in days or weeks.
export type StatisticalOptions = {
  operation: StatisticalOperation;
  amountMode?: NonNullable<StatisticalWidget['meta']>['amountMode'];
  weighting?: 'absolute' | 'equal';
  percentile?: number;
  quartile?: number;
  outlierMethod?: 'iqr' | 'hampel';
  outlierThreshold?: number;
  excludeOutliers?: boolean;
  windowDays?: number;
  startDate?: string;
  endDate?: string;
  frequencyUnit?: 'day' | 'week';
};

export function calculateStatistic(
  rows: { amount: number; date: string }[],
  options: StatisticalOptions,
): {
  values: number[];
  reason?:
    | 'no-transactions'
    | 'no-matching-amounts'
    | 'empty-window'
    | 'no-mode'
    | 'invalid-parameters'
    | 'all-excluded'
    | 'undefined';
  sample: {
    found: number;
    interpreted: number;
    outliers: number;
    excluded: number;
    used: number;
    inWindow: number;
    usedInWindow: number;
  };
} {
  const mode = options.amountMode ?? 'signed';
  const selected = rows
    .filter(row =>
      mode === 'expense'
        ? row.amount < 0
        : mode === 'income'
          ? row.amount > 0
          : true,
    )
    .map(row => ({
      ...row,
      amount:
        mode === 'absolute' || mode === 'expense'
          ? Math.abs(row.amount)
          : row.amount,
    }));
  const sorted = selected.map(row => row.amount).sort((a, b) => a - b);
  const sample = {
    found: rows.length,
    interpreted: selected.length,
    outliers: 0,
    excluded: 0,
    used: 0,
    inWindow: 0,
    usedInWindow: 0,
  };
  function calculate(): {
    values: number[];
    reason?:
      | 'no-transactions'
      | 'no-matching-amounts'
      | 'empty-window'
      | 'no-mode'
      | 'invalid-parameters'
      | 'all-excluded'
      | 'undefined';
  } {
    const threshold =
      options.outlierThreshold ??
      (options.outlierMethod === 'hampel' ? 3 : 1.5);
    if (
      (options.outlierMethod &&
        (!Number.isFinite(threshold) || threshold < 0)) ||
      sorted.some(value => !Number.isFinite(value))
    ) {
      return { values: [], reason: 'invalid-parameters' };
    }
    if (options.operation === 'outliers' && !options.outlierMethod) {
      return { values: [], reason: 'invalid-parameters' };
    }
    if (
      (options.operation === 'percentile' &&
        (!Number.isFinite(options.percentile ?? 50) ||
          (options.percentile ?? 50) < 0 ||
          (options.percentile ?? 50) > 100)) ||
      (options.operation === 'quartile' &&
        ![1, 2, 3].includes(options.quartile ?? 2)) ||
      (options.operation === 'movingAverage' &&
        (!Number.isInteger(options.windowDays ?? 7) ||
          (options.windowDays ?? 7) < 1 ||
          !isValidYearMonthDay(options.endDate ?? '')))
    ) {
      return { values: [], reason: 'invalid-parameters' };
    }
    const frequencyDays =
      (Date.parse(`${options.endDate}T00:00:00Z`) -
        Date.parse(`${options.startDate}T00:00:00Z`)) /
        86400000 +
      1;
    if (
      options.operation === 'frequency' &&
      (!isValidYearMonthDay(options.startDate ?? '') ||
        !isValidYearMonthDay(options.endDate ?? '') ||
        !Number.isFinite(frequencyDays) ||
        frequencyDays <= 0)
    ) {
      return { values: [], reason: 'invalid-parameters' };
    }
    if (!sorted.length) {
      if (options.operation === 'count' || options.operation === 'frequency') {
        return { values: [0] };
      }
      return {
        values: [],
        reason: rows.length ? 'no-matching-amounts' : 'no-transactions',
      };
    }

    const q1 = options.outlierMethod === 'iqr' ? percentile(sorted, 0.25) : 0;
    const q3 = options.outlierMethod === 'iqr' ? percentile(sorted, 0.75) : 0;
    const median =
      options.outlierMethod === 'hampel' ? percentile(sorted, 0.5) : 0;
    const mad =
      options.outlierMethod === 'hampel'
        ? percentile(
            sorted.map(value => Math.abs(value - median)).sort((a, b) => a - b),
            0.5,
          )
        : 0;
    const isOutlier = (value: number) =>
      options.outlierMethod === 'hampel'
        ? Math.abs(value - median) > threshold * 1.4826 * mad
        : value < q1 - threshold * (q3 - q1) ||
          value > q3 + threshold * (q3 - q1);
    const outlierCount = options.outlierMethod
      ? sorted.filter(isOutlier).length
      : 0;
    sample.outliers = outlierCount;
    sample.used = sorted.length;
    if (options.operation === 'outliers') return { values: [outlierCount] };
    const values =
      options.excludeOutliers && options.outlierMethod
        ? sorted.filter(value => !isOutlier(value))
        : sorted;
    sample.excluded = sorted.length - values.length;
    sample.used = values.length;
    if (options.operation === 'count') return { values: [values.length] };
    if (options.operation === 'frequency') {
      return {
        values: [
          (values.length / frequencyDays) *
            (options.frequencyUnit === 'week' ? 7 : 1),
        ],
      };
    }
    if (options.operation === 'movingAverage') {
      const end = Date.parse(`${options.endDate}T00:00:00Z`);
      const windowDays = options.windowDays ?? 7;
      const windowBeforeOutliers = selected.filter(row => {
        const day = Date.parse(`${row.date}T00:00:00Z`);
        return day <= end && day > end - windowDays * 86400000;
      });
      const window =
        options.excludeOutliers && options.outlierMethod
          ? windowBeforeOutliers.filter(row => !isOutlier(row.amount))
          : windowBeforeOutliers;
      sample.inWindow = windowBeforeOutliers.length;
      sample.usedInWindow = window.length;
      sample.used = window.length;
      if (!window.length) {
        return {
          values: [],
          reason:
            windowBeforeOutliers.length || !values.length
              ? 'all-excluded'
              : 'empty-window',
        };
      }
      return finiteResult(
        window.reduce((sum, row) => sum + row.amount, 0) / window.length,
      );
    }
    if (!values.length) return { values: [], reason: 'all-excluded' };
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    let result: number;
    switch (options.operation) {
      case 'mean':
        result = mean;
        break;
      case 'weightedMean': {
        if (options.weighting === 'equal') return finiteResult(mean);
        const weight = values.reduce((sum, value) => sum + Math.abs(value), 0);
        return finiteResult(
          values.reduce((sum, value) => sum + value * Math.abs(value), 0) /
            weight,
        );
      }
      case 'median':
        result = percentile(values, 0.5);
        break;
      case 'min':
        result = values[0];
        break;
      case 'max':
        result = values[values.length - 1];
        break;
      case 'range':
        result = values[values.length - 1] - values[0];
        break;
      case 'iqr':
        result = percentile(values, 0.75) - percentile(values, 0.25);
        break;
      case 'variance':
      case 'stddev': {
        const variance =
          values.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
          values.length;
        result =
          options.operation === 'variance' ? variance : Math.sqrt(variance);
        break;
      }
      case 'percentile':
      case 'quartile': {
        const p =
          options.operation === 'percentile'
            ? (options.percentile ?? 50) / 100
            : (options.quartile ?? 2) / 4;
        result = percentile(values, p);
        break;
      }
      case 'mode': {
        const counts = new Map<number, number>();
        for (const value of values) {
          counts.set(value, (counts.get(value) ?? 0) + 1);
        }
        let max = 0;
        for (const count of counts.values()) max = Math.max(max, count);
        return {
          values:
            max === 1
              ? []
              : [...counts]
                  .filter(([, count]) => count === max)
                  .map(([value]) => value),
          ...(max === 1 && { reason: 'no-mode' as const }),
        };
      }
      default:
        return { values: [], reason: 'invalid-parameters' };
    }
    return finiteResult(result);
  }
  return { ...calculate(), sample };
}

function finiteResult(result: number): {
  values: number[];
  reason?: 'undefined';
} {
  return Number.isFinite(result)
    ? { values: [result] }
    : { values: [], reason: 'undefined' };
}

// Linear interpolation between adjacent ranks, matching Monte Carlo reports.
function percentile(sorted: number[], p: number): number {
  const position = (sorted.length - 1) * p;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}
