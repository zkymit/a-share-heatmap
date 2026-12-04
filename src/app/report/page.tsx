"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";

import type { BoardReport, BoardReportItem, StockReport, StockReportItem } from "@/lib/board-report";
import { binaryTreemap } from "@/components/heatmap/treemap";
import { getHeatColor } from "@/components/heatmap/colors";
import { formatCompactChange, formatTurnoverAmount } from "@/components/heatmap/format";
import { defaultHeatThemeId, resolveHeatTheme } from "@/lib/heatmap-themes";
import {
  parseReportMarkdown,
  type ParsedReportCard,
  type ZdfbInstruction,
  type ZttjInstruction,
} from "@/lib/report-instructions";
import { ZdfbChart } from "@/components/report/zdfb-chart";
import { ZttjChart } from "@/components/report/zttj-chart";
import type { ZdfbReport } from "@/lib/zdfb-report";
import type { ZttjReport } from "@/lib/zttj-report";
import { cn } from "@/lib/utils";

const fence = "```";

const defaultMarkdown = [
  "# 一盘流水账",
  "",
  "## 近 5 个交易日统计",
  "",
  fence + "stock",
  '{ "period": "5d", "boards": 8, "sort": "change-desc" }',
  fence,
  "",
  "## 近 20 个交易日统计",
  "",
  fence + "stock",
  '{ "period": "20d", "boards": 10, "sort": "change-desc" }',
  fence,
  "",
  "## 近 20 个交易日 跌幅前 5（j 指令写法）",
  "",
  fence + "stock",
  "j - 20d .5",
  fence,
  "",
  "## 往前第 4 个交易日 涨幅前 5（j - -4 只看那一天）",
  "",
  fence + "stock",
  "j - -4 @5",
  fence,
  "",
  "## 近 20 个交易日 涨幅前 10 的股票（个股热力图）",
  "",
  "```stock",
  "j % 20d @10",
  "```",
  "",
  "## 近 20 个交易日 板块涨幅 >= 3%",
  "",
  fence + "stock",
  '{ "period": "20d", "boards": 12, "change": ">=3%" }',
  fence,
  "",
  "## 今年以来 跌幅最深",
  "",
  fence + "stock",
  '{ "period": "ytd", "boards": 10, "sort": "change-asc" }',
  fence,

  "## 今日涨跌分布（c 指令写法）",

  "```chart",
  "c zdfb",
  "```",
  "",
  "## 近 10 个交易日 涨停统计",
  "",
  "```chart",
  "c zttj -10",
  "```",
].join("\n");

const storageKey = "heatmap-report-markdown";

type ReportState =
  | { status: "loading" }
  | { status: "ready"; kind: "board"; report: BoardReport }
  | { status: "ready"; kind: "stocks"; report: StockReport }
  | { status: "ready"; kind: "zdfb"; report: ZdfbReport }
  | { status: "ready"; kind: "zttj"; report: ZttjReport }
  | { status: "error"; message: string };

function useReportMarkdown() {
  const [markdown, setMarkdown] = useState(defaultMarkdown);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(storageKey);
      if (stored) {
        setMarkdown(stored);
      }
    } catch {
      /* storage is optional */
    }
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) {
      return;
    }
    try {
      window.localStorage.setItem(storageKey, markdown);
    } catch {
      /* storage is optional */
    }
  }, [markdown, ready]);

  return { markdown, setMarkdown };
}

function BoardTile({ board, dark }: { board: BoardReportItem; dark: boolean }) {
  const theme = resolveHeatTheme(defaultHeatThemeId, []);
  const background = getHeatColor(theme, board.changePct, "red-rise", dark ? "dark" : "light");
  const tooltip = board.topStocks
    .map((stock) => stock.name + " " + formatCompactChange(stock.changePct))
    .join("\n");

  return (
    <div
      className="relative flex h-full min-h-0 w-full min-w-0 flex-col justify-between overflow-hidden border border-black/25 p-2 text-white"
      style={{ background }}
      title={tooltip}
    >
      <div className="truncate text-[13px] font-semibold drop-shadow">{board.name}</div>
      <div className="tabular-nums text-[12px] font-semibold drop-shadow">
        {formatCompactChange(board.changePct)}
      </div>
      <div className="truncate text-[10px] opacity-85">
        {board.stockCount} 只 · 涨{board.advanceCount} 跌{board.declineCount}
      </div>
    </div>
  );
}

function ReportMap({ report, dark }: { report: BoardReport; dark: boolean }) {
  const layout = useMemo(() => {
    if (report.boards.length === 0) {
      return [];
    }
    return binaryTreemap(
      report.boards.map((board) => ({ item: board, value: Math.max(board.value, 1) })),
      0,
      0,
      100,
      100,
      0.6
    );
  }, [report.boards]);

  if (layout.length === 0) {
    return (
      <div className="flex h-40 items-center justify-center border border-border text-[12px] text-muted-foreground">
        没有板块满足当前指令
      </div>
    );
  }

  return (
    <div className="relative h-[320px] w-full overflow-hidden border border-border">
      {layout.map((rect) => (
        <div
          key={rect.item.name}
          className="absolute"
          style={{
            left: rect.x + "%",
            top: rect.y + "%",
            width: rect.width + "%",
            height: rect.height + "%",
          }}
        >
          <BoardTile board={rect.item} dark={dark} />
        </div>
      ))}
    </div>
  );
}

function StockTile({ stock, dark }: { stock: StockReportItem; dark: boolean }) {
  const theme = resolveHeatTheme(defaultHeatThemeId, []);
  const background = getHeatColor(theme, stock.changePct, "red-rise", dark ? "dark" : "light");
  return (
    <div
      className="relative flex h-full min-h-0 w-full min-w-0 flex-col justify-between overflow-hidden border border-black/25 p-1.5 text-white"
      style={{ background }}
      title={`${stock.name} ${stock.code} · ${stock.boardName}`}
    >
      <div className="truncate text-[12px] font-semibold drop-shadow">{stock.name}</div>
      <div className="tabular-nums text-[11px] font-semibold drop-shadow">
        {formatCompactChange(stock.changePct)}
      </div>
    </div>
  );
}

function StockMap({ report, dark }: { report: StockReport; dark: boolean }) {
  const layout = useMemo(() => {
    if (report.stocks.length === 0) {
      return [];
    }
    return binaryTreemap(
      report.stocks.map((stock) => ({ item: stock, value: Math.max(stock.value, 1) })),
      0,
      0,
      100,
      100,
      0.6
    );
  }, [report.stocks]);

  if (layout.length === 0) {
    return (
      <div className="flex h-40 items-center justify-center border border-border text-[12px] text-muted-foreground">
        没有股票满足当前指令
      </div>
    );
  }

  return (
    <div className="relative h-[320px] w-full overflow-hidden border border-border">
      {layout.map((rect) => (
        <div
          key={rect.item.code}
          className="absolute"
          style={{
            left: rect.x + "%",
            top: rect.y + "%",
            width: rect.width + "%",
            height: rect.height + "%",
          }}
        >
          <StockTile stock={rect.item} dark={dark} />
        </div>
      ))}
    </div>
  );
}

function statusClass(value: number | null) {
  if (value === null) {
    return "text-muted-foreground";
  }
  return value > 0 ? "text-rose-400" : value < 0 ? "text-emerald-400" : "text-muted-foreground";
}

export default function ReportPage() {
  const { markdown, setMarkdown } = useReportMarkdown();
  const [dark, setDark] = useState(true);
  const cards = useMemo<ParsedReportCard[]>(() => parseReportMarkdown(markdown), [markdown]);
  const [states, setStates] = useState<Record<string, ReportState>>({});
  const controllersRef = useRef<Record<string, AbortController>>({});

  const loadCard = useCallback(async (card: ParsedReportCard) => {
    if (card.error) {
      setStates((current) => ({ ...current, [card.id]: { status: "error", message: card.error as string } }));
      return;
    }

    const isChart = card.kind === "zdfb" || card.kind === "zttj";

    if (isChart && !card.chart) {
      setStates((current) => ({
        ...current,
        [card.id]: { status: "error", message: "c 指令缺少图表，试试 c zdfb 或 c zttj" },
      }));
      return;
    }

    controllersRef.current[card.id]?.abort();
    const controller = new AbortController();
    controllersRef.current[card.id] = controller;
    setStates((current) => ({ ...current, [card.id]: { status: "loading" } }));

    const isZdfb = card.kind === "zdfb";
    const isZttj = card.kind === "zttj";
    const isStocks = card.kind === "stocks";
    const endpoint = isZdfb
      ? "/api/heatmap/zdfb"
      : isZttj
        ? "/api/heatmap/zttj"
        : "/api/heatmap/report";
    // 两种图表共用日期参数：offset 交给后端按交易日历解析，date 是显式日期。
    const chart = card.chart as ZdfbInstruction | ZttjInstruction | null;
    const requestBody = isChart && chart
      ? chart.target.kind === "offset"
        ? { offset: chart.target.offset }
        : chart.target.kind === "date"
          ? { date: chart.target.date }
          : {}
      : { heading: card.heading, body: card.body };

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });
      const payload = (await response.json()) as {
        success?: boolean;
        report?: BoardReport | StockReport | ZdfbReport | ZttjReport;
        message?: string;
        detail?: string;
      };

      if (!response.ok || !payload.success || !payload.report) {
        const message = payload.message || payload.detail || "请求失败（" + response.status + "）";
        setStates((current) => ({ ...current, [card.id]: { status: "error", message } }));
        return;
      }

      if (isZdfb) {
        setStates((current) => ({
          ...current,
          [card.id]: { status: "ready", kind: "zdfb", report: payload.report as ZdfbReport },
        }));
      } else if (isZttj) {
        setStates((current) => ({
          ...current,
          [card.id]: { status: "ready", kind: "zttj", report: payload.report as ZttjReport },
        }));
      } else if (isStocks) {
        setStates((current) => ({
          ...current,
          [card.id]: { status: "ready", kind: "stocks", report: payload.report as StockReport },
        }));
      } else {
        setStates((current) => ({
          ...current,
          [card.id]: { status: "ready", kind: "board", report: payload.report as BoardReport },
        }));
      }
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      setStates((current) => ({
        ...current,
        [card.id]: { status: "error", message: error instanceof Error ? error.message : "请求失败" },
      }));
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      for (const card of cards) {
        void loadCard(card);
      }
    }, 400);

    return () => window.clearTimeout(timer);
  }, [cards, loadCard]);

  return (
    <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <header className="flex items-center justify-between border-b border-border px-4 py-2">
        <div>
          <h1 className="text-[15px] font-semibold">Markdown 板块报告</h1>
          <p className="text-[11px] text-muted-foreground">
            在左侧写 markdown：stock 代码块声明板块热力图，chart 代码块用 c zdfb 画涨跌分布、c zttj 画涨停统计。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setDark((value) => !value)}
            className="h-8 border border-border px-2 text-[11px] font-semibold"
          >
            {dark ? "深色" : "浅色"}
          </button>
          <Link href="/" className="h-8 border border-border px-2 text-[11px] font-semibold leading-8">
            返回热力图
          </Link>
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(320px,420px)_1fr]">
        <textarea
          value={markdown}
          onChange={(event) => setMarkdown(event.target.value)}
          spellCheck={false}
          className="h-full min-h-[320px] w-full resize-none border-b border-r border-border bg-background p-3 font-mono text-[12px] leading-relaxed outline-none lg:border-b-0"
        />

        <div className="min-h-0 overflow-y-auto p-4">
          <div className="space-y-8">
            {cards.length === 0 && (
              <p className="text-[12px] text-muted-foreground">
                还没有可渲染的指令。在 markdown 里加一个 stock 或 chart 代码块试试。
              </p>
            )}
            {cards.map((card) => {
              const state = states[card.id];
              return (
                <section key={card.id} className="space-y-2">
                  <h2 className="text-[13px] font-semibold">{card.heading}</h2>
                  {state?.status === "loading" && (
                    <p className="text-[11px] text-muted-foreground">加载中…</p>
                  )}
                  {state?.status === "error" && (
                    <p className="border border-rose-500/40 bg-rose-500/10 p-2 text-[11px] text-rose-300">
                      {state.message}
                    </p>
                  )}
                  {state?.status === "ready" && state.kind === "zdfb" && (
                    <ZdfbChart report={state.report} />
                  )}
                  {state?.status === "ready" && state.kind === "zttj" && (
                    <ZttjChart report={state.report} />
                  )}
                  {state?.status === "ready" && state.kind === "stocks" && (
                    <>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                        <span>{state.report.subtitle}</span>
                        <span>截至 {state.report.range.endDate}</span>
                        <span>
                          加权
                          <span className={statusClass(state.report.summary.weightedChangePct)}>
                            {formatCompactChange(state.report.summary.weightedChangePct)}
                          </span>
                        </span>
                        <span>
                          涨{state.report.summary.advanceCount} 平{state.report.summary.flatCount} 跌
                          {state.report.summary.declineCount}
                        </span>
                        <span>成交额 {formatTurnoverAmount(state.report.summary.turnoverAmount, "zh")}</span>
                        <span>
                          命中 {state.report.matchedCount}/{state.report.totalStocks} 只股票，展示前
                          {state.report.stocks.length}
                        </span>
                      </div>
                      <StockMap report={state.report} dark={dark} />
                      <div className="grid grid-cols-2 gap-1 text-[11px] sm:grid-cols-3 lg:grid-cols-4">
                        {state.report.stocks.map((stock) => (
                          <div
                            key={stock.code}
                            className={cn(
                              "flex items-center justify-between gap-2 border border-border px-2 py-1 tabular-nums",
                              statusClass(stock.changePct)
                            )}
                            title={stock.code + " · " + stock.boardName}
                          >
                            <span className="truncate">
                              {stock.name}
                              <span className="ml-1 text-[10px] opacity-60">{stock.code}</span>
                            </span>
                            <span>{formatCompactChange(stock.changePct)}</span>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                  {state?.status === "ready" && state.kind === "board" && (
                    <>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                        <span>{state.report.subtitle}</span>
                        <span>截至 {state.report.range.endDate}</span>
                        <span>
                          加权 
                          <span className={statusClass(state.report.summary.weightedChangePct)}>
                            {formatCompactChange(state.report.summary.weightedChangePct)}
                          </span>
                        </span>
                        <span>
                          涨{state.report.summary.advanceCount} 平{state.report.summary.flatCount} 跌
                          {state.report.summary.declineCount}
                        </span>
                        <span>成交额 {formatTurnoverAmount(state.report.summary.turnoverAmount, "zh")}</span>
                        <span>
                          命中 {state.report.matchedCount}/{state.report.totalBoards} 个板块，展示前
                          {state.report.boards.length}
                        </span>
                      </div>
                      <ReportMap report={state.report} dark={dark} />
                      <div className="grid grid-cols-2 gap-1 text-[11px] sm:grid-cols-3 lg:grid-cols-4">
                        {state.report.boards.map((board) => (
                          <div
                            key={board.name}
                            className={cn(
                              "flex items-center justify-between border border-border px-2 py-1 tabular-nums",
                              statusClass(board.changePct)
                            )}
                          >
                            <span className="truncate">{board.name}</span>
                            <span>{formatCompactChange(board.changePct)}</span>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      </div>
    </main>
  );
}
