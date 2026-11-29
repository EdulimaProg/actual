import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import { Button } from '@actual-app/components/button';
import { useResponsive } from '@actual-app/components/hooks/useResponsive';
import { Input } from '@actual-app/components/input';
import { theme } from '@actual-app/components/theme';
import { View } from '@actual-app/components/view';
import { send } from '@actual-app/core/platform/client/connection';
import * as monthUtils from '@actual-app/core/shared/months';
import { q } from '@actual-app/core/shared/query';
import {
  getNumberFormat,
  parseNumberFormat,
} from '@actual-app/core/shared/util';
import type {
  StatisticalOperation,
  StatisticalWidget,
  TimeFrame,
} from '@actual-app/core/types/models';

import { FinancialText } from '#components/FinancialText';
import { Page, PageHeader } from '#components/Page';
import { PrivacyFilter } from '#components/PrivacyFilter';
import { DateRange } from '#components/reports/DateRange';
import { buildDateRangePresets } from '#components/reports/dateRangePresets';
import { Header } from '#components/reports/Header';
import { LoadingIndicator } from '#components/reports/LoadingIndicator';
import { ReportCard } from '#components/reports/ReportCard';
import { ReportCardName } from '#components/reports/ReportCardName';
import { ReportCardValueSkeleton } from '#components/reports/ReportCardValueSkeleton';
import { calculateTimeRange } from '#components/reports/reportRanges';
import { FieldSelect } from '#components/rules/RuleEditor';
import { useDashboardWidget } from '#hooks/useDashboardWidget';
import { useFormat } from '#hooks/useFormat';
import { usePrivacyMode } from '#hooks/usePrivacyMode';
import { useRuleConditionFilters } from '#hooks/useRuleConditionFilters';
import { useSyncedPref } from '#hooks/useSyncedPref';
import { liveQuery } from '#queries/liveQuery';
import { useUpdateDashboardWidgetMutation } from '#reports/mutations';

import {
  makeStatisticalSlidingTimeFrame,
  resolveStatisticalRange,
  useStatisticalToday,
} from './statisticalRanges';
import { calculateStatistic } from './statistics';

type Meta = NonNullable<StatisticalWidget['meta']>;
type Row = { amount: number; date: string };
const EMPTY_CONDITIONS: NonNullable<Meta['conditions']> = [];
const defaultTimeFrame = (): TimeFrame => ({
  start: monthUtils.dayFromDate(monthUtils.currentMonth()),
  end: monthUtils.currentDay(),
  mode: 'sliding-window',
});

function useOperations(): [StatisticalOperation, string][] {
  const { t } = useTranslation();
  return [
    ['mean', t('Mean')],
    ['weightedMean', t('Weighted mean')],
    ['median', t('Median')],
    ['mode', t('Statistical mode')],
    ['min', t('Minimum')],
    ['max', t('Maximum')],
    ['range', t('Range')],
    ['percentile', t('Percentile')],
    ['quartile', t('Quartile')],
    ['iqr', t('Interquartile range')],
    ['stddev', t('Standard deviation')],
    ['variance', t('Variance')],
    ['movingAverage', t('Moving average')],
    ['frequency', t('Transaction frequency')],
    ['count', t('Transaction count')],
    ['outliers', t('Outlier count')],
  ];
}

function useStatistics(meta: Meta, start: string, end: string) {
  const [state, setState] = useState<{
    key: string;
    rows: Row[] | null;
    error: 'filter' | 'custom-filter' | 'query' | null;
  }>({
    key: '',
    rows: null,
    error: null,
  });
  const conditions = meta.conditions ?? EMPTY_CONDITIONS;
  const conditionsOp = meta.conditionsOp ?? 'and';
  const queryKey = JSON.stringify([start, end, conditions, conditionsOp]);
  useEffect(() => {
    let cancelled = false;
    let subscription: ReturnType<typeof liveQuery<Row>> | undefined;
    setState({ key: queryKey, rows: null, error: null });
    async function load() {
      try {
        const customConditions = conditions.filter(
          condition => condition.queryFilter !== undefined,
        );
        if (
          customConditions.some(
            condition =>
              !condition.queryFilter ||
              typeof condition.queryFilter !== 'object' ||
              Array.isArray(condition.queryFilter) ||
              Object.keys(condition.queryFilter).length === 0,
          )
        ) {
          if (!cancelled) {
            setState({ key: queryKey, rows: null, error: 'custom-filter' });
          }
          return;
        }
        const response = await send('make-filters-from-conditions', {
          conditions: conditions.filter(
            condition => condition.queryFilter === undefined,
          ),
        });
        if (
          'errors' in response &&
          Array.isArray(response.errors) &&
          response.errors.length
        ) {
          if (!cancelled) {
            setState({ key: queryKey, rows: null, error: 'filter' });
          }
          return;
        }
        const filters = [
          ...response.filters,
          ...customConditions.flatMap(condition =>
            condition.queryFilter ? [condition.queryFilter] : [],
          ),
        ];
        if (cancelled) return;
        const query = q('transactions')
          .options({ splits: 'inline' })
          .filter({
            $and: [{ date: { $gte: start } }, { date: { $lte: end } }],
          })
          .filter({ [conditionsOp === 'or' ? '$or' : '$and']: filters })
          .select(['amount', 'date']);
        subscription = liveQuery<Row>(query, {
          onData: rows => {
            if (!cancelled) setState({ key: queryKey, rows, error: null });
          },
          onError: () => {
            if (!cancelled) {
              setState({ key: queryKey, rows: null, error: 'query' });
            }
          },
        });
      } catch {
        if (!cancelled) setState({ key: queryKey, rows: null, error: 'query' });
      }
    }
    void load();
    return () => {
      cancelled = true;
      subscription?.unsubscribe();
    };
  }, [start, end, conditions, conditionsOp, queryKey]);
  if (state.key !== queryKey) return { rows: null, error: null, result: null };
  return {
    ...state,
    result: state.rows
      ? calculateStatistic(state.rows, {
          ...meta,
          operation: meta.operation ?? 'mean',
          startDate: start,
          endDate: end,
        })
      : null,
  };
}

function fullDates(start: string, end: string): [string, string] {
  return [
    start.length === 7 ? monthUtils.firstDayOfMonth(start) : start,
    end.length === 7 ? monthUtils.lastDayOfMonth(end) : end,
  ];
}

function Result({
  meta,
  start,
  end,
}: {
  meta: Meta;
  start: string;
  end: string;
}) {
  const { t } = useTranslation();
  const format = useFormat();
  const [numberFormat] = useSyncedPref('numberFormat');
  const [hideFraction] = useSyncedPref('hideFraction');
  const integerFormat = getNumberFormat({
    ...parseNumberFormat({ format: numberFormat, hideFraction }),
    decimalPlaces: 0,
  }).formatter;
  const privacyEnabled = usePrivacyMode();
  const { isNarrowWidth } = useResponsive();
  const [from, to] = fullDates(start, end);
  const { rows, error, result } = useStatistics(meta, from, to);
  const operation = meta.operation ?? 'mean';
  if (error) {
    return (
      <View role="alert">
        {error === 'filter' ? (
          <Trans>Invalid transaction filters</Trans>
        ) : error === 'custom-filter' ? (
          <Trans>Unsupported custom transaction filter</Trans>
        ) : (
          <Trans>Unable to load transactions</Trans>
        )}
      </View>
    );
  }
  if (!rows) return <ReportCardValueSkeleton />;
  if (privacyEnabled && isNarrowWidth) {
    return (
      <View>
        <Trans>Hidden</Trans>
      </View>
    );
  }
  const minSampleSize = meta.minSampleSize ?? 1;
  if (
    meta.showLowSampleWarning &&
    (!Number.isInteger(minSampleSize) || minSampleSize < 1)
  ) {
    return (
      <View role="alert">
        <Trans>Invalid statistical parameters</Trans>
      </View>
    );
  }
  const sampleDetails = meta.showSampleInfo && result && (
    <PrivacyFilter>
      <View style={{ fontSize: 12, textAlign: 'center', flexShrink: 0 }}>
        <div>
          <Trans>Transactions found</Trans>:{' '}
          {integerFormat.format(result.sample.found)}
        </div>
        <div>
          <Trans>After amount interpretation</Trans>:{' '}
          {integerFormat.format(result.sample.interpreted)}
        </div>
        {meta.outlierMethod && (
          <div>
            <Trans>Outliers detected</Trans>:{' '}
            {integerFormat.format(result.sample.outliers)}
          </div>
        )}
        {meta.outlierMethod && (
          <div>
            <Trans>Outliers excluded</Trans>:{' '}
            {integerFormat.format(result.sample.excluded)}
          </div>
        )}
        <div>
          <Trans>Transactions used</Trans>:{' '}
          {integerFormat.format(result.sample.used)}
        </div>
        {operation === 'movingAverage' && (
          <div>
            <Trans>Transactions in moving window</Trans>:{' '}
            {integerFormat.format(result.sample.inWindow)}
          </div>
        )}
        {operation === 'movingAverage' && (
          <div>
            <Trans>Transactions used in moving window</Trans>:{' '}
            {integerFormat.format(result.sample.usedInWindow)}
          </div>
        )}
      </View>
    </PrivacyFilter>
  );
  if (!result?.values.length) {
    return (
      <View
        style={{
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
        }}
      >
        <PrivacyFilter>
          {result?.reason === 'no-transactions' ? (
            <Trans>No transactions found</Trans>
          ) : result?.reason === 'no-matching-amounts' ? (
            <Trans>No transactions match the amount interpretation</Trans>
          ) : result?.reason === 'empty-window' ? (
            <Trans>No transactions in the moving average window</Trans>
          ) : result?.reason === 'no-mode' ? (
            <Trans>No mode found</Trans>
          ) : result?.reason === 'invalid-parameters' ? (
            <Trans>Invalid statistical parameters</Trans>
          ) : result?.reason === 'all-excluded' ? (
            <Trans>All values excluded by statistical filters</Trans>
          ) : (
            <Trans>Mathematically undefined result</Trans>
          )}
        </PrivacyFilter>
        {sampleDetails}
      </View>
    );
  }
  const numeric =
    operation === 'count' ||
    operation === 'outliers' ||
    operation === 'frequency';
  const formatted = result.values
    .map(value =>
      operation === 'variance'
        ? `${format(value / 10000, 'number')} ${t('currency units squared')}`
        : operation === 'count' || operation === 'outliers'
          ? integerFormat.format(value)
          : numeric
            ? format(value, 'number')
            : format(Math.round(value), 'financial'),
    )
    .join(', ');
  return (
    <View
      style={{
        alignItems: 'center',
        justifyContent: 'safe center',
        padding: 8,
        textAlign: 'center',
        width: '100%',
        height: '100%',
        containerType: 'size',
        minHeight: 0,
        overflow: 'auto',
      }}
    >
      <FinancialText
        style={{
          flexShrink: 0,
          fontSize:
            meta.fontSizeMode === 'static'
              ? `${meta.staticFontSize ?? 32}px`
              : `min(${160 / Math.max(formatted.length, 1)}cqi, max(12px, calc(${meta.showSampleInfo || meta.showLowSampleWarning ? 45 : 100}cqb - 16px)))`,
        }}
      >
        <PrivacyFilter>
          {formatted}
          {operation === 'frequency'
            ? meta.frequencyUnit === 'week'
              ? t(' / week')
              : t(' / day')
            : ''}
        </PrivacyFilter>
      </FinancialText>
      {sampleDetails}
      {meta.showLowSampleWarning &&
        !['count', 'outliers'].includes(operation) &&
        result.sample.used < minSampleSize && (
          <PrivacyFilter>
            <View style={{ flexShrink: 0 }}>
              <Trans>Small sample</Trans>
            </View>
          </PrivacyFilter>
        )}
    </View>
  );
}

export function StatisticalCard({
  widgetId,
  isEditing,
  meta,
  onMetaChange,
}: {
  widgetId: string;
  isEditing?: boolean;
  meta?: StatisticalWidget['meta'];
  onMetaChange: (meta: StatisticalWidget['meta']) => void;
}) {
  const { t } = useTranslation();
  const [renaming, setRenaming] = useState(false);
  const operations = useOperations();
  const today = useStatisticalToday();
  const range = resolveStatisticalRange(
    meta?.timeFrame,
    defaultTimeFrame(),
    meta?.statisticalPeriod,
    today,
  );
  const [start, end] =
    range ?? calculateTimeRange(meta?.timeFrame, defaultTimeFrame());
  return (
    <ReportCard
      widgetId={widgetId}
      isEditing={isEditing}
      disableClick={renaming}
      to={`/reports/statistical/${widgetId}`}
      onRename={() => setRenaming(true)}
    >
      <View style={{ flex: 1, overflow: 'hidden' }}>
        <View style={{ padding: 20 }}>
          <ReportCardName
            name={meta?.name || t('Statistical card')}
            isEditing={renaming}
            onChange={name => {
              onMetaChange({ ...meta, name });
              setRenaming(false);
            }}
            onClose={() => setRenaming(false)}
          />
          {start.length === 10 && end.length === 10 ? (
            <span>
              {start} – {end}
            </span>
          ) : (
            <DateRange start={start} end={end} />
          )}
          <span>
            {
              operations.find(
                ([value]) => value === (meta?.operation ?? 'mean'),
              )?.[1]
            }
          </span>
          {meta?.outlierMethod && (
            <span>
              {' '}
              · {meta.outlierMethod === 'iqr' ? t('IQR') : t('Hampel')}
            </span>
          )}
        </View>
        <View style={{ flex: 1, justifyContent: 'center' }}>
          {range ? (
            <Result meta={meta ?? {}} start={start} end={end} />
          ) : (
            <View role="alert">
              <Trans>Invalid statistical parameters</Trans>
            </View>
          )}
        </View>
      </View>
    </ReportCard>
  );
}

export function StatisticalReport() {
  const { id } = useParams();
  const { data: widget, isPending } = useDashboardWidget<StatisticalWidget>({
    id,
    type: 'statistical-card',
  });
  if (isPending) return <LoadingIndicator />;
  return <StatisticalEditor widget={widget} />;
}

function StatisticalEditor({ widget }: { widget?: StatisticalWidget }) {
  const { t } = useTranslation();
  const operations = useOperations();
  const today = useStatisticalToday();
  const [meta, setMeta] = useState<Meta>(widget?.meta ?? {});
  const [slidingUnit, setSlidingUnit] = useState<'days' | 'months' | null>(
    null,
  );
  const [slidingCount, setSlidingCount] = useState(3);
  const filters = useRuleConditionFilters(meta.conditions, meta.conditionsOp);
  const initialRange =
    resolveStatisticalRange(
      meta.timeFrame,
      defaultTimeFrame(),
      meta.statisticalPeriod,
    ) ?? calculateTimeRange(meta.timeFrame, defaultTimeFrame());
  const [start, setStart] = useState(() => initialRange[0]);
  const [end, setEnd] = useState(() => initialRange[1]);
  const [mode, setMode] = useState<TimeFrame['mode']>(() => initialRange[2]);
  const [bounds, setBounds] = useState({
    earliest: monthUtils.currentDay(),
    latest: monthUtils.currentDay(),
  });
  const update = useUpdateDashboardWidgetMutation();
  useEffect(() => {
    void Promise.all([
      send('get-earliest-transaction'),
      send('get-latest-transaction'),
    ]).then(([earliest, latest]) => {
      setBounds({
        earliest: earliest?.date ?? monthUtils.currentDay(),
        latest: latest?.date ?? monthUtils.currentDay(),
      });
    });
  }, []);
  const allMonths = monthUtils
    .rangeInclusive(
      monthUtils.monthFromDate(bounds.earliest),
      monthUtils.currentMonth(),
    )
    .reverse()
    .map(name => ({ name }));
  const operation = meta.operation ?? 'mean';
  const slidingTimeFrame = slidingUnit
    ? makeStatisticalSlidingTimeFrame(slidingUnit, slidingCount, today)
    : null;
  const selectedRange =
    meta.statisticalPeriod !== undefined
      ? resolveStatisticalRange(
          meta.timeFrame,
          defaultTimeFrame(),
          meta.statisticalPeriod,
          today,
        )
      : slidingUnit
        ? slidingTimeFrame && calculateTimeRange(slidingTimeFrame)
        : calculateTimeRange({ start, end, mode });
  const [effectiveStart, effectiveEnd] = selectedRange ?? [start, end, mode];
  const currentMeta = {
    ...meta,
    conditions: filters.conditions,
    conditionsOp: filters.conditionsOp,
  };
  function changeDates(start: string, end: string, mode: TimeFrame['mode']) {
    setStart(start);
    setEnd(end);
    setMode(mode);
    setSlidingUnit(null);
    setMeta({ ...meta, statisticalPeriod: undefined });
  }
  function numberInput(
    label: string,
    value: number,
    change: (value: number) => void,
    min: number,
    max?: number,
  ) {
    return (
      <label>
        {label}{' '}
        <Input
          type="number"
          value={String(value)}
          min={min}
          max={max}
          step="any"
          onChangeValue={value => change(Number(value))}
        />
      </label>
    );
  }
  return (
    <Page
      header={<PageHeader title={meta.name || t('Statistical card')} />}
      padding={0}
    >
      <Header
        allMonths={allMonths}
        start={effectiveStart}
        end={effectiveEnd}
        mode={mode}
        granularities={['month', 'day']}
        earliestTransaction={bounds.earliest}
        latestTransaction={bounds.latest}
        show1Month
        showFutureRange
        hideModeToggle={meta.statisticalPeriod !== undefined}
        dateRangePresets={buildDateRangePresets({
          t,
          earliestTransaction: bounds.earliest,
          latestTransaction: bounds.latest,
          show1Month: true,
          includeAllTime: allMonths.length > 0,
          onSelectRange: ([start, end, mode]) => changeDates(start, end, mode),
        })}
        onChangeDates={changeDates}
        filters={filters.conditions}
        conditionsOp={filters.conditionsOp}
        onApply={filters.onApply}
        onUpdateFilter={filters.onUpdate}
        onDeleteFilter={filters.onDelete}
        onConditionsOpChange={filters.onConditionsOpChange}
      >
        <Button
          variant="primary"
          isDisabled={!widget || !selectedRange}
          onPress={() => {
            if (widget) {
              update.mutate({
                widget: {
                  id: widget.id,
                  meta: {
                    ...currentMeta,
                    timeFrame:
                      selectedRange && meta.statisticalPeriod
                        ? {
                            start: effectiveStart,
                            end: effectiveEnd,
                            mode: 'static',
                          }
                        : (slidingTimeFrame ?? { start, end, mode }),
                  },
                },
              });
            }
          }}
        >
          <Trans>Save widget</Trans>
        </Button>
      </Header>
      <View
        style={{
          background: theme.pageBackground,
          padding: 20,
          gap: 16,
          flexGrow: 1,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <Trans>Period</Trans>
          <FieldSelect
            fields={[
              ['existing', t('Selected period')],
              ['days', t('Last N days')],
              ['months', t('Last N months including current month')],
              ['month-to-date', t('Month to date')],
              ['last-complete-months', t('Last complete months')],
            ]}
            value={meta.statisticalPeriod?.type ?? slidingUnit ?? 'existing'}
            onChange={type => {
              if (type === 'days' || type === 'months') {
                setSlidingUnit(type);
                setMeta({ ...meta, statisticalPeriod: undefined });
              } else {
                setSlidingUnit(null);
                setMeta({
                  ...meta,
                  statisticalPeriod:
                    type === 'existing'
                      ? undefined
                      : type === 'month-to-date'
                        ? { type }
                        : { type, months: 3 },
                });
              }
            }}
          />
          {slidingUnit &&
            numberInput(
              slidingUnit === 'days' ? t('Days') : t('Months'),
              slidingCount,
              setSlidingCount,
              1,
            )}
          {meta.statisticalPeriod?.type === 'last-complete-months' &&
            numberInput(
              t('Months'),
              meta.statisticalPeriod.months,
              months =>
                setMeta({
                  ...meta,
                  statisticalPeriod: { type: 'last-complete-months', months },
                }),
              1,
            )}
          <Trans>Show as</Trans>
          <FieldSelect
            fields={operations}
            value={operation}
            onChange={operation => setMeta({ ...meta, operation })}
          />
          <Trans>Amount interpretation</Trans>
          <FieldSelect
            fields={[
              ['signed', t('Signed amounts')],
              ['absolute', t('Absolute amounts')],
              ['expense', t('Expense costs')],
              ['income', t('Income only')],
            ]}
            value={meta.amountMode ?? 'signed'}
            onChange={amountMode => setMeta({ ...meta, amountMode })}
          />
          {operation === 'percentile' &&
            numberInput(
              t('Percentile'),
              meta.percentile ?? 50,
              percentile => setMeta({ ...meta, percentile }),
              0,
              100,
            )}
          {operation === 'quartile' &&
            numberInput(
              t('Quartile'),
              meta.quartile ?? 2,
              quartile => setMeta({ ...meta, quartile }),
              1,
              3,
            )}
          {operation === 'movingAverage' &&
            numberInput(
              t('Window in days'),
              meta.windowDays ?? 7,
              windowDays => setMeta({ ...meta, windowDays }),
              1,
            )}
          {operation === 'weightedMean' && (
            <>
              <Trans>Weights</Trans>
              <FieldSelect
                fields={[
                  ['absolute', t('Absolute transaction amount')],
                  ['equal', t('Equal weights')],
                ]}
                value={meta.weighting ?? 'absolute'}
                onChange={weighting => setMeta({ ...meta, weighting })}
              />
            </>
          )}
          {operation === 'frequency' && (
            <FieldSelect
              fields={[
                ['day', t('Per day')],
                ['week', t('Per week')],
              ]}
              value={meta.frequencyUnit ?? 'day'}
              onChange={frequencyUnit => setMeta({ ...meta, frequencyUnit })}
            />
          )}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Trans>Font size</Trans>
          <FieldSelect
            fields={[
              ['dynamic', t('Dynamic')],
              ['static', t('Static')],
            ]}
            value={meta.fontSizeMode ?? 'dynamic'}
            onChange={fontSizeMode => setMeta({ ...meta, fontSizeMode })}
          />
          {meta.fontSizeMode === 'static' &&
            numberInput(
              t('Font size'),
              meta.staticFontSize ?? 32,
              staticFontSize => setMeta({ ...meta, staticFontSize }),
              1,
              200,
            )}
        </View>
        <View style={{ gap: 8 }}>
          <label>
            <input
              type="checkbox"
              checked={meta.showSampleInfo ?? false}
              onChange={event =>
                setMeta({ ...meta, showSampleInfo: event.target.checked })
              }
            />{' '}
            <Trans>Show sample information</Trans>
          </label>
          <label>
            <input
              type="checkbox"
              checked={meta.showLowSampleWarning ?? false}
              onChange={event =>
                setMeta({ ...meta, showLowSampleWarning: event.target.checked })
              }
            />{' '}
            <Trans>Warn about small samples</Trans>
          </label>
          {meta.showLowSampleWarning &&
            numberInput(
              t('Minimum observations'),
              meta.minSampleSize ?? 1,
              minSampleSize => setMeta({ ...meta, minSampleSize }),
              1,
            )}
        </View>
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <Trans>Outliers</Trans>
          <FieldSelect
            fields={[
              ['none', t('None')],
              ['iqr', t('IQR')],
              ['hampel', t('Hampel')],
            ]}
            value={meta.outlierMethod ?? 'none'}
            onChange={method =>
              setMeta({
                ...meta,
                outlierMethod: method === 'none' ? undefined : method,
              })
            }
          />
          {meta.outlierMethod &&
            numberInput(
              t('Threshold'),
              meta.outlierThreshold ??
                (meta.outlierMethod === 'hampel' ? 3 : 1.5),
              outlierThreshold => setMeta({ ...meta, outlierThreshold }),
              0,
            )}
          {meta.outlierMethod && operation !== 'outliers' && (
            <label>
              <input
                type="checkbox"
                checked={meta.excludeOutliers ?? false}
                onChange={event =>
                  setMeta({ ...meta, excludeOutliers: event.target.checked })
                }
              />{' '}
              <Trans>Exclude outliers from calculations</Trans>
            </label>
          )}
        </View>
        <View style={{ flex: 1, justifyContent: 'center' }}>
          {selectedRange ? (
            <Result
              meta={currentMeta}
              start={effectiveStart}
              end={effectiveEnd}
            />
          ) : (
            <View role="alert">
              <Trans>Invalid statistical parameters</Trans>
            </View>
          )}
        </View>
      </View>
    </Page>
  );
}
