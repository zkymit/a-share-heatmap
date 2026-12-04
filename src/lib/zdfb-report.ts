/**
 * 涨跌分布（zdfb）报表：一张卡的十根柱子 + 底部一行汇总。
 *
 * 家数口径（后端 backend/range_server.py 计算）：
 * - 十档（跌 → 涨）：跌停板、跌7%以上、跌5~7%、跌2~5%、跌0~2%、
 *   涨0~2%、涨2~5%、涨5~7%、涨7%以上、涨停板
 * - 涨跌停为收盘价触及交易所涨跌停价（10% / 20% / 30%，主板 ST 5%），
 *   **单独成档**，不再重复计入「7% 以上」；十档里没有平盘档，±0.1% 的平盘带
 *   被两侧相邻档吸收（0 ~ 0.1% 进「涨0~2%」，-0.1% ~ 0 进「跌0~2%」）
 * - advance / flat / decline 按 ±0.1% 的平盘带划分（只用于涨跌比与页脚）
 * - suspended 为上一交易日有记录、当日无记录；total 含停牌
 * - bucketed 为十档合计；没有涨跌幅的（缺字段）不进任何一档
 * - ratio = advance / total × 100（涨跌比）
 */
export type ZdfbBucketKey =
  | "limitDown"
  | "downGte7"
  | "down5To7"
  | "down2To5"
  | "down0To2"
  | "up0To2"
  | "up2To5"
  | "up5To7"
  | "upGte7"
  | "limitUp";

export type ZdfbBucket = {
  key: ZdfbBucketKey;
  label: string;
  /** up 红 / down 绿，只决定柱色。 */
  tone: "up" | "down";
  count: number;
};

export type ZdfbCounts = {
  limitUp: number;
  limitDown: number;
  advance: number;
  flat: number;
  decline: number;
  suspended: number;
  total: number;
  /** 十档合计（= total - 停牌 - 没有涨跌幅的）。 */
  bucketed: number;
};

export type ZdfbReport = {
  /** YYYY-MM-DD */
  date: string;
  /** 上一交易日，YYYY-MM-DD */
  anchorDate: string;
  title: string;
  counts: ZdfbCounts;
  /** 十档，顺序即图上的从左到右（跌 → 涨）。 */
  buckets: ZdfbBucket[];
  /** 上涨家数 / 总家数，百分比；无数据时为 null。 */
  ratio: number | null;
  updatedAt: string;
};

export type ZdfbApiResponse = {
  success?: boolean;
  report?: ZdfbReport;
  message?: string;
  detail?: string;
};

export function zdfbChartTitle(report: ZdfbReport) {
  return `${report.date} ${report.title}`;
}

export function formatZdfbRatio(ratio: number | null) {
  return ratio === null ? "--" : `${ratio.toFixed(2)}%`;
}
