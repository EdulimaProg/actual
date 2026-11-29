import type { StatisticalOperation } from '@actual-app/core/types/models';

// Amounts are integer cents. Percentiles use linear interpolation (as in the
// Monte Carlo report); variance and standard deviation describe the population.
// Hampel uses the crossover report's 1.4826 MAD scale. The moving average is
// over transactions in the last N calendar days of the selected range, and
// frequency divides by the inclusive length of that range in days or weeks.
export type StatisticalOptions = {
  operation: StatisticalOperation;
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
): { values: number[] } {
  const sorted = rows.map(row => row.amount).sort((a, b) => a - b);
  const threshold =
    options.outlierThreshold ?? (options.outlierMethod === 'hampel' ? 3 : 1.5);
  if (
    (options.outlierMethod && (!Number.isFinite(threshold) || threshold < 0)) ||
    sorted.some(value => !Number.isFinite(value))
  ) {
    return { values: [] };
  }
  if (options.operation === 'outliers' && !options.outlierMethod) {
    return { values: [] };
  }
  const frequencyDays =
    (Date.parse(`${options.endDate}T00:00:00Z`) -
      Date.parse(`${options.startDate}T00:00:00Z`)) /
      86400000 +
    1;
  if (
    options.operation === 'frequency' &&
    (!Number.isFinite(frequencyDays) || frequencyDays <= 0)
  ) {
    return { values: [] };
  }
  if (!sorted.length) {
    return {
      values:
        options.operation === 'count' ||
        options.operation === 'outliers' ||
        options.operation === 'frequency'
          ? [0]
          : [],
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
  if (options.operation === 'outliers') return { values: [outlierCount] };
  const values =
    options.excludeOutliers && options.outlierMethod
      ? sorted.filter(value => !isOutlier(value))
      : sorted;
  if (options.operation === 'count') return { values: [values.length] };
  if (options.operation === 'frequency') {
    return {
      values: [
        (values.length / frequencyDays) *
          (options.frequencyUnit === 'week' ? 7 : 1),
      ],
    };
  }
  if (!values.length) return { values: [] };
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  let result: number;
  switch (options.operation) {
    case 'mean':
      result = mean;
      break;
    case 'weightedMean': {
      if (options.weighting === 'equal') return { values: [mean] };
      const weight = values.reduce((sum, value) => sum + Math.abs(value), 0);
      return {
        values: weight
          ? [
              values.reduce((sum, value) => sum + value * Math.abs(value), 0) /
                weight,
            ]
          : [],
      };
    }
    case 'movingAverage': {
      const end = Date.parse(`${options.endDate}T00:00:00Z`);
      const windowDays = options.windowDays ?? 7;
      if (
        !Number.isInteger(windowDays) ||
        windowDays < 1 ||
        !Number.isFinite(end)
      ) {
        return { values: [] };
      }
      const window = rows.filter(row => {
        const day = Date.parse(`${row.date}T00:00:00Z`);
        return (
          day <= end &&
          day > end - windowDays * 86400000 &&
          !(
            options.excludeOutliers &&
            options.outlierMethod &&
            isOutlier(row.amount)
          )
        );
      });
      return {
        values: window.length
          ? [window.reduce((sum, row) => sum + row.amount, 0) / window.length]
          : [],
      };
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
      if (
        !Number.isFinite(p) ||
        p < 0 ||
        p > 1 ||
        (options.operation === 'quartile' &&
          ![1, 2, 3].includes(options.quartile ?? 2))
      ) {
        return { values: [] };
      }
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
      };
    }
    default:
      return { values: [] };
  }
  return { values: [result] };
}

// Linear interpolation between adjacent ranks, matching Monte Carlo reports.
function percentile(sorted: number[], p: number): number {
  const position = (sorted.length - 1) * p;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}
