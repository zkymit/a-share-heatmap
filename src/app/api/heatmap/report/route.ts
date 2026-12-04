import { NextRequest, NextResponse } from "next/server";

import { getBoardReport, getStockReport } from "@/lib/board-report";
import { parseInstructionBody } from "@/lib/report-instructions";
import { ensureRangeBackend } from "@/lib/range-backend";
import {
  RangeBackendUnavailableError,
  rangeBackendUnavailableCode,
} from "@/lib/market-heatmap";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { success: false, message: "body must be JSON: { instructions: [...] }" },
      { status: 400 }
    );
  }

  const record = body as { body?: unknown; heading?: unknown };
  if (typeof record.body !== "string") {
    return NextResponse.json(
      { success: false, message: "missing body (raw stock block content)" },
      { status: 400 }
    );
  }

  const heading = typeof record.heading === "string" ? record.heading : "板块热力图";
  const parsed = parseInstructionBody(record.body, heading);
  if (parsed.chart) {
    return NextResponse.json(
      { success: false, message: "c 指令请走 /api/heatmap/zdfb" },
      { status: 400 }
    );
  }
  if (parsed.error) {
    return NextResponse.json({ success: false, message: parsed.error }, { status: 400 });
  }

  const build = () =>
    parsed.instruction.scope === "stocks"
      ? getStockReport(parsed.instruction)
      : getBoardReport(parsed.instruction);

  try {
    let report;
    try {
      report = await build();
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
      report = await build();
    }

    const response = NextResponse.json({ success: true, report });
    response.headers.set("Cache-Control", "private, max-age=15");
    return response;
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        message: error instanceof Error ? error.message : "Failed to build board report",
      },
      { status: 502 }
    );
  }
}
