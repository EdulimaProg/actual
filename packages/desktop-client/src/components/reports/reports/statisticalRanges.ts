import { useSyncExternalStore } from 'react';

import * as monthUtils from '@actual-app/core/shared/months';
import type {
  StatisticalWidget,
  TimeFrame,
} from '@actual-app/core/types/models';

import { calculateTimeRange } from '#components/reports/reportRanges';
import { useOnVisible } from '#hooks/useOnVisible';

const subscribers = new Set<() => void>();
let currentDay = monthUtils.currentDay();
let timer: ReturnType<typeof setTimeout> | undefined;

function refreshDay() {
  const nextDay = monthUtils.currentDay();
  if (nextDay !== currentDay) {
    currentDay = nextDay;
    subscribers.forEach(subscriber => subscriber());
  }
  if (timer) clearTimeout(timer);
  if (subscribers.size) {
    const now = new Date();
    const nextMidnight = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
    );
    timer = setTimeout(
      refreshDay,
      Math.max(1, nextMidnight.getTime() - now.getTime() + 100),
    );
  }
}

function subscribe(subscriber: () => void) {
  subscribers.add(subscriber);
  refreshDay();
  return () => {
    subscribers.delete(subscriber);
    if (!subscribers.size && timer) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
}

export function useStatisticalToday() {
  useOnVisible(refreshDay);
  return useSyncExternalStore(
    subscribe,
    () => currentDay,
    () => currentDay,
  );
}

export function makeStatisticalSlidingTimeFrame(
  unit: 'days' | 'months',
  count: number,
  today = monthUtils.currentDay(),
): TimeFrame | null {
  if (!Number.isSafeInteger(count) || count < 1) return null;
  try {
    if (unit === 'days') {
      return {
        start: monthUtils.subDays(today, count - 1),
        end: today,
        mode: 'sliding-window',
      };
    }
    return {
      start: monthUtils.subMonths(today, count - 1),
      end: today.slice(0, 7),
      mode: 'sliding-window',
    };
  } catch {
    return null;
  }
}

export function resolveStatisticalRange(
  timeFrame?: TimeFrame,
  defaultTimeFrame?: TimeFrame,
  period?: NonNullable<StatisticalWidget['meta']>['statisticalPeriod'],
  today = monthUtils.currentDay(),
) {
  if (period !== undefined) {
    if (!period || typeof period !== 'object') return null;
    if (period.type === 'month-to-date') {
      return [monthUtils.firstDayOfMonth(today), today, 'static'] as const;
    }
    if (
      period.type === 'last-complete-months' &&
      Number.isSafeInteger(period.months) &&
      period.months > 0
    ) {
      try {
        const last = monthUtils.subMonths(today, 1);
        return [
          monthUtils.firstDayOfMonth(
            monthUtils.subMonths(today, period.months),
          ),
          monthUtils.lastDayOfMonth(last),
          'static',
        ] as const;
      } catch {
        return null;
      }
    }
    return null;
  }
  return calculateTimeRange(timeFrame, defaultTimeFrame);
}
