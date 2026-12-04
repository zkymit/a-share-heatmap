import { NextRequest, NextResponse } from "next/server";

import {
  RangeBackendUnavailableError,
  fetchZdfbReport,
  rangeBackendUnavailableCode,
} from "@/lib/market-heatmap";
import { ensureRangeBackend } from "@/lib/range-backend";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
/** 与 backend/range_server.py 的 MAX_OFFSET 保持一致。 */
const maxOffset = 400;

function isRealDay(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

function todayIso() {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * 涨跌分布（c zdfb）数据：一天全市场的十档涨跌家数（跌停板 … 涨停板）。
 * body: { date?: "YYYY-MM-DD" } 或 { offset?: number }，缺省统计最近交易日。
 * offset 与 c zttj 同义：1 就是最近交易日，N 是从最近交易日往前数第 N 个交易日。
 */
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { success: false, message: "body must be JSON: { date?: 'YYYY-MM-DD', offset?: number }" },
      { status: 400 }
    );
  }

  const record = body as { date?: unknown; offset?: unknown };
  const date = record.date ?? null;
  const offset = record.offset ?? null;

  if (date !== null && (typeof date !== "string" || !dayPattern.test(date) || !isRealDay(date))) {
    return NextResponse.json(
      { success: false, message: "date 必须是有效的 YYYY-MM-DD" },
      { status: 400 }
    );
  }
  if (typeof date === "string" && date > todayIso()) {
    return NextResponse.json(
      { success: false, message: "统计日期不能晚于今天" },
      { status: 400 }
    );
  }
  if (offset !== null && (typeof offset !== "number" || !Number.isInteger(offset) || offset < 1 || offset > maxOffset)) {
    return NextResponse.json(
      { success: false, message: `offset 必须是 1~${maxOffset} 的整数（1 为最近交易日）` },
      { status: 400 }
    );
  }
  if (date !== null && offset !== null) {
    return NextResponse.json(
      { success: false, message: "date 与 offset 只能给一个" },
      { status: 400 }
    );
  }

  const query = {
    date: typeof date === "string" ? date : null,
    offset: typeof offset === "number" ? offset : null,
  };

  try {
    let report;
    try {
      report = await fetchZdfbReport(query);
    } catch (error) {
      if (!(error instanceof RangeBackendUnavailableError)) {
        throw error;
      }
      const backend = await ensureRangeBackend();
      if (!backend.ok) {
        return NextResponse.json(
          {
            success: false,
            code: rangeBackendUnavailableCode,
            message: "DuckDb-Stock range backend is not available",
            detail: backend.detail ?? "",
          },
          { status: 503 }
        );
      }
      report = await fetchZdfbReport(query);
    }

    const response = NextResponse.json({ success: true, report });
    response.headers.set("Cache-Control", "private, max-age=15");
    return response;
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        message: error instanceof Error ? error.message : "Failed to build zdfb report",
      },
      { status: 502 }
    );
  }
}
