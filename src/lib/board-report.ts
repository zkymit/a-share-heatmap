import type { MarketKey, RangeQuery } from "@/lib/market-heatmap";
import { getRangeHeatmapData, type RangeHeatmapResponse } from "@/lib/market-heatmap";

import {
  changeFilterMatches,
  describeInstruction,
  periodQueryFor,
  type ReportInstruction,
} from "@/lib/report-instructions";

export type BoardReportItem = {
  name: string;
  changePct: number | null;
  /** Board weight: sum of float market cap of the boards stock members. */
  value: number;
  turnoverAmount: number;
  stockCount: number;
  advanceCount: number;
  flatCount: number;
  declineCount: number;
  /** Top-weight members, for the tooltip / drill-down list. */
  topStocks: Array<{ code: string; name: string; changePct: number | null; value: number }>;
};

export type StockReportItem = {
  code: string;
  name: string;
  boardName: string;
  changePct: number;
  /** Float market cap, drives the tile area. */
  value: number;
  turnoverAmount: number;
};

export type StockReport = {
  title: string;
  subtitle: string;
  market: MarketKey;
  range: RangeHeatmapResponse["range"];
  stocks: StockReportItem[];
  /** Stocks that matched before applying the count limit. */
  matchedCount: number;
  totalStocks: number;
  summary: {
    advanceCount: number;
    flatCount: number;
    declineCount: number;
    turnoverAmount: number;
    weightedChangePct: number | null;
  };
  updatedAt: string;
};

export type BoardReport = {
  title: string;
  subtitle: string;
  market: MarketKey;
  range: RangeHeatmapResponse["range"];
  boards: BoardReportItem[];
  /** Boards that matched before applying the `boards` limit. */
  matchedCount: number;
  totalBoards: number;
  /** Stocks behind the rendered boards. */
  stockCount: number;
  summary: {
    advanceCount: number;
    flatCount: number;
    declineCount: number;
    turnoverAmount: number;
    weightedChangePct: number | null;
  };
  updatedAt: string;
};

function boardChangeFromNodes(nodes: RangeHeatmapResponse["treemap"]["nodes"]) {
  const boards: BoardReportItem[] = [];

  for (const node of nodes) {
    let weightedSum = 0;
    let weightedValue = 0;
    let advanceCount = 0;
    let flatCount = 0;
    let declineCount = 0;
    let turnoverAmount = 0;

    for (const stock of node.children) {
      turnoverAmount += stock.turnoverAmount;
      if (stock.changePct === null) {
        continue;
      }
      if (stock.changePct > 0.1) {
        advanceCount += 1;
      } else if (stock.changePct < -0.1) {
        declineCount += 1;
      } else {
        flatCount += 1;
      }
      // Float-market-cap weighting matches the heatmap area semantics.
      weightedSum += stock.changePct * stock.value;
      weightedValue += stock.value;
    }

    const topStocks = [...node.children]
      .sort((left, right) => right.value - left.value)
      .slice(0, 5)
      .map((stock) => ({
        code: stock.code,
        name: stock.name,
        changePct: stock.changePct,
        value: stock.value,
      }));

    boards.push({
      name: node.name,
      changePct: weightedValue > 0 ? weightedSum / weightedValue : null,
      value: node.value,
      turnoverAmount,
      stockCount: node.stockCount,
      advanceCount,
      flatCount,
      declineCount,
      topStocks,
    });
  }

  return boards;
}

export function buildBoardReport(instruction: ReportInstruction, data: RangeHeatmapResponse): BoardReport {
  const allBoards = boardChangeFromNodes(data.treemap.nodes);
  const filtered = allBoards.filter((board) =>
    board.changePct === null ? false : changeFilterMatches(board.changePct, instruction.change)
  );

  const sorted = [...filtered].sort((left, right) => {
    if (instruction.sort === "size") {
      return right.value - left.value;
    }
    const leftChange = left.changePct ?? 0;
    const rightChange = right.changePct ?? 0;
    return instruction.sort === "change-asc" ? leftChange - rightChange : rightChange - leftChange;
  });

  const boards = sorted.slice(0, instruction.boards);
  const stockCount = boards.reduce((sum, board) => sum + board.stockCount, 0);
  const advanceCount = boards.reduce((sum, board) => sum + board.advanceCount, 0);
  const flatCount = boards.reduce((sum, board) => sum + board.flatCount, 0);
  const declineCount = boards.reduce((sum, board) => sum + board.declineCount, 0);
  const turnoverAmount = boards.reduce((sum, board) => sum + board.turnoverAmount, 0);
  const weightedSum = boards.reduce((sum, board) => sum + (board.changePct ?? 0) * board.value, 0);
  const weightedValue = boards.reduce((sum, board) => sum + board.value, 0);

  return {
    title: instruction.title,
    subtitle: describeInstruction(instruction),
    market: instruction.market,
    range: data.range,
    boards,
    matchedCount: filtered.length,
    totalBoards: allBoards.length,
    stockCount,
    summary: {
      advanceCount,
      flatCount,
      declineCount,
      turnoverAmount,
      weightedChangePct: weightedValue > 0 ? weightedSum / weightedValue : null,
    },
    updatedAt: data.treemap.updatedAt,
  };
}

export async function getBoardReport(instruction: ReportInstruction): Promise<BoardReport> {
  const query = periodQueryFor(instruction) as RangeQuery;
  const data = await getRangeHeatmapData(instruction.market, query);
  return buildBoardReport(instruction, data);
}

/** 个股热力图：把板块里的成员摊平，再按涨跌幅排序取前 N。 */
export function buildStockReport(instruction: ReportInstruction, data: RangeHeatmapResponse): StockReport {
  const allStocks: StockReportItem[] = [];

  for (const node of data.treemap.nodes) {
    for (const stock of node.children) {
      if (stock.changePct === null) {
        continue;
      }
      allStocks.push({
        code: stock.code,
        name: stock.name,
        boardName: node.name,
        changePct: stock.changePct,
        value: Math.max(stock.value, 1),
        turnoverAmount: stock.turnoverAmount,
      });
    }
  }

  const filtered = allStocks.filter((stock) => changeFilterMatches(stock.changePct, instruction.change));
  const sorted = [...filtered].sort((left, right) => {
    if (instruction.sort === "size") {
      return right.value - left.value;
    }
    return instruction.sort === "change-asc"
      ? left.changePct - right.changePct
      : right.changePct - left.changePct;
  });

  const stocks = sorted.slice(0, instruction.boards);
  let advanceCount = 0;
  let flatCount = 0;
  let declineCount = 0;
  let turnoverAmount = 0;
  let weightedSum = 0;
  let weightedValue = 0;

  for (const stock of stocks) {
    if (stock.changePct > 0.1) {
      advanceCount += 1;
    } else if (stock.changePct < -0.1) {
      declineCount += 1;
    } else {
      flatCount += 1;
    }
    turnoverAmount += stock.turnoverAmount;
    weightedSum += stock.changePct * stock.value;
    weightedValue += stock.value;
  }

  return {
    title: instruction.title,
    subtitle: describeInstruction(instruction),
    market: instruction.market,
    range: data.range,
    stocks,
    matchedCount: filtered.length,
    totalStocks: allStocks.length,
    summary: {
      advanceCount,
      flatCount,
      declineCount,
      turnoverAmount,
      weightedChangePct: weightedValue > 0 ? weightedSum / weightedValue : null,
    },
    updatedAt: data.treemap.updatedAt,
  };
}

export async function getStockReport(instruction: ReportInstruction): Promise<StockReport> {
  const query = periodQueryFor(instruction) as RangeQuery;
  const data = await getRangeHeatmapData(instruction.market, query);
  return buildStockReport(instruction, data);
}
