import {
  allBoardsValue,
  allTrendsValue,
  changeRangeSliderMax,
  changeRangeSliderMin,
  changeRangeSliderStep,
  defaultRefreshIntervalSeconds,
  emptyChangeRangeFilter,
  emptyDateRangeFilter,
  maxRefreshIntervalSeconds,
  minRefreshIntervalSeconds,
} from "./constants";
import type { ChangeRangeFilter, DateRangeFilter } from "./types";

export function parseHeatmapBordersQuery(value: string | null) {
  if (value === null) {
    return null;
  }

  const normalized = value.trim().toLowerCase();
  if (["on", "show", "true", "1"].includes(normalized)) {
    return true;
  }
  if (["off", "hide", "false", "0"].includes(normalized)) {
    return false;
  }
  return null;
}

export function normalizeRefreshIntervalSeconds(raw: string | null): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed)) {
    return defaultRefreshIntervalSeconds;
  }
  return Math.min(maxRefreshIntervalSeconds, Math.max(minRefreshIntervalSeconds, parsed));
}

export function parseStoredBoardFilter(raw: string | null): string[] {
  if (!raw || raw === allBoardsValue) {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is string => typeof item === "string" && item.length > 0 && item !== allBoardsValue
      );
    }
    if (typeof parsed === "string" && parsed.length > 0 && parsed !== allBoardsValue) {
      return [parsed];
    }
  } catch {
    /* Legacy single-board names are stored as plain strings. */
  }

  return [raw];
}

export function boardFiltersEqual(left: string[], right: string[]) {
  if (left.length !== right.length) {
    return false;
  }

  return left.every((name, index) => name === right[index]);
}

export function sanitizeBoardFilter(selected: string[], availableNames: string[]) {
  const available = new Set(availableNames);
  return selected.filter((name) => available.has(name));
}

export function toggleBoardInFilter(current: string[], boardName: string) {
  if (current.length === 0) {
    return [boardName];
  }

  if (current.includes(boardName)) {
    return current.filter((name) => name !== boardName);
  }

  return [...current, boardName];
}

export function changeRangeFiltersEqual(left: ChangeRangeFilter, right: ChangeRangeFilter) {
  return left.min === right.min && left.max === right.max;
}

export function isChangeRangeActive(range: ChangeRangeFilter) {
  return range.min !== null || range.max !== null;
}

export function formatChangeRangeSummary(range: ChangeRangeFilter) {
  if (range.min !== null && range.max !== null) {
    return `${range.min}% ~ ${range.max}%`;
  }

  if (range.min !== null) {
    return `≥${range.min}%`;
  }

  if (range.max !== null) {
    return `≤${range.max}%`;
  }

  return "";
}

export function countActiveViewFilters(
  boardFilter: string[],
  trendFilter: string,
  changeRangeFilter: ChangeRangeFilter
) {
  return (
    (boardFilter.length > 0 ? 1 : 0) +
    (trendFilter !== allTrendsValue ? 1 : 0) +
    (isChangeRangeActive(changeRangeFilter) ? 1 : 0)
  );
}

export function formatChangeRangeInput(value: number | null) {
  return value === null ? "" : String(value);
}

export function parseChangeRangeInput(raw: string, fallback: number | null) {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function normalizeChangeRangeFilter(range: ChangeRangeFilter): ChangeRangeFilter {
  if (range.min !== null && range.max !== null && range.min > range.max) {
    return { min: range.max, max: range.min };
  }

  return range;
}

export function parseStoredChangeRangeFilter(raw: string | null): ChangeRangeFilter {
  if (!raw) {
    return emptyChangeRangeFilter;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return emptyChangeRangeFilter;
    }

    const record = parsed as { min?: unknown; max?: unknown };
    const min = typeof record.min === "number" && Number.isFinite(record.min) ? record.min : null;
    const max = typeof record.max === "number" && Number.isFinite(record.max) ? record.max : null;
    return normalizeChangeRangeFilter({ min, max });
  } catch {
    return emptyChangeRangeFilter;
  }
}

export function snapChangeRangeValue(value: number) {
  const snapped = Math.round(value / changeRangeSliderStep) * changeRangeSliderStep;
  return Math.min(changeRangeSliderMax, Math.max(changeRangeSliderMin, snapped));
}

export function filterToSliderBounds(range: ChangeRangeFilter) {
  return {
    min: range.min === null ? changeRangeSliderMin : snapChangeRangeValue(range.min),
    max: range.max === null ? changeRangeSliderMax : snapChangeRangeValue(range.max),
  };
}

export function formatChangeRangeBound(value: number) {
  if (value > 0) {
    return `+${value}%`;
  }

  return `${value}%`;
}

export function matchesChangeRange(changePct: number, range: ChangeRangeFilter) {
  if (range.min !== null && changePct < range.min) {
    return false;
  }

  if (range.max !== null && changePct > range.max) {
    return false;
  }

  return true;
}
const dateInputPattern = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDateInput(value: string) {
  if (!dateInputPattern.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00`);
  return !Number.isNaN(parsed.getTime());
}

/** "2026-10-23" -> "20261023" (StockDB uses compact days). */
export function toStockdbDay(value: string) {
  return value.replaceAll("-", "");
}

/** "20261023" -> "2026-10-23" */
export function fromStockdbDay(value: string) {
  return value.length === 8 ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}` : value;
}

export function formatDaysAgoInput(days: number) {
  const target = new Date();
  target.setDate(target.getDate() - days);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}`;
}
export function formatTodayInput() {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function isDateRangeActive(range: DateRangeFilter) {
  return range.start !== null && range.end !== null;
}

export function dateRangesEqual(left: DateRangeFilter, right: DateRangeFilter) {
  return left.start === right.start && left.end === right.end;
}

export function formatDateRangeLabel(range: DateRangeFilter) {
  if (!range.start || !range.end) {
    return "";
  }
  return `${range.start} ~ ${range.end}`;
}

/** Returns null when the two inputs cannot form a valid range. */
export function buildDateRange(startInput: string, endInput: string): DateRangeFilter | null {
  const start = startInput.trim();
  const end = endInput.trim();
  if (!isValidDateInput(start) || !isValidDateInput(end)) {
    return null;
  }
  if (start > end) {
    return null;
  }
  return { start, end };
}

export function parseStoredDateRangeFilter(raw: string | null): DateRangeFilter {
  if (!raw) {
    return emptyDateRangeFilter;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return emptyDateRangeFilter;
    }
    const record = parsed as { start?: unknown; end?: unknown };
    const start = typeof record.start === "string" ? record.start : "";
    const end = typeof record.end === "string" ? record.end : "";
    return buildDateRange(start, end) ?? emptyDateRangeFilter;
  } catch {
    return emptyDateRangeFilter;
  }
}

export function serializeDateRangeFilter(range: DateRangeFilter) {
  return JSON.stringify(range);
}
