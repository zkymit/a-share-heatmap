/**
 * 涨停统计（zttj）报表：一张卡里三张图，数据由 backend/range_server.py 计算。
 *
 * 口径：
 * - 图一 连板：按交易所涨停价逐日回推，含统计日当天；8 板及以上并入最后一列。
 * - 图二 市值：按统计日流通市值（float_mv，元）分六档。
 * - 图三 回撤：每只涨停股取「涨停前一日往前 365 个自然日」区间，用前复权收盘价算
 *   (区间末收盘 / 区间最高收盘 - 1)；按 20 个百分点一档统计只数，20% 恰好归第一档。
 *
 * 板块名不在后端：DuckDb-Stock 日线没有行业字段，服务端用内置快照（同热力图）按代码补齐。
 */

export type ZttjBoardBucket = {
  /** 1 = 首板；8 表示「8 板以上」。 */
  boards: number;
  label: string;
  count: number;
};

export type ZttjMarketValueBucket = {
  key: string;
  label: string;
  count: number;
};

export type ZttjDrawdownBucket = {
  key: string;
  label: string;
  count: number;
  /** 占可计算回撤股票数的百分比；样本为 0 时为 null。 */
  ratio: number | null;
};

/** 一只涨停股票的明细：三张图下部的列表都从这里派生。 */
export type ZttjStock = {
  code: string;
  name: string;
  /** 一级板块名；内置快照里查不到时为空串。 */
  boardName: string;
  /** 流通市值，元。 */
  floatMv: number;
  /** 与 report.marketValue 的 key 对应：lt50 / 50to100 / 100to200 / 200to500 / 500to1000 / gte1000。 */
  mvBucket: string;
  /** 连板数，含统计日当天。 */
  boards: number;
  /** 负值，例如 -31.5 表示回撤 31.5%；无日线（上市不足一年）时为 null。 */
  drawdown: number | null;
};

export type ZttjDrawdown = {
  /** 回撤窗口：涨停前一日往前 365 个自然日。 */
  windowStart: string;
  windowEnd: string;
  median: number | null;
  buckets: ZttjDrawdownBucket[];
  /** 有日线可算回撤的只数。 */
  counted: number;
  /** 上市不足窗口、无日线的只数。 */
  missing: number;
  /** 回撤超过 50% 的只数与占比。 */
  deepCount: number;
  deepRatio: number | null;
};

export type ZttjReport = {
  /** YYYY-MM-DD，统计日（最近交易日或指定交易日）。 */
  date: string;
  /** YYYY-MM-DD，涨停前一日，也是回撤窗口的右端。 */
  anchorDate: string;
  title: string;
  /** 统计日涨停股票只数。 */
  total: number;
  boards: ZttjBoardBucket[];
  marketValue: ZttjMarketValueBucket[];
  /** 全部涨停股票明细，按连板降序、市值降序。 */
  stocks: ZttjStock[];
  drawdown: ZttjDrawdown;
  updatedAt: string;
};

/** 100 亿以上的四档，图二的二级列表只列这些。 */
export const bigMarketValueKeys = ["100to200", "200to500", "500to1000", "gte1000"] as const;

export function isBigMarketValue(bucketKey: string) {
  return (bigMarketValueKeys as readonly string[]).includes(bucketKey);
}

export function zttjChartTitle(report: ZttjReport) {
  return `${report.date} ${report.title}`;
}

export function formatDrawdown(value: number | null) {
  return value === null ? "--" : `${value.toFixed(1)}%`;
}

export function formatDrawdownRatio(ratio: number | null) {
  return ratio === null ? "--" : `${ratio.toFixed(0)}%`;
}

export function formatMarketValue(floatMv: number) {
  if (!floatMv) {
    return "--";
  }
  return `${(floatMv / 1e8).toFixed(0)} 亿`;
}

export type ZttjBoardGroup = {
  boardName: string;
  stocks: ZttjStock[];
};

export type ZttjBoardsGroup = {
  boards: number;
  label: string;
  groups: ZttjBoardGroup[];
};

const unclassifiedBoard = "未分类";

/** 按一级板块分组；没有板块名的归到「未分类」，组内按连板降序、市值降序。 */
export function groupStocksByBoard(stocks: ZttjStock[]): ZttjBoardGroup[] {
  const groups = new Map<string, ZttjStock[]>();
  for (const stock of stocks) {
    const key = stock.boardName || unclassifiedBoard;
    const list = groups.get(key) ?? [];
    list.push(stock);
    groups.set(key, list);
  }

  return Array.from(groups.entries())
    .map(([boardName, list]) => ({
      boardName,
      stocks: list.slice().sort((left, right) => {
        if (right.boards !== left.boards) {
          return right.boards - left.boards;
        }
        return right.floatMv - left.floatMv;
      }),
    }))
    .sort((left, right) => {
      if (right.stocks.length !== left.stocks.length) {
        return right.stocks.length - left.stocks.length;
      }
      return left.boardName.localeCompare(right.boardName, "zh");
    });
}

/** 图三：回撤落在 0~20% 的股票（20% 恰好算第一档，与后端分桶一致）。 */
export function shallowDrawdownStocks(stocks: ZttjStock[]) {
  return stocks.filter(
    (stock) => stock.drawdown !== null && stock.drawdown >= -20 && stock.drawdown <= 0
  );
}

/**
 * 图一附注：二板及以上，按连板数（2 板 / 3 板 / …）分组，组内再按板块分组。
 * 连板数按实际出现的种类升序排列，空档不占位。
 */
export function multiBoardGroups(stocks: ZttjStock[]): ZttjBoardsGroup[] {
  const byBoards = new Map<number, ZttjStock[]>();
  for (const stock of stocks) {
    if (stock.boards < 2) {
      continue;
    }
    const list = byBoards.get(stock.boards) ?? [];
    list.push(stock);
    byBoards.set(stock.boards, list);
  }

  return Array.from(byBoards.entries())
    .sort((left, right) => left[0] - right[0])
    .map(([boards, list]) => ({
      boards,
      label: `${boards} 板`,
      groups: groupStocksByBoard(list),
    }));
}

/** 图二：100 亿以上的股票，按市值档位再按板块分组。 */
export function bigMarketValueGroups(stocks: ZttjStock[], labels: Map<string, string>) {
  return bigMarketValueKeys
    .map((key) => ({
      key,
      label: labels.get(key) ?? key,
      groups: groupStocksByBoard(stocks.filter((stock) => stock.mvBucket === key)),
    }))
    .filter((bucket) => bucket.groups.length > 0);
}
