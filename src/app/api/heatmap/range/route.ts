import { NextRequest, NextResponse } from "next/server";

import {
  getRangeHeatmapData,
  isHeatmapUniverse,
  parseStockCodeList,
  RangeBackendUnavailableError,
  rangeBackendUnavailableCode,
} from "@/lib/market-heatmap";
import { ensureRangeBackend } from "@/lib/range-backend";

export const dynamic = "force-dynamic";

class BackendAutostartError extends Error {
  constructor(
    readonly reason: string,
    readonly detail: string
  ) {
    super(`range backend autostart failed: ${reason}`);
  }
}
export const maxDuration = 60;

const DAY_PATTERN = /^\d{8}$/;

function parseDay(raw: string | null) {
  const value = (raw ?? "").trim();
  if (!DAY_PATTERN.test(value)) {
    return null;
  }
  return value;
}

export async function GET(request: NextRequest) {
  const offsetParam = (request.nextUrl.searchParams.get("offset") ?? "").trim();
  const useOffset = offsetParam.length > 0;
  const daysParam = (request.nextUrl.searchParams.get("days") ?? "").trim();
  const useDays = daysParam.length > 0;
  const start = parseDay(request.nextUrl.searchParams.get("start"));
  const end = parseDay(request.nextUrl.searchParams.get("end"));
  const marketParam = request.nextUrl.searchParams.get("market") ?? "all";
  const codes = parseStockCodeList(request.nextUrl.searchParams.get("codes"));

  if (useOffset) {
    // 单日快照：往前第 N 个交易日（今天算第 1 个）。后端按交易日历解析。
    const offset = Number(offsetParam);
    if (!Number.isInteger(offset) || offset < 1 || offset > 400) {
      return NextResponse.json(
        { success: false, code: "RANGE_INVALID_DATE", message: "offset must be an integer between 1 and 400" },
        { status: 400 }
      );
    }
  } else if (useDays) {
    const days = Number(daysParam);
    if (!Number.isInteger(days) || days < 1 || days > 400) {
      return NextResponse.json(
        { success: false, code: "RANGE_INVALID_DATE", message: "days must be an integer between 1 and 400" },
        { status: 400 }
      );
    }
  } else {
    if (!start || !end) {
      return NextResponse.json(
        { success: false, code: "RANGE_INVALID_DATE", message: "start and end must be YYYYMMDD" },
        { status: 400 }
      );
    }

    if (start > end) {
      return NextResponse.json(
        { success: false, code: "RANGE_INVALID_DATE", message: "start must be on or before end" },
        { status: 400 }
      );
    }
  }

  const rangeQuery = useOffset
    ? { offset: offsetParam }
    : useDays
      ? { days: daysParam }
      : { start: start ?? "", end: end ?? "" };
  const universe = codes.length > 0 ? "watchlist" : marketParam;
  if (!isHeatmapUniverse(universe)) {
    return NextResponse.json(
      { success: false, code: "RANGE_INVALID_MARKET", message: `Invalid market: ${marketParam}` },
      { status: 400 }
    );
  }

  try {
    let data;
    try {
      data = await getRangeHeatmapData(universe, rangeQuery, codes.length > 0 ? codes : undefined);
    } catch (error) {
      if (!(error instanceof RangeBackendUnavailableError)) {
        throw error;
      }
      // Self-heal: VSCode may have started Next without the dev launcher, or the
      // backend died with a stopped debug session. Start it once and retry.
      const backend = await ensureRangeBackend();
      if (!backend.ok) {
        throw new BackendAutostartError(backend.reason ?? "backend-unavailable", backend.detail ?? "");
      }
      data = await getRangeHeatmapData(universe, rangeQuery, codes.length > 0 ? codes : undefined);
    }
    const response = NextResponse.json(data);
    // Range snapshots are end-of-day data; a short cache only absorbs panel toggles.
    response.headers.set("Cache-Control", "private, max-age=30");
    return response;
  } catch (error) {
    if (error instanceof RangeBackendUnavailableError || error instanceof BackendAutostartError) {
      const detail = error instanceof BackendAutostartError ? error.detail : "";
      return NextResponse.json(
        {
          success: false,
          code: rangeBackendUnavailableCode,
          message: "DuckDb-Stock range backend is not available",
          detail,
        },
        { status: 503 }
      );
    }

    return NextResponse.json(
      {
        success: false,
        message: error instanceof Error ? error.message : "Failed to load range data",
      },
      { status: 502 }
    );
  }
}
