import { describe, expect, it } from "vitest";

import {
  bigMarketValueGroups,
  groupStocksByBoard,
  isBigMarketValue,
  multiBoardGroups,
  shallowDrawdownStocks,
  type ZttjStock,
} from "./zttj-report";

function stock(overrides: Partial<ZttjStock> & Pick<ZttjStock, "code" | "name">): ZttjStock {
  return {
    boardName: "电子",
    floatMv: 6e9,
    mvBucket: "lt50",
    boards: 1,
    drawdown: -10,
    ...overrides,
  };
}

describe("zttj 分组", () => {
  it("按一级板块分组，只数多的排前面，同数按板块名", () => {
    const groups = groupStocksByBoard([
      stock({ code: "000001", name: "甲", boardName: "电子" }),
      stock({ code: "000002", name: "乙", boardName: "电子" }),
      stock({ code: "000003", name: "丙", boardName: "医药" }),
      stock({ code: "000004", name: "丁", boardName: "银行" }),
    ]);
    expect(groups.map((group) => group.boardName)).toEqual(["电子", "医药", "银行"]);
    expect(groups[0].stocks).toHaveLength(2);
  });

  it("没有板块名的归到「未分类」", () => {
    const groups = groupStocksByBoard([stock({ code: "000001", name: "甲", boardName: "" })]);
    expect(groups[0].boardName).toBe("未分类");
  });

  it("组内按连板降序、市值降序", () => {
    const groups = groupStocksByBoard([
      stock({ code: "000001", name: "甲", boards: 1, floatMv: 2e10 }),
      stock({ code: "000002", name: "乙", boards: 3, floatMv: 5e9 }),
      stock({ code: "000003", name: "丙", boards: 3, floatMv: 1e10 }),
    ]);
    expect(groups[0].stocks.map((item) => item.name)).toEqual(["丙", "乙", "甲"]);
  });

  it("0~20% 档包含 0 与 -20，不含 -20.1 与无数据", () => {
    const picked = shallowDrawdownStocks([
      stock({ code: "1", name: "零", drawdown: 0 }),
      stock({ code: "2", name: "边界", drawdown: -20 }),
      stock({ code: "3", name: "出界", drawdown: -20.1 }),
      stock({ code: "4", name: "无数据", drawdown: null }),
    ]);
    expect(picked.map((item) => item.name)).toEqual(["零", "边界"]);
  });

  it("100 亿以上只保留四个高档位，空档位不出现", () => {
    const groups = bigMarketValueGroups(
      [
        stock({ code: "1", name: "甲", mvBucket: "gte1000", floatMv: 1.2e11 }),
        stock({ code: "2", name: "乙", mvBucket: "100to200", floatMv: 1.5e10 }),
        stock({ code: "3", name: "丙", mvBucket: "50to100", floatMv: 8e9 }),
      ],
      new Map([
        ["100to200", "100–200 亿"],
        ["200to500", "200–500 亿"],
        ["gte1000", "1000 亿以上"],
      ])
    );
    expect(groups.map((bucket) => bucket.key)).toEqual(["100to200", "gte1000"]);
    expect(groups[0].label).toBe("100–200 亿");
    expect(groups[1].groups[0].stocks[0].name).toBe("甲");
  });

  it("isBigMarketValue 只认 100 亿以上", () => {
    expect(isBigMarketValue("lt50")).toBe(false);
    expect(isBigMarketValue("50to100")).toBe(false);
    expect(isBigMarketValue("100to200")).toBe(true);
    expect(isBigMarketValue("gte1000")).toBe(true);
  });
});

describe("二板及以上分组", () => {
  it("只保留 2 板以上，按连板数升序，空档不占位", () => {
    const groups = multiBoardGroups([
      stock({ code: "1", name: "首板甲", boards: 1 }),
      stock({ code: "2", name: "二板甲", boards: 2 }),
      stock({ code: "3", name: "四板甲", boards: 4 }),
      stock({ code: "4", name: "二板乙", boards: 2 }),
    ]);
    expect(groups.map((bucket) => bucket.boards)).toEqual([2, 4]);
    expect(groups.map((bucket) => bucket.label)).toEqual(["2 板", "4 板"]);
  });

  it("每个连板档位内部再按板块分组", () => {
    const groups = multiBoardGroups([
      stock({ code: "1", name: "甲", boards: 3, boardName: "电子" }),
      stock({ code: "2", name: "乙", boards: 3, boardName: "电子" }),
      stock({ code: "3", name: "丙", boards: 3, boardName: "汽车" }),
    ]);
    expect(groups[0].groups.map((group) => group.boardName)).toEqual(["电子", "汽车"]);
    expect(groups[0].groups[0].stocks.map((item) => item.name)).toEqual(["甲", "乙"]);
  });

  it("全是首板时返回空数组", () => {
    expect(multiBoardGroups([stock({ code: "1", name: "甲", boards: 1 })])).toEqual([]);
  });
});
