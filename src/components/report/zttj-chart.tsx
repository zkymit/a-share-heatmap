"use client";

import {
  bigMarketValueGroups,
  formatDrawdown,
  formatDrawdownRatio,
  formatMarketValue,
  groupStocksByBoard,
  multiBoardGroups,
  shallowDrawdownStocks,
  zttjChartTitle,
  type ZttjBoardGroup,
  type ZttjReport,
} from "@/lib/zttj-report";

/**
 * 涨停统计（c zttj）。纯 div 渲染，不引入图表库，三张图同卡：
 *   1. 连续涨停板分布（首板 / 2 板 / …），落差过大时标「断层」，下部按板块统计只数；
 *   2. 流通市值分布（<50 亿 … 1000 亿以上）横向条，下部把 100 亿以上按市值档位 / 板块列股票名；
 *   3. 近 365 日回撤散点 + 中位数，底部按 20 个百分点一档统计只数，再按板块列回撤 0~20% 的股票。
 */

const ORANGE = "#ff7a45";
const ORANGE_SOFT = "#ffb185";
const BLUE = "#bcd3e8";
const TEAL = "#2ee6a8";
const TEAL_DIM = "rgba(46, 230, 168, 0.72)";

/** 第 0/1 档用暖色强调，其余用浅蓝，和参考图一致。 */
function barColor(index: number) {
  if (index === 0) {
    return ORANGE;
  }
  if (index === 1) {
    return ORANGE_SOFT;
  }
  return BLUE;
}

/** 稳定散点高度：同一只股票每次渲染都落在同一高度，避免抖动。 */
function dotOffset(code: string) {
  let hash = 0;
  for (let index = 0; index < code.length; index += 1) {
    hash = (hash * 31 + code.charCodeAt(index)) % 9973;
  }
  return 8 + (hash % 76);
}

/** 相邻两档落差 ≥ 3 倍时标断层（参考图里是首板 114 → 2 板 6）；否则返回 null。 */
function findGap(counts: number[]) {
  let bestIndex = -1;
  let bestRatio = 0;
  for (let index = 1; index < counts.length; index += 1) {
    const previous = counts[index - 1];
    if (previous < 5) {
      continue;
    }
    const ratio = previous / Math.max(counts[index], 1);
    if (ratio >= 3 && ratio > bestRatio) {
      bestRatio = ratio;
      bestIndex = index;
    }
  }
  return bestIndex < 0 ? null : bestIndex;
}

/** 一个板块的股票名，图二 / 图三共用。 */
function BoardNameList({ group, tone }: { group: ZttjBoardGroup; tone: string }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <span
        className="shrink-0 rounded-sm bg-white/[0.06] px-1 text-[10px] leading-4 text-white/55"
      >
        {group.boardName}
        <span className="ml-1 tabular-nums opacity-60">{group.stocks.length}</span>
      </span>
      {group.stocks.map((stock) => (
        <span
          key={stock.code}
          className="text-[11px]"
          style={{ color: tone }}
          title={`${stock.code} · ${formatMarketValue(stock.floatMv)} · ${stock.boards} 板`}
        >
          {stock.name}
        </span>
      ))}
    </div>
  );
}

export function ZttjChart({ report }: { report: ZttjReport }) {
  const boards = report.boards;
  const lastNonZero = boards.reduce((acc, bucket, index) => (bucket.count > 0 ? index : acc), 0);
  const visible = boards.slice(0, Math.min(boards.length, Math.max(6, lastNonZero + 1)));
  const maxBoard = Math.max(1, ...visible.map((bucket) => bucket.count));
  const gapIndex = findGap(visible.map((bucket) => bucket.count));

  const marketValue = report.marketValue;
  const maxMarket = Math.max(1, ...marketValue.map((bucket) => bucket.count));

  const drawdown = report.drawdown;
  const median = drawdown.median;
  const points = report.stocks.filter((stock) => stock.drawdown !== null);
  const maxDepth = Math.max(1, ...points.map((stock) => -(stock.drawdown as number)));
  const axisMax = Math.max(20, Math.ceil(maxDepth / 20) * 20);
  const ticks = Array.from({ length: axisMax / 20 + 1 }, (_, index) => -index * 20);

  const boardGroups = groupStocksByBoard(report.stocks);
  const maxBoardGroup = Math.max(1, ...boardGroups.map((group) => group.stocks.length));

  const multiGroups = multiBoardGroups(report.stocks);
  const multiTotal = multiGroups.reduce(
    (sum, bucket) => sum + bucket.groups.reduce((count, group) => count + group.stocks.length, 0),
    0
  );

  const mvLabels = new Map(marketValue.map((bucket) => [bucket.key, bucket.label]));
  const bigGroups = bigMarketValueGroups(report.stocks, mvLabels);
  const bigTotal = bigGroups.reduce(
    (sum, bucket) => sum + bucket.groups.reduce((count, group) => count + group.stocks.length, 0),
    0
  );

  const shallowGroups = groupStocksByBoard(shallowDrawdownStocks(report.stocks));
  const shallowTotal = shallowGroups.reduce((sum, group) => sum + group.stocks.length, 0);
  return (
    <figure className="space-y-6 border border-border bg-[#1b1b1b] px-4 pb-4 pt-4 text-white">
      <figcaption className="text-center text-[15px] font-semibold tracking-wide">
        {zttjChartTitle(report)}
      </figcaption>

      <section>
        <div className="mb-3 flex items-baseline justify-between">
          <h3 className="text-[12px] font-semibold text-white/80">连续涨停板分布</h3>
          <span className="text-[11px] text-white/45">共 {report.total} 只涨停</span>
        </div>
        <div className="relative">
          <div className="relative flex items-end gap-2" style={{ height: 176 }}>
            {gapIndex !== null && (
              <div
                className="pointer-events-none absolute inset-y-0 z-10 border-l border-dashed border-amber-300/70"
                style={{ left: `${(gapIndex / visible.length) * 100}%` }}
              >
                <span className="absolute -top-0.5 left-1 whitespace-nowrap text-[10px] font-semibold text-amber-300">
                  断层
                </span>
              </div>
            )}
            {visible.map((bucket, index) => (
              <div key={bucket.boards} className="flex h-full flex-1 flex-col items-center justify-end">
                <span className="mb-1 text-[13px] font-semibold tabular-nums">{bucket.count}</span>
                <div
                  className="w-full max-w-[110px] rounded-t-[2px]"
                  style={{
                    height: `${Math.max(bucket.count === 0 ? 2 : 8, (bucket.count / maxBoard) * 148)}px`,
                    background: bucket.count === 0 ? "rgba(255,255,255,0.16)" : barColor(index),
                  }}
                  title={`${bucket.label}：${bucket.count} 只`}
                />
              </div>
            ))}
          </div>
          <div className="mt-1 flex gap-2 text-center text-[11px] text-white/60">
            {visible.map((bucket) => (
              <span key={bucket.boards} className="flex-1 truncate">
                {bucket.label}
              </span>
            ))}
          </div>
        </div>

        <div className="mt-4 border-t border-white/10 pt-3">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="text-[11px] font-semibold text-white/70">涨停股票按板块统计</span>
            <span className="text-[10px] text-white/40">
              共 {boardGroups.length} 个板块 / {report.total} 只
            </span>
          </div>
          <div className="grid max-h-[240px] grid-cols-1 gap-x-5 gap-y-1.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
            {boardGroups.map((group) => (
              <div key={group.boardName} className="flex items-center gap-2">
                <span className="w-[64px] shrink-0 truncate text-right text-[11px] text-white/60" title={group.boardName}>
                  {group.boardName}
                </span>
                <div className="h-3.5 flex-1 overflow-hidden rounded-sm bg-white/[0.06]">
                  <div
                    className="h-full rounded-sm"
                    style={{
                      width: `${Math.max((group.stocks.length / maxBoardGroup) * 100, 4)}%`,
                      background: ORANGE_SOFT,
                    }}
                  />
                </div>
                <span className="w-[30px] shrink-0 text-[11px] font-semibold tabular-nums">
                  {group.stocks.length}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-4 border-t border-white/10 pt-3">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="text-[11px] font-semibold text-white/70">二板及以上：连板 › 板块 › 股票</span>
            <span className="text-[10px] text-white/40">{multiTotal} 只</span>
          </div>
          {multiGroups.length === 0 ? (
            <p className="text-[11px] text-white/35">当日没有二板及以上的股票。</p>
          ) : (
            <div className="space-y-3">
              {multiGroups.map((bucket) => (
                <div key={bucket.boards} className="space-y-1.5">
                  <div className="flex items-baseline gap-2">
                    <span className="text-[11px] font-semibold" style={{ color: ORANGE }}>
                      {bucket.label}
                    </span>
                    <span className="text-[10px] text-white/40">
                      {bucket.groups.reduce((count, group) => count + group.stocks.length, 0)} 只 /{" "}
                      {bucket.groups.length} 个板块
                    </span>
                  </div>
                  <div className="space-y-1 border-l border-white/10 pl-3">
                    {bucket.groups.map((group) => (
                      <BoardNameList key={group.boardName} group={group} tone="#ffd7c2" />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
      <section className="border-t border-white/10 pt-4">
        <h3 className="mb-2 text-[12px] font-semibold text-white/80">流通市值分布</h3>
        <div className="space-y-1.5">
          {marketValue.map((bucket, index) => (
            <div key={bucket.key} className="flex items-center gap-3">
              <span className="w-[86px] shrink-0 text-right text-[11px] text-white/60">
                {bucket.label}
              </span>
              <div className="relative h-6 flex-1 overflow-hidden rounded-full bg-[#22303f]">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: bucket.count === 0 ? 0 : `${Math.max((bucket.count / maxMarket) * 100, 1.5)}%`,
                    background: barColor(index),
                  }}
                />
              </div>
              <span className="w-[46px] shrink-0 text-[12px] font-semibold tabular-nums">
                {bucket.count} 只
              </span>
            </div>
          ))}
        </div>

        <div className="mt-4 border-t border-white/10 pt-3">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="text-[11px] font-semibold text-white/70">100 亿以上：市值档位 › 板块 › 股票</span>
            <span className="text-[10px] text-white/40">{bigTotal} 只</span>
          </div>
          {bigGroups.length === 0 && (
            <p className="text-[11px] text-white/35">当日没有 100 亿以上的涨停股。</p>
          )}
          <div className="space-y-3">
            {bigGroups.map((bucket) => (
              <div key={bucket.key} className="space-y-1.5">
                <div className="flex items-baseline gap-2">
                  <span className="text-[11px] font-semibold" style={{ color: ORANGE }}>
                    {bucket.label}
                  </span>
                  <span className="text-[10px] text-white/40">
                    {bucket.groups.reduce((count, group) => count + group.stocks.length, 0)} 只 /{" "}
                    {bucket.groups.length} 个板块
                  </span>
                </div>
                <div className="space-y-1 border-l border-white/10 pl-3">
                  {bucket.groups.map((group) => (
                    <BoardNameList key={group.boardName} group={group} tone="#e6eef8" />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
      <section className="border-t border-white/10 pt-4">
        <div className="mb-2 flex items-baseline justify-between">
          <h3 className="text-[12px] font-semibold text-white/80">近 365 日回撤</h3>
          <span className="text-[11px] text-white/45">
            {drawdown.windowStart} ~ {drawdown.windowEnd}
          </span>
        </div>

        <div className="flex items-start gap-5">
          <div className="shrink-0">
            <div className="text-[34px] font-semibold leading-none" style={{ color: TEAL }}>
              {formatDrawdown(median)}
            </div>
            <div className="mt-1 text-[12px] text-white/70">中位数回撤</div>
            <div className="text-[10px] text-white/40">从区间最高收盘算起</div>
          </div>

          <div className="min-w-0 flex-1">
            <div className="relative" style={{ height: 96 }}>
              {median !== null && (
                <div
                  className="absolute inset-y-0 z-10 border-l border-amber-300/70"
                  style={{ left: `${Math.min(Math.max((-median / axisMax) * 100, 0), 100)}%` }}
                >
                  <span className="absolute -top-0.5 left-1 whitespace-nowrap text-[10px] font-semibold text-amber-300">
                    中位数 {formatDrawdown(median)}
                  </span>
                </div>
              )}
              {points.map((stock) => (
                <span
                  key={stock.code}
                  className="absolute h-[5px] w-[5px] -translate-x-1/2 rounded-full"
                  style={{
                    left: `${Math.min(Math.max((-(stock.drawdown as number) / axisMax) * 100, 0), 100)}%`,
                    top: `${dotOffset(stock.code)}%`,
                    background: TEAL_DIM,
                  }}
                  title={`${stock.name} ${stock.code}：${formatDrawdown(stock.drawdown)}`}
                />
              ))}
              <div className="absolute inset-x-0 bottom-0 border-t border-white/15" />
            </div>
            <div className="relative mt-1 h-4 text-[10px] text-white/40">
              {ticks.map((tick) => (
                <span
                  key={tick}
                  className="absolute -translate-x-1/2 tabular-nums"
                  style={{ left: `${(-tick / axisMax) * 100}%` }}
                >
                  {tick === 0 ? "0%" : `${tick}%`}
                </span>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {drawdown.buckets.map((bucket) => (
            <div key={bucket.key} className="border border-white/10 bg-white/[0.02] px-2.5 py-2">
              <div className="text-[10px] text-white/50">回撤 {bucket.label}</div>
              <div className="mt-0.5 flex items-baseline justify-between gap-1">
                <span className="text-[17px] font-semibold tabular-nums" style={{ color: TEAL }}>
                  {bucket.count} 只
                </span>
                <span className="text-[10px] tabular-nums text-white/45">
                  {formatDrawdownRatio(bucket.ratio)}
                </span>
              </div>
            </div>
          ))}
        </div>

        <p className="mt-2 text-[10px] text-white/40">
          样本 {drawdown.counted} 只
          {drawdown.missing > 0 ? `（${drawdown.missing} 只上市不足一年未计入）` : ""}
          ，回撤超 50% 的 {drawdown.deepCount} 只（{formatDrawdownRatio(drawdown.deepRatio)}）。
        </p>

        <div className="mt-3 border-t border-white/10 pt-3">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="text-[11px] font-semibold text-white/70">回撤 0~20%：按板块</span>
            <span className="text-[10px] text-white/40">{shallowTotal} 只</span>
          </div>
          {shallowGroups.length === 0 ? (
            <p className="text-[11px] text-white/35">当日没有回撤落在 0~20% 的涨停股。</p>
          ) : (
            <div className="space-y-1 border-l border-white/10 pl-3">
              {shallowGroups.map((group) => (
                <BoardNameList key={group.boardName} group={group} tone={TEAL} />
              ))}
            </div>
          )}
        </div>
      </section>
    </figure>
  );
}
