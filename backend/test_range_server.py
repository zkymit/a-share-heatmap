"""Unit tests for range_server.py — pure helpers plus fake-API wiring.

Nothing here touches the network: the DuckDb-Stock client (api_call) is stubbed
wherever a test needs snapshots or bars, so the suite runs offline.

Run with:
    .venv/Scripts/python.exe -m unittest backend.test_range_server -v
"""

from __future__ import annotations

import os
import sys
import unittest
from datetime import datetime, timedelta
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import range_server  # noqa: E402
from range_server import (  # noqa: E402
    BackendError,
    MAX_TRADING_DAYS,
    ZTTJ_BOARD_SLOTS,
    board_bucket_index,
    board_bucket_label,
    build_range,
    build_zdfb,
    calendar_lookback_days,
    chunks,
    consecutive_boards,
    day_int,
    fill_missing_prev_close,
    drawdown_bucket_index,
    fetch_bars,
    is_stock_code,
    iso_day,
    market_value_bucket_index,
    median_of,
    pick_trading_window,
    ratio_to_percent,
    relative_window_bounds,
)

NOW = datetime(2026, 10, 31, 10, 0, 0)  # a Saturday


def weekday_calendar(start_day, end_day):
    """A fake trading calendar: every weekday in range (holidays ignored)."""
    cursor = datetime.strptime(str(start_day), "%Y%m%d")
    stop = datetime.strptime(str(end_day), "%Y%m%d")
    days = []
    while cursor <= stop:
        if cursor.weekday() < 5:
            days.append(int(cursor.strftime("%Y%m%d")))
        cursor += timedelta(days=1)
    return days


def span_days(start, end):
    return (datetime.strptime(str(end), "%Y%m%d") - datetime.strptime(str(start), "%Y%m%d")).days


class PickTradingWindowTest(unittest.TestCase):
    def test_one_trading_day_is_the_latest_day(self):
        days = weekday_calendar(20261001, 20261031)
        start, end = pick_trading_window(days, 1)
        self.assertEqual(start, days[-1])
        self.assertEqual(end, days[-1])

    def test_five_trading_days_spans_five_trading_days(self):
        days = weekday_calendar(20261001, 20261031)
        start, end = pick_trading_window(days, 5)
        self.assertEqual(end, days[-1])
        self.assertEqual(days.index(end) - days.index(start), 4)

    def test_window_ends_on_the_latest_trading_day(self):
        # 2026-10-31 is a Saturday; the latest trading day must be Friday.
        days = weekday_calendar(20261001, 20261031)
        _, end = pick_trading_window(days, 1)
        self.assertEqual(end, 20261030)

    def test_max_trading_days_consumes_the_whole_calendar_minus_anchor(self):
        days = weekday_calendar(20240101, 20261031)
        start, end = pick_trading_window(days, MAX_TRADING_DAYS)
        self.assertEqual(end, days[-1])
        self.assertEqual(days.index(end) - days.index(start), MAX_TRADING_DAYS - 1)

    def test_not_enough_history_raises(self):
        days = weekday_calendar(20261001, 20261010)
        with self.assertRaises(BackendError):
            pick_trading_window(days, len(days))

    def test_zero_or_negative_days_raises(self):
        days = weekday_calendar(20261001, 20261031)
        with self.assertRaises(BackendError):
            pick_trading_window(days, 0)


class RelativeWindowBoundsTest(unittest.TestCase):
    def test_month_end_minus_days_stays_a_real_date(self):
        # Regression: int("20261031") - 400 == 20260631, which strptime rejects.
        start, end = relative_window_bounds(1, now=NOW)
        self.assertEqual(end, 20261031)
        self.assertEqual(start, 20260830)
        datetime.strptime(str(start), "%Y%m%d")  # must not raise

    def test_bounds_are_valid_dates(self):
        for wanted in (1, 5, 20, 60, MAX_TRADING_DAYS):
            start, end = relative_window_bounds(wanted, now=NOW)
            datetime.strptime(str(start), "%Y%m%d")
            datetime.strptime(str(end), "%Y%m%d")

    def test_span_matches_lookback_and_covers_the_anchor(self):
        for wanted in (1, 5, 20, 60, MAX_TRADING_DAYS):
            start, end = relative_window_bounds(wanted, now=NOW)
            self.assertEqual(span_days(start, end), calendar_lookback_days(wanted))
            # wanted trading days + 1 anchor day must fit a weekday-only calendar.
            weekdays = len(weekday_calendar(start, end))
            self.assertGreaterEqual(weekdays, wanted + 1)

    def test_larger_window_starts_earlier(self):
        small, _ = relative_window_bounds(1, now=NOW)
        large, _ = relative_window_bounds(200, now=NOW)
        self.assertLess(large, small)

    def test_out_of_range_raises(self):
        with self.assertRaises(BackendError):
            relative_window_bounds(0, now=NOW)
        with self.assertRaises(BackendError):
            relative_window_bounds(MAX_TRADING_DAYS + 1, now=NOW)


class ConversionTest(unittest.TestCase):
    def test_iso_day_and_day_int_round_trip(self):
        self.assertEqual(iso_day(20261117), "2026-11-17")
        self.assertEqual(day_int("2026-11-17"), 20261117)
        self.assertEqual(day_int(20261117), 20261117)
        with self.assertRaises(BackendError):
            day_int("2026-13")

    def test_pct_chg_is_a_ratio_and_charts_use_percent(self):
        self.assertAlmostEqual(ratio_to_percent(0.0074), 0.74)
        self.assertAlmostEqual(ratio_to_percent("-0.02"), -2.0)
        self.assertIsNone(ratio_to_percent(None))
        self.assertIsNone(ratio_to_percent("n/a"))

    def test_stock_codes_drop_funds_bonds_b_shares_and_indices(self):
        for code in ("600000", "000001", "300750", "688981", "920001"):
            self.assertTrue(is_stock_code(code), code)
        # 510300 ETF / 110038 转债 / 900901 B 股 / 000300 指数（无市场前缀时按代码段排除）
        for code in ("510300", "110038", "900901", "60000", "SSE", ""):
            self.assertFalse(is_stock_code(code), code)

    def test_chunks_never_returns_an_empty_tail(self):
        self.assertEqual([len(part) for part in chunks(list(range(120)), 50)], [50, 50, 20])
        self.assertEqual(list(chunks([], 50)), [])


def limit_bar(day, pre_close, close, is_st=False):
    """One daily record shaped like fetch_bars(); pct_chg is derived like the SDK."""
    return {
        "date": day,
        "close": close,
        "pre_close": pre_close,
        "pct_chg": (close / pre_close - 1) * 100,
        "is_st": is_st,
    }


class ZttjBucketTest(unittest.TestCase):
    def test_market_value_buckets_follow_the_six_tiers(self):
        cases = [
            (4.9e9, 0),
            (5e9, 1),
            (9.99e9, 1),
            (1e10, 2),
            (2e10, 3),
            (5e10, 4),
            (1e11, 5),
            (2.3e12, 5),
            (0, 0),
        ]
        for value, expected in cases:
            self.assertEqual(market_value_bucket_index(value), expected, value)

    def test_drawdown_bucket_puts_20_exactly_in_the_first_bucket(self):
        # 用户口径是 0~20% / 21%~40%，所以 20.0 仍属第一档，20.1 才进第二档。
        cases = [
            (0.0, 0),
            (-19.9, 0),
            (-20.0, 0),
            (-20.1, 1),
            (-40.0, 1),
            (-40.1, 2),
            (-60.0, 2),
            (-80.1, 4),
            (-100.0, 4),
        ]
        for value, expected in cases:
            self.assertEqual(drawdown_bucket_index(value), expected, value)

    def test_board_labels_collapse_everything_from_eight_up(self):
        self.assertEqual(board_bucket_label(1), "首板")
        self.assertEqual(board_bucket_label(2), "2 板")
        self.assertEqual(board_bucket_label(7), "7 板")
        self.assertEqual(board_bucket_label(8), "8 板以上")
        self.assertEqual(board_bucket_index(1), 0)
        self.assertEqual(board_bucket_index(2), 1)
        self.assertEqual(board_bucket_index(12), ZTTJ_BOARD_SLOTS - 1)

    def test_median_of_handles_odd_even_and_empty(self):
        self.assertIsNone(median_of([]))
        self.assertEqual(median_of([-10]), -10)
        self.assertEqual(median_of([-10, -30]), -20)
        self.assertEqual(median_of([-30, -10, -20]), -20)


class ConsecutiveBoardsTest(unittest.TestCase):
    def test_counts_the_streak_ending_on_the_report_day(self):
        records = [
            # +8.9% 不是涨停，连板从这里之前就断了。
            limit_bar(20261102, 9.09, 9.90),
            limit_bar(20261103, 10.00, 11.00),
            limit_bar(20261104, 11.00, 12.10),
            limit_bar(20261105, 12.10, 13.31),
        ]
        self.assertEqual(consecutive_boards(records, 20261105, "600000", False), 3)

    def test_a_non_limit_day_breaks_the_streak(self):
        records = [
            limit_bar(20261103, 10.00, 11.00),
            limit_bar(20261104, 11.00, 12.10),
            # +9.3%：不是涨停（10 元票的涨停价是 12.10 之后按分取整，这里刻意差一档）
            limit_bar(20261105, 12.10, 13.22),
            limit_bar(20261106, 13.22, 14.54),
        ]
        self.assertEqual(consecutive_boards(records, 20261106, "600000", False), 1)

    def test_st_and_bse_use_their_own_limit(self):
        # 主板 ST 是 5%，北交所是 30%。
        st_records = [limit_bar(20261105, 10.00, 10.50, True), limit_bar(20261106, 10.50, 11.03, True)]
        self.assertEqual(consecutive_boards(st_records, 20261106, "600000", True), 2)
        bse_records = [limit_bar(20261105, 10.00, 13.00), limit_bar(20261106, 13.00, 16.90)]
        self.assertEqual(consecutive_boards(bse_records, 20261106, "920001", False), 2)


# --------------------------------------------------------------------------
# Fake DuckDb-Stock API (no network)
# --------------------------------------------------------------------------

TRADING_DAYS = (20261102, 20261103, 20261104, 20261105, 20261106)

# code -> {day: (pre_close, close)}; 20261103 is the anchor for a range
# starting on 20261104.
PRICES = {
    "600000": {
        20261102: (9.80, 10.00),
        20261103: (10.20, 10.00),
        20261104: (10.00, 10.50),
        # 10.50 x 1.10 = 11.55 exactly: a main-board limit-up.
        20261105: (10.50, 11.55),
        20261106: (11.55, 10.45),
    },
    "000001": {
        20261102: (19.50, 20.00),
        20261103: (20.50, 20.00),
        20261104: (20.00, 19.00),
        20261105: (19.00, 21.00),
        20261106: (21.00, 22.00),
    },
}

INSTRUMENTS = [
    {
        "instrument_id": "SSE:600000",
        "code": "600000",
        "market": "SSE",
        "name": "浦发银行",
        "security_type": "STOCK",
        "is_st": 0,
    },
    {
        "instrument_id": "SZSE:000001",
        "code": "000001",
        "market": "SZSE",
        "name": "平安银行",
        "security_type": "STOCK",
        "is_st": 0,
    },
]


# code -> (float_mv, total_mv) in yuan, shaped like the upstream columns.
MARKET_VALUES = {
    "600000": (1.045e9, 1.045e9),
    "000001": (2.2e9, 2.2e9),
}


def fake_cross_section(day, skip_days=(), with_market_value=True):
    """Rows shaped like /cross-section/daily, market inferred from the id."""
    if day in skip_days:
        return []
    rows = []
    for code, series in PRICES.items():
        if day not in series:
            continue
        pre_close, close = series[day]
        row = {
            "instrument_id": ("SSE:" if code.startswith("6") else "SZSE:") + code,
            "trade_date": iso_day(day),
            "close": close,
            "pre_close": pre_close,
            "pct_chg": close / pre_close - 1,
            "amount": 1.0e8,
            "volume": 1_000_000,
            "turnover_rate": 0.01,
        }
        if with_market_value:
            float_mv, total_mv = MARKET_VALUES[code]
            row["float_mv"] = float_mv
            row["total_mv"] = total_mv
        rows.append(row)
    return rows


class FakeApi:
    """Minimal stand-in for range_server.api_call."""

    def __init__(self, skip_days=(), with_market_value=True):
        self.skip_days = tuple(skip_days)
        self.with_market_value = with_market_value
        self.calls = []

    def __call__(self, path, params=None, method="GET"):
        params = params or {}
        self.calls.append((path, dict(params), method))
        if path == "/calendar":
            start = day_int(params["start"])
            end = day_int(params["end"])
            return {
                "trade_days": [iso_day(day) for day in TRADING_DAYS if start <= day <= end]
            }
        if path == "/instruments":
            market = params["market"]
            return {"instruments": [item for item in INSTRUMENTS if item["market"] == market]}
        if path == "/cross-section/daily":
            day = day_int(params["date"])
            market = params["market"]
            return {
                "rows": [
                    row
                    for row in fake_cross_section(
                        day, self.skip_days, self.with_market_value
                    )
                    if row["instrument_id"].startswith(market + ":")
                ]
            }
        if path == "/bars/daily/batch":
            symbols = params["symbols"]
            return {
                "bars": {
                    symbol: [
                        {
                            "trade_date": iso_day(20261106),
                            "close": 10.0,
                            "pre_close": 9.0,
                            "pct_chg": 0.05,
                        }
                    ]
                    for symbol in symbols
                }
            }
        raise AssertionError("unexpected DuckDb-Stock call: " + path)


ZTTJ_DAY = 20261105


def run_build_zttj():
    """build_zttj(ZTTJ_DAY) — resolve_target_day rejects dates in the future."""
    with mock.patch.object(
        range_server, "resolve_target_day", lambda _day=None, _offset=None: ZTTJ_DAY
    ):
        return range_server.build_zttj(ZTTJ_DAY)


class FakeApiTestCase(unittest.TestCase):
    skip_days = ()
    with_market_value = True

    def setUp(self):
        self.fake = FakeApi(
            skip_days=self.skip_days, with_market_value=self.with_market_value
        )
        self.patcher = mock.patch.object(range_server, "api_call", self.fake)
        self.patcher.start()
        self._reset_caches()
        self.addCleanup(self._stop)

    def _stop(self):
        self.patcher.stop()
        self._reset_caches()

    @staticmethod
    def _reset_caches():
        range_server._calendar_cache.clear()
        range_server._instrument_cache.clear()
        range_server._day_cache.clear()
        range_server._cache.clear()


class BuildRangeTest(FakeApiTestCase):
    def test_range_prices_off_the_anchor_day_before_start(self):
        payload = build_range(20261104, 20261106)
        self.assertEqual(payload["anchorDate"], 20261103)
        self.assertEqual(payload["endDate"], 20261106)
        self.assertEqual(payload["count"], 2)
        by_code = {stock["code"]: stock for stock in payload["stocks"]}
        # 10.45 / 10.00 - 1 = +4.5%: the window includes 11-04's own move.
        self.assertAlmostEqual(by_code["600000"]["changePct"], 4.5, places=4)
        self.assertAlmostEqual(by_code["000001"]["changePct"], 10.0, places=4)
        self.assertEqual(by_code["600000"]["name"], "浦发银行")
        # float_mv is the upstream column, passed through unchanged (never an
        # estimate made from turnover_rate).
        self.assertEqual(by_code["600000"]["floatMv"], MARKET_VALUES["600000"][0])

    def test_cross_section_is_requested_once_per_market(self):
        build_range(20261104, 20261106)
        cross = [call for call in self.fake.calls if call[0] == "/cross-section/daily"]
        # 2 trading days (anchor + end) x 3 markets, never market="*".
        self.assertEqual(len(cross), 6)
        self.assertEqual({call[1]["market"] for call in cross}, {"SSE", "SZSE", "BSE"})

    def test_snapshot_requests_are_cached_across_ranges(self):
        build_range(20261104, 20261106)
        before = len(self.fake.calls)
        build_range(20261104, 20261106)
        self.assertEqual(len(self.fake.calls), before)


class BuildRangeMissingDataTest(FakeApiTestCase):
    """The calendar may list a day whose bars are not collected yet."""

    skip_days = (20261106,)

    def test_falls_back_to_the_latest_day_that_has_bars(self):
        payload = build_range(20261104, 20261106)
        self.assertEqual(payload["endDate"], 20261105)
        by_code = {stock["code"]: stock for stock in payload["stocks"]}
        # 11.55 (the limit-up close on 11-05) over the 10.00 anchor on 11-03.
        self.assertAlmostEqual(by_code["600000"]["changePct"], 15.5, places=4)


class BuildZttjTest(FakeApiTestCase):
    """涨停统计的市值分档必须来自真值，缺失时进 marketValueMissing。"""

    def test_buckets_come_from_the_upstream_float_mv(self):
        payload = run_build_zttj()
        self.assertEqual(payload["total"], 1)
        # 600000 closed at +10.00% on 2026-11-05 -> the only limit-up.
        self.assertEqual(payload["marketValueMissing"], 0)
        # 1.045e9 yuan = 10.45 亿 -> "<50 亿".
        self.assertEqual(payload["marketValue"][0]["key"], "lt50")
        self.assertEqual(payload["marketValue"][0]["count"], 1)
        self.assertEqual(payload["stocks"][0]["mvBucket"], "lt50")
        self.assertEqual(payload["stocks"][0]["floatMv"], MARKET_VALUES["600000"][0])


class BuildZttjMissingMarketValueTest(FakeApiTestCase):
    """Upstream without float_mv: never bucket an unknown cap into "<50 亿"."""

    with_market_value = False

    def test_unknown_market_value_is_counted_separately(self):
        payload = run_build_zttj()
        self.assertEqual(payload["total"], 1)
        self.assertEqual(payload["marketValueMissing"], 1)
        self.assertEqual(sum(bucket["count"] for bucket in payload["marketValue"]), 0)
        self.assertEqual(payload["stocks"][0]["mvBucket"], "")
        self.assertEqual(payload["stocks"][0]["floatMv"], 0.0)


class BuildZdfbTest(FakeApiTestCase):
    def test_counts_the_report_day_and_its_limit_hits(self):
        payload = build_zdfb(20261105)
        counts = payload["counts"]
        self.assertEqual(payload["date"], 20261105)
        self.assertEqual(payload["anchorDate"], 20261104)
        self.assertEqual(counts["total"], 2)
        # 600000 closed at +10.00% -> limit up; 000001 at +10.53% is not (20% board
        # is 300/301/688 only), so it is a plain advance.
        self.assertEqual(counts["limitUp"], 1)
        self.assertEqual(counts["limitDown"], 0)
        self.assertEqual(counts["advance"], 2)
        self.assertEqual(counts["flat"], 0)
        self.assertEqual(counts["decline"], 0)
        self.assertAlmostEqual(payload["ratio"], 100.0)

    def test_ten_buckets_split_the_day_and_sum_to_the_bucketed_count(self):
        payload = build_zdfb(20261105)
        buckets = {item["key"]: item["count"] for item in payload["buckets"]}
        self.assertEqual(
            [item["key"] for item in payload["buckets"]],
            [
                "limitDown", "downGte7", "down5To7", "down2To5", "down0To2",
                "up0To2", "up2To5", "up5To7", "upGte7", "limitUp",
            ],
        )
        # 600000 closed limit-up (+10.00%) -> 涨停板, NOT 涨7%以上;
        # 000001 closed +10.53% on a main board -> 涨7%以上.
        self.assertEqual(buckets["limitUp"], 1)
        self.assertEqual(buckets["upGte7"], 1)
        self.assertEqual(sum(buckets.values()), payload["counts"]["bucketed"])
        self.assertEqual(payload["counts"]["bucketed"], 2)


class FillMissingPrevCloseTest(unittest.TestCase):
    """Live-merged bars carry no pre_close; without it every streak reads as 1 board."""

    def test_backfills_from_the_previous_close_and_derives_pct(self):
        records = [
            {"date": 20261117, "close": 10.0, "pre_close": 9.0, "pct_chg": 11.11},
            {"date": 20261118, "close": 11.0, "pre_close": None, "pct_chg": None},
        ]
        fill_missing_prev_close(records)
        self.assertEqual(records[1]["pre_close"], 10.0)
        self.assertAlmostEqual(records[1]["pct_chg"], 10.0)

    def test_keeps_the_exchange_pre_close_on_an_ex_rights_day(self):
        # 除权日交易所给的口径和「前一日收盘」不同，不能被回填覆盖。
        records = [
            {"date": 20261117, "close": 20.0, "pre_close": 19.0, "pct_chg": 5.26},
            {"date": 20261118, "close": 10.0, "pre_close": 10.0, "pct_chg": 0.0},
        ]
        fill_missing_prev_close(records)
        self.assertEqual(records[1]["pre_close"], 10.0)
        self.assertEqual(records[1]["pct_chg"], 0.0)

    def test_leading_record_without_history_stays_unknown(self):
        records = [{"date": 20261118, "close": 11.0, "pre_close": None, "pct_chg": None}]
        fill_missing_prev_close(records)
        self.assertIsNone(records[0]["pre_close"])
        self.assertIsNone(records[0]["pct_chg"])


class FetchBarsTest(unittest.TestCase):
    def test_chunks_requests_at_the_api_cap_and_converts_records(self):
        calls = []
        fake = FakeApi()

        def spy(path, params=None, method="GET"):
            calls.append((path, params, method))
            return fake(path, params, method)

        with mock.patch.object(range_server, "api_call", spy), mock.patch.object(
            range_server, "instruments", lambda: {}
        ):
            codes = ["6" + str(index).zfill(5) for index in range(120)]
            result = fetch_bars(codes, 20261101, 20261106, "qfq")

        self.assertEqual(len(calls), 3)
        for path, params, method in calls:
            self.assertEqual(path, "/bars/daily/batch")
            self.assertEqual(method, "POST")
            self.assertLessEqual(len(params["symbols"]), 50)
            self.assertEqual(params["adjust"], "qfq")
        self.assertEqual(len(result), 120)
        record = result["600000"][0]
        self.assertEqual(record["date"], 20261106)
        # pct_chg is stored as a ratio but the limit helpers compare percent.
        self.assertAlmostEqual(record["pct_chg"], 5.0)


if __name__ == "__main__":
    unittest.main()
