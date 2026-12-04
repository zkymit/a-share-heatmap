"use client";

import { formatZdfbRatio, zdfbChartTitle, type ZdfbReport } from "@/lib/zdfb-report";

/**
 * 涨跌分布柱状图（c zdfb）。纯 div 渲染，不引入图表库：
 * 十根柱子（跌停板 → 涨停板）+ 底部一行「总计 / 停牌 / 涨跌比」，
 * 配色与热力图一致（涨红跌绿）。
 */

const upColor = "#e5372f";
const downColor = "#23913f";
/** 涨跌停那两根用更饱和的同色系，和「7% 以上」区分开。 */
const limitUpColor = "#ff5a52";
const limitDownColor = "#1fb457";

function barColor(key: string, tone: "up" | "down") {
  if (key === "limitUp") {
    return limitUpColor;
  }
  if (key === "limitDown") {
    return limitDownColor;
  }
  return tone === "up" ? upColor : downColor;
}

function niceStep(value: number) {
  if (value <= 0) {
    return 1;
  }
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const factor of [1, 2, 2.5, 5, 10]) {
    const candidate = factor * magnitude;
    if (candidate >= value) {
      return candidate;
    }
  }
  return 10 * magnitude;
}

/** 0 到 top 的整数刻度，降序返回（图从上往下画）。 */
function ticksFor(max: number) {
  const safeMax = max > 0 ? max : 1;
  const step = niceStep(safeMax / 6);
  const top = Math.ceil(safeMax / step) * step;
  const count = Math.round(top / step);
  return Array.from({ length: count + 1 }, (_, index) => top - index * step);
}

function barHeight(value: number, max: number) {
  if (value <= 0) {
    return 0;
  }
  // 个位数家数也保留一根可见的细柱。
  return Math.max((value / max) * 100, 1.2);
}

export function ZdfbChart({ report }: { report: ZdfbReport }) {
  const counts = report.counts;
  const buckets = report.buckets;
  const ticks = ticksFor(Math.max(0, ...buckets.map((bucket) => bucket.count)));
  const max = ticks[0];

  return (
    <figure className="border border-border bg-[#1b1b1b] px-4 pb-3 pt-4 text-white">
      <figcaption className="mb-5 text-center text-[15px] font-semibold tracking-wide">
        {zdfbChartTitle(report)}
      </figcaption>

      <div className="flex gap-3">
        <div className="flex h-[240px] w-10 shrink-0 flex-col justify-between pb-5 text-right text-[11px] tabular-nums text-white/70">
          {ticks.map((tick) => (
            <span key={tick}>{tick}</span>
          ))}
        </div>

        <div className="relative h-[240px] flex-1">
          <div className="absolute inset-x-0 top-0 bottom-5">
            {ticks.map((tick, index) => (
              <div
                key={tick}
                className="absolute inset-x-0 border-t border-dashed border-white/12"
                style={{ top: `${(index / (ticks.length - 1)) * 100}%` }}
              />
            ))}
          </div>

          <div className="absolute inset-x-0 top-0 bottom-5 flex items-end justify-between gap-1.5">
            {buckets.map((bucket) => (
              <div key={bucket.key} className="flex h-full w-full flex-col justify-end">
                <div
                  className="relative w-full"
                  style={{
                    height: `${barHeight(bucket.count, max)}%`,
                    background: barColor(bucket.key, bucket.tone),
                  }}
                  title={`${bucket.label}：${bucket.count} 家`}
                >
                  <span
                    className="absolute inset-x-0 -top-5 text-center text-[11px] font-semibold tabular-nums"
                    style={{ color: bucket.tone === "up" ? "#ff6b63" : "#4ade80" }}
                  >
                    {bucket.count}
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div className="absolute inset-x-0 bottom-0 flex justify-between gap-1.5 text-center text-[10px] leading-tight text-white/80">
            {buckets.map((bucket) => (
              <span key={bucket.key} className="w-full whitespace-nowrap">
                {bucket.label}
              </span>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 border-t border-white/10 pt-2 text-[11px] text-white/75">
        <span>
          总计：<span className="tabular-nums text-white">{counts.total}</span>家
        </span>
        <span>
          停牌：<span className="tabular-nums text-white">{counts.suspended}</span>家
        </span>
        <span title="十档合计（不含停牌与无涨跌幅的标的）">
          入档：<span className="tabular-nums text-white">{counts.bucketed}</span>家
        </span>
        <span title="上涨家数 ÷ 总家数（含停牌），不是上涨家数 ÷ 下跌家数">
          涨跌比：<span className="tabular-nums text-white">{formatZdfbRatio(report.ratio)}</span>
        </span>
      </div>
    </figure>
  );
}
