"use client";

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { CalendarRange, ChevronLeft, ChevronRight, Loader2, X } from "lucide-react";
import { createPortal } from "react-dom";
import { cn, clamp } from "@/lib/utils";
import { type HeatmapMessages, type Locale } from "@/lib/i18n";
import {
  formatDateRangeLabel,
  formatDaysAgoInput,
  formatTodayInput,
  isDateRangeActive,
} from "./filters";
import { getViewportSize } from "./filter-panel";
import { type DateRangeFilter } from "./types";

const weekdayCount = 7;

function pad2(value: number) {
  return String(value).padStart(2, "0");
}

function toDateKey(date: Date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function parseDateKey(key: string) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function startOfMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function monthKey(date: Date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

export function DateRangePopover({
  open,
  isMobile,
  messages,
  locale,
  activeRange,
  initialStart,
  initialEnd,
  loading,
  triggerRefs,
  layoutKey,
  onClose,
  onApply,
  onClear,
}: {
  open: boolean;
  isMobile: boolean;
  messages: HeatmapMessages;
  locale: Locale;
  activeRange: DateRangeFilter;
  initialStart: string;
  initialEnd: string;
  loading: boolean;
  triggerRefs: Array<RefObject<HTMLButtonElement | null>>;
  layoutKey: string;
  onClose: () => void;
  onApply: (start: string, end: string) => void;
  onClear: () => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [startDraft, setStartDraft] = useState<string | null>(null);
  const [endDraft, setEndDraft] = useState<string | null>(null);
  const [viewMonth, setViewMonth] = useState<Date>(() => startOfMonth(new Date()));
  const [style, setStyle] = useState<CSSProperties>({
    position: "fixed",
    left: 12,
    top: 12,
    width: 300,
    zIndex: 90,
  });

  const todayKey = useMemo(() => formatTodayInput(), []);
  const weekdayLabels = useMemo(() => {
    const formatter = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
      weekday: "narrow",
    });
    return Array.from({ length: weekdayCount }, (_, index) =>
      formatter.format(new Date(2024, 0, 1 + index))
    );
  }, [locale]);
  const isActive = isDateRangeActive(activeRange);

  // Seed the draft from the applied range (or the persisted draft) every time
  // the popover opens, so "cancel" always throws away in-popover edits.
  useEffect(() => {
    if (!open) {
      return;
    }
    const activeStart = isActive ? activeRange.start : null;
    const activeEnd = isActive ? activeRange.end : null;
    const start = activeStart || initialStart || formatDaysAgoInput(30);
    const end = activeEnd || initialEnd || formatTodayInput();
    setStartDraft(start);
    setEndDraft(end);
    setViewMonth(startOfMonth(parseDateKey(start)));
  }, [activeRange.end, activeRange.start, initialEnd, initialStart, isActive, open]);

  useEffect(() => {
    if (!open) {
      return;
    }

    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (panelRef.current?.contains(target)) {
        return;
      }
      if (triggerRefs.some((ref) => ref.current?.contains(target))) {
        return;
      }
      onClose();
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
    }

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose, open, triggerRefs]);

  useLayoutEffect(() => {
    if (!open || isMobile) {
      return;
    }

    const update = () => {
      const trigger = triggerRefs
        .map((item) => item.current)
        .find((node) => {
          if (!node) {
            return false;
          }
          const rect = node.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        });
      const viewport = getViewportSize();
      const margin = 8;
      const width = Math.min(300, viewport.width - margin * 2);
      const height = panelRef.current?.offsetHeight ?? 380;
      let left = viewport.offsetLeft + margin;
      let top = viewport.offsetTop + margin;

      if (trigger) {
        const rect = trigger.getBoundingClientRect();
        left = rect.right + 8;
        if (left + width > viewport.offsetLeft + viewport.width - margin) {
          left = Math.max(viewport.offsetLeft + margin, rect.left);
        }
        top = rect.top;
      }

      const minTop = viewport.offsetTop + margin;
      const maxTop = Math.max(minTop, viewport.offsetTop + viewport.height - height - margin);
      setStyle({
        position: "fixed",
        left,
        top: clamp(top, minTop, maxTop),
        width,
        zIndex: 90,
      });
    };

    update();
    const frame = window.requestAnimationFrame(update);
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    document.addEventListener("scroll", update, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
      document.removeEventListener("scroll", update, true);
    };
  }, [isMobile, layoutKey, open, triggerRefs, viewMonth]);

  if (!open || typeof document === "undefined") {
    return null;
  }

  const monthLabel = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "long",
  }).format(viewMonth);

  const firstWeekdayOffset = (startOfMonth(viewMonth).getDay() + 6) % 7;
  const daysInViewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 0).getDate();
  const canGoNextMonth = monthKey(viewMonth) < monthKey(startOfMonth(new Date()));
  const rangeStart = startDraft;
  const rangeEnd = endDraft;
  const canConfirm = Boolean(startDraft && endDraft && startDraft <= endDraft);

  function pickDay(key: string) {
    if (!startDraft || endDraft) {
      setStartDraft(key);
      setEndDraft(null);
      return;
    }
    if (key < startDraft) {
      setStartDraft(key);
      return;
    }
    setEndDraft(key);
  }

  const content = (
    <>
      <header className="flex items-center justify-between gap-2 border-b border-border px-2.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <CalendarRange className="size-3.5 shrink-0 text-muted-foreground" />
          <h2
            id="date-range-title"
            className="min-w-0 truncate text-[13px] font-semibold leading-none"
          >
            {messages.dateRangeFilterLabel}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={messages.closeSheet}
          className="inline-flex size-7 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() =>
              setViewMonth((current) => new Date(current.getFullYear(), current.getMonth() - 1, 1))
            }
            aria-label={messages.dateRangePrevMonth}
            className="inline-flex size-7 items-center justify-center border border-border bg-background/80 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ChevronLeft className="size-3.5" />
          </button>
          <span className="min-w-0 truncate text-[12px] font-semibold tabular-nums text-foreground">
            {monthLabel}
          </span>
          <button
            type="button"
            onClick={() =>
              setViewMonth((current) => new Date(current.getFullYear(), current.getMonth() + 1, 1))
            }
            disabled={!canGoNextMonth}
            aria-label={messages.dateRangeNextMonth}
            className="inline-flex size-7 items-center justify-center border border-border bg-background/80 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-background/80"
          >
            <ChevronRight className="size-3.5" />
          </button>
        </div>

        <div className="mt-2 grid grid-cols-7 gap-0.5">
          {weekdayLabels.map((label, index) => (
            <span
              key={`${label}-${index}`}
              className="flex h-6 items-center justify-center text-[10px] font-semibold text-muted-foreground"
            >
              {label}
            </span>
          ))}
          {Array.from({ length: firstWeekdayOffset }, (_, index) => (
            <span key={`blank-${index}`} aria-hidden />
          ))}
          {Array.from({ length: daysInViewMonth }, (_, index) => {
            const date = new Date(viewMonth.getFullYear(), viewMonth.getMonth(), index + 1);
            const key = toDateKey(date);
            const isStart = key === rangeStart;
            const isEnd = key === rangeEnd;
            const inRange =
              Boolean(rangeStart && rangeEnd) && key > (rangeStart ?? "") && key < (rangeEnd ?? "");
            const isFuture = key > todayKey;
            return (
              <button
                key={key}
                type="button"
                disabled={isFuture}
                onClick={() => pickDay(key)}
                aria-label={key}
                aria-pressed={isStart || isEnd}
                className={cn(
                  "flex h-8 items-center justify-center border text-[11px] font-semibold tabular-nums transition-colors",
                  isFuture &&
                    "cursor-not-allowed border-transparent text-muted-foreground/30 hover:bg-transparent",
                  !isFuture && (isStart || isEnd)
                    ? "border-brand bg-brand text-brand-foreground"
                    : !isFuture && inRange
                      ? "border-transparent bg-brand/18 text-foreground"
                      : !isFuture && "border-transparent text-foreground hover:bg-muted"
                )}
              >
                {index + 1}
              </button>
            );
          })}
        </div>

        <div className="mt-2.5 flex items-center gap-1.5 border border-border bg-muted/25 px-2 py-1.5 text-[11px]">
          <span
            className={cn(
              "min-w-0 flex-1 truncate tabular-nums",
              startDraft ? "text-foreground" : "text-muted-foreground"
            )}
          >
            {startDraft ?? messages.dateRangePickStart}
          </span>
          <span className="shrink-0 text-muted-foreground">~</span>
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-right tabular-nums",
              endDraft ? "text-foreground" : "text-muted-foreground"
            )}
          >
            {endDraft ?? messages.dateRangePickEnd}
          </span>
        </div>

        <div className="mt-2 flex items-center gap-1.5">
          {isActive && (
            <button
              type="button"
              onClick={onClear}
              className="h-8 shrink-0 border border-border bg-background/80 px-2 text-[11px] font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {messages.clearDateRangeFilter}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="h-8 min-w-0 flex-1 border border-border bg-background/80 px-2 text-[11px] font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {messages.dateRangeCancel}
          </button>
          <button
            type="button"
            onClick={() => {
              if (startDraft && endDraft && canConfirm) {
                onApply(startDraft, endDraft);
              }
            }}
            disabled={!canConfirm || loading}
            className={cn(
              "h-8 min-w-0 flex-1 px-2 text-[11px] font-semibold transition-colors",
              !canConfirm || loading
                ? "cursor-not-allowed border border-border bg-background/80 text-muted-foreground"
                : "bg-brand text-brand-foreground hover:bg-brand/90"
            )}
          >
            {loading ? (
              <span className="inline-flex items-center justify-center gap-1">
                <Loader2 className="size-3 animate-spin" aria-hidden />
                {messages.dateRangeApplying}
              </span>
            ) : (
              messages.dateRangeConfirm
            )}
          </button>
        </div>

        <p className="mt-2 text-[10.5px] leading-snug text-muted-foreground/80">
          {isActive
            ? formatDateRangeLabel(activeRange)
            : messages.dateRangeHint}
        </p>
      </div>
    </>
  );

  if (isMobile) {
    return createPortal(
      <div className="fixed inset-0 z-[10010] flex flex-col justify-end" role="presentation">
        <button
          type="button"
          aria-label={messages.closeSheet}
          onClick={onClose}
          className="absolute inset-0 bg-black/62 backdrop-blur-sm"
        />
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="date-range-title"
          data-date-range-popover
          className="relative flex max-h-[92dvh] w-full flex-col overflow-hidden border-t border-border bg-card/98 pb-[env(safe-area-inset-bottom)] text-card-foreground shadow-[0_-24px_100px_rgba(0,0,0,0.48)]"
        >
          <div className="flex shrink-0 justify-center pt-2">
            <span className="h-1 w-10 rounded-full bg-muted-foreground/40" aria-hidden />
          </div>
          {content}
        </div>
      </div>,
      document.body
    );
  }

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-labelledby="date-range-title"
      data-date-range-popover
      style={style}
      className="flex max-h-[calc(100dvh-16px)] flex-col overflow-hidden border border-border bg-card/98 text-card-foreground shadow-[0_18px_48px_rgba(0,0,0,0.28)] backdrop-blur-sm"
    >
      {content}
    </div>,
    document.body
  );
}
