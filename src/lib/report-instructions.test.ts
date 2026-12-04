import { describe, expect, it } from "vitest";

import {
  changeFilterMatches,
  describeInstruction,
  parseChangeFilter,
  parseChartDsl,
  parseChartTarget,
  parseInstructionBody,
  parseReportMarkdown,
  parseStockDsl,
  periodQueryFor,
  type ChartInstruction,
} from "./report-instructions";

/** chart 是 zdfb / zttj 的联合类型，测试里只关心日期参数 target。 */
function chartTarget(chart: ChartInstruction | null | undefined) {
  return chart?.target;
}

describe("markdown 指令解析", () => {
  it("只有 ```stock 代码块会成为卡片，且沿用最近的标题", () => {
    const cards = parseReportMarkdown([
      "# 总览",
      "",
      "## 近 20 日",
      "",
      "```stock",
      '{ "period": "20d", "boards": 6 }',
      "```",
      "",
      "## 普通代码块",
      "",
      "```js",
      "console.log(1)",
      "```",
    ].join("\n"));

    expect(cards).toHaveLength(1);
    expect(cards[0].heading).toBe("近 20 日");
    expect(cards[0].instruction.boards).toBe(6);
    expect(cards[0].instruction.days).toBe(20);
    expect(cards[0].error).toBeNull();
  });

  it("周期支持 day / 5d / 10d / 20d / 60d / ytd 与显式区间", () => {
    expect(parseInstructionBody('{ "period": "day" }', "x").instruction.days).toBe(1);
    expect(parseInstructionBody('{ "period": "5d" }', "x").instruction.periodLabel).toBe("近 5 个交易日");
    expect(parseInstructionBody('{ "period": "60d" }', "x").instruction.days).toBe(60);
    const ytd = parseInstructionBody('{ "period": "ytd" }', "x").instruction;
    expect(ytd.days).toBeNull();
    expect(ytd.range?.end).toBe("today");

    const explicit = parseInstructionBody('{ "period": "2026-01-05~2026-03-01" }', "x").instruction;
    expect(explicit.range).toEqual({ start: "2026-01-05", end: "2026-03-01" });
    expect(explicit.days).toBeNull();
  });

  it("非法周期与板块数量给出可读错误", () => {
    expect(parseInstructionBody('{ "period": "3d" }', "x").error).toContain("period");
    expect(parseInstructionBody('{ "boards": 0 }', "x").error).toContain("boards");
    expect(parseInstructionBody('{ "boards": 200 }', "x").error).toContain("boards");
    expect(parseInstructionBody("{ not json", "x").error).toContain("JSON");
  });

  it("涨跌幅条件支持 >= / <= / 区间 / abs", () => {
    expect(parseChangeFilter(">=3%")).toEqual({ min: 3, max: null, absolute: false });
    expect(parseChangeFilter("<=-3%")).toEqual({ min: null, max: -3, absolute: false });
    expect(parseChangeFilter("3%~8%")).toEqual({ min: 3, max: 8, absolute: false });
    expect(parseChangeFilter("abs>=5%")).toEqual({ min: 5, max: null, absolute: true });
    expect(parseChangeFilter("-8%~-3%")).toEqual({ min: -8, max: -3, absolute: false });
    expect("error" in parseChangeFilter("3%~<")).toBe(true);
    expect("error" in parseChangeFilter("8%~3%")).toBe(true);
  });

  it("changeFilterMatches 按普通值与绝对值两种口径过滤", () => {
    expect(changeFilterMatches(5, { min: 3, max: null, absolute: false })).toBe(true);
    expect(changeFilterMatches(-5, { min: 3, max: null, absolute: false })).toBe(false);
    expect(changeFilterMatches(-5, { min: 3, max: null, absolute: true })).toBe(true);
    expect(changeFilterMatches(0, null)).toBe(true);
  });

  it("periodQueryFor 把相对周期转成 days，把显式区间转成 start/end", () => {
    const preset = parseInstructionBody('{ "period": "10d" }', "x").instruction;
    expect(periodQueryFor(preset)).toEqual({ days: "10" });

    const explicit = parseInstructionBody('{ "period": "2026-01-05~2026-03-01" }', "x").instruction;
    expect(periodQueryFor(explicit)).toEqual({ start: "20260105", end: "20260301" });
  });

  it("describeInstruction 复述周期、板块数与排序", () => {
    const instruction = parseInstructionBody(
      '{ "period": "20d", "boards": 8, "change": ">=3%", "sort": "size" }',
      "x"
    ).instruction;
    const text = describeInstruction(instruction);
    expect(text).toContain("近 20 个交易日");
    expect(text).toContain("前 8 个板块");
    expect(text).toContain("≥ 3%");
    expect(text).toContain("成交额");
  });
});
describe("视频 j 指令（薄翻译层）", () => {
  it("parseStockDsl 只认 j 开头的指令", () => {
    expect(parseStockDsl("json: {}")).toBeNull();
    const parsed = parseStockDsl("j - -20, @5");
    expect(parsed?.instruction.boards).toBe(5);
    expect(parsed?.error).toBeNull();
  });

  it("j - -4 @5：往前第 4 个交易日那一天，不是近 4 个交易日", () => {
    const parsed = parseInstructionBody("j - -4 @5", "往前第 4 个交易日");
    expect(parsed.error).toBeNull();
    // 单日快照：days 必须为 null，区间涨跌会被误读成 4 天累计。
    expect(parsed.instruction.days).toBeNull();
    expect(parsed.instruction.offset).toBe(4);
    expect(parsed.instruction.boards).toBe(5);
    expect(parsed.instruction.sort).toBe("change-desc");
    expect(parsed.instruction.periodLabel).toBe("往前第 4 个交易日");
    // 前端没有交易日历，偏移量交给后端换算成具体日期。
    expect(periodQueryFor(parsed.instruction)).toEqual({ offset: "4" });
  });

  it("j - -1 @5：-1 就是最近 1 个交易日，等于当日", () => {
    const parsed = parseInstructionBody("j - -1 @5", "当日");
    expect(parsed.error).toBeNull();
    expect(parsed.instruction.days).toBeNull();
    expect(parsed.instruction.offset).toBe(1);
    expect(parsed.instruction.boards).toBe(5);
    expect(parsed.instruction.periodLabel).toBe("当日");
    expect(periodQueryFor(parsed.instruction)).toEqual({ offset: "1" });
  });

  it("j - -5, 的标签写成交易日，不写自然日", () => {
    const parsed = parseInstructionBody("j - -5, @3", "往前第 5 个交易日");
    expect(parsed.instruction.days).toBeNull();
    expect(parsed.instruction.offset).toBe(5);
    expect(parsed.instruction.periodLabel).toBe("往前第 5 个交易日");
  });

  it("j - 20d @5：区间写法仍是「近 20 个交易日」", () => {
    const parsed = parseInstructionBody("j - 20d @5", "近 20 日");
    expect(parsed.error).toBeNull();
    expect(parsed.instruction.days).toBe(20);
    expect(parsed.instruction.offset).toBeNull();
    expect(parsed.instruction.periodLabel).toBe("近 20 个交易日");
    expect(periodQueryFor(parsed.instruction)).toEqual({ days: "20" });
  });

  it("j - -20, .5：点号表示按跌幅排序", () => {
    const parsed = parseInstructionBody("j - -20, .5", "x");
    expect(parsed.error).toBeNull();
    expect(parsed.instruction.sort).toBe("change-asc");
    expect(parsed.instruction.boards).toBe(5);
  });

  it("省略 @/. 时默认涨幅、默认 12 个板块", () => {
    const parsed = parseInstructionBody("j - -10,", "x");
    expect(parsed.error).toBeNull();
    expect(parsed.instruction.offset).toBe(10);
    expect(parsed.instruction.days).toBeNull();
    expect(parsed.instruction.boards).toBe(12);
    expect(parsed.instruction.sort).toBe("change-desc");
  });

  it("4-27,7-1：本年度同一年内的区间", () => {
    const parsed = parseInstructionBody("j - 4-27,7-1 @5", "x");
    const year = new Date().getFullYear();
    expect(parsed.error).toBeNull();
    expect(parsed.instruction.days).toBeNull();
    expect(parsed.instruction.range).toEqual({
      start: `${year}-04-27`,
      end: `${year}-07-01`,
    });
  });

  it("11-27,7-1：右端早于左端时，左端归上一年", () => {
    const parsed = parseInstructionBody("j - 11-27,7-1 @5", "x");
    const year = new Date().getFullYear();
    expect(parsed.instruction.range).toEqual({
      start: `${year - 1}-11-27`,
      end: `${year}-07-01`,
    });
  });

  it("24-9-5,25-7-1：两位年份按 20xx 解释", () => {
    const parsed = parseInstructionBody("j - 24-9-5,25-7-1 @5", "x");
    expect(parsed.instruction.range).toEqual({ start: "2024-09-05", end: "2025-07-01" });
  });

  it("24-9-5,7-1：左端显式年份、右端裸日期仍取本年度", () => {
    const parsed = parseInstructionBody("j - 24-9-5,7-1 @5", "x");
    const year = new Date().getFullYear();
    expect(parsed.instruction.range).toEqual({ start: "2024-09-05", end: `${year}-07-01` });
  });

  it("4-27,：右端缺省表示统计到最新", () => {
    const parsed = parseInstructionBody("j - 4-27, @5", "x");
    const year = new Date().getFullYear();
    expect(parsed.instruction.range).toEqual({ start: `${year}-04-27`, end: "today" });
  });

  it("非 j 开头仍按 JSON 解析，坏输入给出两种语法的提示", () => {
    expect(parseInstructionBody('{ "period": "5d" }', "x").instruction.days).toBe(5);
    expect(parseInstructionBody("nonsense", "x").error).toContain("j 指令");
  });

  it("j 指令的数量越界与日期格式错误可读", () => {
    expect(parseInstructionBody("j - -20, @0", "x").error).toContain("1~60");
    expect(parseInstructionBody("j - -999, @5", "x").error).toContain("1~400");
    expect(parseInstructionBody("j - 13-1,7-1 @5", "x").error).toContain("无法解析");
  });
});
describe("c 指令（涨跌分布）", () => {
  it("parseChartDsl 只认 c 开头的指令", () => {
    expect(parseChartDsl("j - -20, @5")).toBeNull();
    expect(parseChartDsl("c zdfb")).toEqual({
      chart: { kind: "zdfb", target: { kind: "latest" } },
      error: null,
    });
  });

  it("c zdfb 的日期参数与 c zttj 完全一致", () => {
    expect(chartTarget(parseChartDsl("c zdfb")?.chart)).toEqual({ kind: "latest" });
    expect(chartTarget(parseChartDsl("c zdfb -5")?.chart)).toEqual({ kind: "offset", offset: 5 });
    expect(chartTarget(parseChartDsl("c zdfb 2022-11-01")?.chart)).toEqual({
      kind: "date",
      date: "2022-11-01",
    });
    expect(chartTarget(parseChartDsl("c zdfb 20221101")?.chart)).toEqual({
      kind: "date",
      date: "2022-11-01",
    });
    expect(chartTarget(parseChartDsl("c zdfb 22-1-1")?.chart)).toEqual({
      kind: "date",
      date: "2022-01-01",
    });
  });

  it("未知图表与非法日期给出可读错误", () => {
    expect(parseChartDsl("c pmb")?.error).toContain("zdfb");
    expect(parseChartDsl("c zdfb 2022-02-30")?.error).toContain("不存在");
    expect(parseChartDsl("c zdfb -0")?.error).toContain("1~400");
  });

  it("parseInstructionBody 把 c 指令翻译成 chart", () => {
    const parsed = parseInstructionBody("c zdfb 2022-11-01", "今日分布");
    expect(parsed.error).toBeNull();
    expect(parsed.chart).toEqual({ kind: "zdfb", target: { kind: "date", date: "2022-11-01" } });
  });

  it("chart 围栏与带 c 的 stock 围栏都成为 zdfb 卡片", () => {
    const markdown = [
      "## 涨跌分布",
      "",
      "```chart",
      "c zdfb",
      "```",
      "",
      "## 另一张",
      "",
      "```stock",
      "c zdfb 2022-11-01",
      "```",
    ].join("\n");
    const cards = parseReportMarkdown(markdown);
    expect(cards).toHaveLength(2);
    expect(cards[0].kind).toBe("zdfb");
    expect(chartTarget(cards[0].chart)).toEqual({ kind: "latest" });
    expect(cards[0].error).toBeNull();
    expect(cards[1].kind).toBe("zdfb");
    expect(chartTarget(cards[1].chart)).toEqual({ kind: "date", date: "2022-11-01" });
  });

  it("chart 围栏里写 j 指令会报错而不是静默变成板块图", () => {
    const markdown = ["```chart", "j - -20, @5", "```"].join("\n");
    const cards = parseReportMarkdown(markdown);
    expect(cards).toHaveLength(1);
    expect(cards[0].kind).toBe("zdfb");
    expect(cards[0].error).toContain("c 指令");
  });
});
describe("c zttj 指令（涨停统计）", () => {
  it("缺省是最近交易日，-N 是从最近交易日往前数第 N 个", () => {
    expect(parseChartDsl("c zttj")).toEqual({
      chart: { kind: "zttj", target: { kind: "latest" } },
      error: null,
    });
    expect(parseChartTarget("", "2026-11-07")).toEqual({ kind: "latest" });
    expect(parseChartTarget("-1", "2026-11-07")).toEqual({ kind: "offset", offset: 1 });
    expect(parseChartTarget("-10", "2026-11-07")).toEqual({ kind: "offset", offset: 10 });
    // 用户写法里常带尾逗号（c zttj -10,），要容忍。
    expect(parseChartTarget("-10,", "2026-11-07")).toEqual({ kind: "offset", offset: 10 });
  });

  it("月-日取本年度；晚于今天则取上一年", () => {
    expect(parseChartTarget("4-27", "2026-11-07")).toEqual({ kind: "date", date: "2026-04-27" });
    expect(parseChartTarget("11-27", "2026-11-07")).toEqual({ kind: "date", date: "2025-11-27" });
    // 当天不算「晚于今天」，仍是本年度。
    expect(parseChartTarget("11-7", "2026-11-07")).toEqual({ kind: "date", date: "2026-11-07" });
  });

  it("两位年份按 20xx，四位年份与 20221101 紧凑写法也认", () => {
    expect(parseChartTarget("24-9-5", "2026-11-07")).toEqual({ kind: "date", date: "2024-09-05" });
    expect(parseChartTarget("2022-11-01", "2026-11-07")).toEqual({ kind: "date", date: "2022-11-01" });
    expect(parseChartTarget("20221101", "2026-11-07")).toEqual({ kind: "date", date: "2022-11-01" });
  });

  it("越界 N 与不存在的日期给出可读错误", () => {
    expect("error" in parseChartTarget("-0", "2026-11-07")).toBe(true);
    expect("error" in parseChartTarget("-401", "2026-11-07")).toBe(true);
    expect("error" in parseChartTarget("2022-02-30", "2026-11-07")).toBe(true);
    expect("error" in parseChartTarget("13-1", "2026-11-07")).toBe(true);
    expect("error" in parseChartTarget("2-29", "2026-11-07")).toBe(true);
  });

  it("chart 围栏与 stock 围栏里的 c zttj 都成为 zttj 卡片", () => {
    const markdown = [
      "## 涨停统计",
      "",
      "```chart",
      "c zttj -10",
      "```",
      "",
      "```stock",
      "c zttj 4-27",
      "```",
    ].join("\n");
    const cards = parseReportMarkdown(markdown);
    expect(cards).toHaveLength(2);
    expect(cards[0].kind).toBe("zttj");
    expect(cards[0].heading).toBe("涨停统计");
    expect(cards[0].error).toBeNull();
    expect(cards[0].chart).toEqual({
      kind: "zttj",
      target: { kind: "offset", offset: 10 },
    });
    expect(cards[1].kind).toBe("zttj");
  });

  it("未知图表名同时提示 zdfb 与 zttj", () => {
    expect(parseChartDsl("c pmb")?.error).toContain("zttj");
  });
});

describe("j % 指令（个股热力图）", () => {
  it("j % -20, @10：往前第 20 个交易日那天，涨幅前 10 只股票", () => {
    const parsed = parseInstructionBody("j % -20, @10", "个股");
    expect(parsed.error).toBeNull();
    expect(parsed.instruction.scope).toBe("stocks");
    expect(parsed.instruction.offset).toBe(20);
    expect(parsed.instruction.days).toBeNull();
    expect(parsed.instruction.boards).toBe(10);
    expect(parsed.instruction.sort).toBe("change-desc");
  });

  it("% 后接日期与跌幅标记", () => {
    const parsed = parseInstructionBody("j % -20, .5", "x");
    expect(parsed.instruction.scope).toBe("stocks");
    expect(parsed.instruction.sort).toBe("change-asc");
    expect(parsed.instruction.boards).toBe(5);
    expect(parsed.instruction.periodLabel).toBe("往前第 20 个交易日");
  });

  it("不写 % 仍是板块，默认数量不同", () => {
    expect(parseInstructionBody("j - -20, @10", "x").instruction.scope).toBe("boards");
    expect(parseInstructionBody("j % -20,", "x").instruction.boards).toBe(10);
  });

  it("个股数量上限 200，板块仍是 60", () => {
    expect(parseInstructionBody("j % -20, @200", "x").error).toBeNull();
    expect(parseInstructionBody("j % -20, @201", "x").error).toContain("1~200");
    expect(parseInstructionBody("j - -20, @200", "x").error).toContain("1~60");
  });

  it("markdown 卡片按 scope 标成 stocks", () => {
    const markdown = ["## 个股", "", "```stock", "j % -20, @10", "```"].join("\n");
    const cards = parseReportMarkdown(markdown);
    expect(cards[0].kind).toBe("stocks");
    expect(cards[0].instruction.scope).toBe("stocks");
  });

  it("JSON 也支持 stocks: true", () => {
    const parsed = parseInstructionBody('{ "stocks": true, "period": "20d", "boards": 8 }', "x");
    expect(parsed.error).toBeNull();
    expect(parsed.instruction.scope).toBe("stocks");
    expect(parsed.instruction.boards).toBe(8);
    expect(describeInstruction(parsed.instruction)).toContain("只股票");
  });
});
