"""DuckDb-Stock-backed date-range performance backend for a-share-heatmap.

The heatmap's day/week/month/year changes come from Eastmoney/Tencent snapshot
fields, which cannot express an arbitrary date range. The local DuckDb-Stock
service (G:\DuckDb-Stock, endpoint docs in its docs/API.md) keeps daily bars for
the whole market, so this small stdlib-only HTTP service answers:

    GET /health
    GET /api/range?start=YYYYMMDD&end=YYYYMMDD
    GET /api/zdfb?date=YYYYMMDD | ?offset=N
    GET /api/zttj?date=YYYYMMDD | ?offset=N

Design notes:
- Only DuckDb-Stock data is served here. Everything else in the app (quotes,
  treemap snapshots, industries) keeps its own upstream and is not touched by
  this file.
- The data source is DuckDb-Stock's HTTP API (urllib only), so the old Python
  SDK (stockdb.exe) is not needed. Configure with DUCKDB_STOCK_API /
  DUCKDB_STOCK_TOKEN.
- Query the whole market with one cross-section request per market
  (SSE / SZSE / BSE). market=* caps at 5,000 rows and silently drops the tail
  (Shenzhen + BSE), so the three markets are asked separately.
- anchor = last trading day strictly before start; end = last trading day
  on/before end; changePct = (close(end) / close(anchor) - 1) * 100, so the
  range includes the first day's move.
- Money fields (amount / float_mv) are end-of-range snapshots, not range sums.
  float_mv is read verbatim from the row (yuan, same day) - never estimated.
  DuckDb-Stock now ships it (2026-11-19, see its docs requirement card); the
  ~1% of names without a value stay 0 = "unknown": the frontend falls back to
  its own snapshot market cap and zttj reports the gap as marketValueMissing.
- /api/zdfb reads one trading day plus its previous day and counts limit-up /
  limit-down and +-5% stocks, so the markdown chart never has to guess limits.
  Limit hits use the day's own pre_close (falling back to the anchor close), the
  same rule /api/zttj uses, so the two charts always report the same limit-up set.
- /api/zttj (涨停统计) reuses the same limit-up rule, then walks each limit-up
  stock's own daily bars back for the streak (连板), buckets by float market cap,
  and measures the drawdown from its 365-day high to the day before the limit-up.
  offset=N means "the N-th latest trading day", so offset=1 is today's report.

Run with the project venv:
    .venv/Scripts/python.exe backend/range_server.py
"""

from __future__ import annotations

import bisect
import json
import math
import os
import sys
import threading
import time
import traceback
from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlparse
from urllib.request import Request, urlopen

HERE = os.path.dirname(os.path.abspath(__file__))

# --------------------------------------------------------------------------
# DuckDb-Stock HTTP endpoint (the only data source this service uses)
# --------------------------------------------------------------------------
DEFAULT_API_BASE = "http://127.0.0.1:8000/api/v1"
# Local single-user setup: the token only guards writes (subscribe / config),
# reads need none. Override with DUCKDB_STOCK_TOKEN when the service is shared.
DEFAULT_API_TOKEN = "1q2w3e4r"

API_BASE = (os.environ.get("DUCKDB_STOCK_API") or DEFAULT_API_BASE).rstrip("/")
API_TOKEN = os.environ.get("DUCKDB_STOCK_TOKEN", DEFAULT_API_TOKEN)
API_TIMEOUT_SECONDS = float(os.environ.get("DUCKDB_STOCK_TIMEOUT", "30"))

PORT = int(os.environ.get("STOCKDB_RANGE_PORT", "7901"))
HOST = os.environ.get("STOCKDB_RANGE_HOST", "127.0.0.1")

# 0* 深市主板, 3* 创业板, 6* 沪市主板+科创板, 920* 北交所。
# 1*/5*/8* 混有基金、债券、老三板等非股票标的，不纳入。
CODE_PREFIXES = ("0", "3", "6", "920")
MARKETS = ("SSE", "SZSE", "BSE")
# /cross-section/daily 的 limit 上限（超了会被截断，不是报错）。
CROSS_SECTION_LIMIT = 5000
# /bars/daily/batch 单次上限：超了直接 400，所以必须自己分批。
BATCH_SYMBOLS = 50
# 当日日线还没落库时，最多往前探几个交易日再报错。
DATA_PROBE_DAYS = 5

# Same "flat" band as the heatmap overview (src/components/heatmap/constants.ts).
FLAT_THRESHOLD = 0.1
CACHE_TTL_SECONDS = 120
INSTRUMENT_TTL_SECONDS = 3600
CALENDAR_TTL_SECONDS = 300
MAX_SPAN_DAYS = 3660
MAX_TRADING_DAYS = 400

_cache = {}
_cache_lock = threading.Lock()


class BackendError(RuntimeError):
    """Request-level failure: bad parameters or a gap in local history."""


class DataSourceUnavailable(BackendError):
    """DuckDb-Stock itself is down / unreachable (answered as HTTP 503)."""


# --------------------------------------------------------------------------
# HTTP client for the DuckDb-Stock API
# --------------------------------------------------------------------------


def api_call(path, params=None, method="GET"):
    """Call DuckDb-Stock and return the "data" section of the envelope.

    Envelope: {ok, data, meta, error} for business responses, and FastAPI's
    {"detail": ...} for request rejections (4xx). Both are unwrapped here so
    the rest of the module only ever sees plain data.
    """
    query = urlencode(params or {}, doseq=True)
    url = API_BASE + path + (("?" + query) if query else "")
    request = Request(
        url,
        method=method,
        headers={
            "Accept": "application/json",
            "X-Api-Token": API_TOKEN,
        },
    )
    try:
        with urlopen(request, timeout=API_TIMEOUT_SECONDS) as response:  # noqa: S310 - fixed local host
            raw = response.read()
    except HTTPError as error:
        try:
            detail = error.read().decode("utf-8", "replace")[:300]
        except Exception:  # pragma: no cover - body already consumed
            detail = str(error.reason)
        raise BackendError(
            "DuckDb-Stock " + path + " returned HTTP " + str(error.code) + ": " + detail
        ) from error
    except (URLError, OSError) as error:
        reason = getattr(error, "reason", error)
        raise DataSourceUnavailable(
            "DuckDb-Stock API is unreachable at " + API_BASE + " (" + str(reason) + ")"
        ) from error

    try:
        payload = json.loads(raw)
    except ValueError as error:
        raise BackendError("DuckDb-Stock " + path + " returned invalid JSON") from error

    if not isinstance(payload, dict):
        return payload
    if "ok" in payload:
        if not payload.get("ok"):
            message = (payload.get("error") or {}).get("message") or "unknown error"
            raise BackendError("DuckDb-Stock " + path + " failed: " + str(message))
        return payload.get("data")
    return payload


class TtlCache:
    """Small thread-safe TTL cache. Failures are never cached."""

    def __init__(self, ttl_seconds):
        self.ttl_seconds = ttl_seconds
        self._items = {}
        self._lock = threading.Lock()

    def get(self, key, loader):
        now = time.time()
        with self._lock:
            hit = self._items.get(key)
            if hit is not None and hit[0] > now:
                return hit[1]
        value = loader()
        with self._lock:
            if len(self._items) > 48:
                self._items = {k: v for k, v in self._items.items() if v[0] > now}
            self._items[key] = (now + self.ttl_seconds, value)
        return value

    def clear(self):
        with self._lock:
            self._items.clear()


_calendar_cache = TtlCache(CALENDAR_TTL_SECONDS)
_instrument_cache = TtlCache(INSTRUMENT_TTL_SECONDS)
_day_cache = TtlCache(CACHE_TTL_SECONDS)


# --------------------------------------------------------------------------
# Small conversions (dates / numbers)
# --------------------------------------------------------------------------


def iso_day(day):
    """YYYYMMDD int -> YYYY-MM-DD (the API's date format)."""
    return datetime.strptime(str(int(day)), "%Y%m%d").strftime("%Y-%m-%d")


def day_int(value):
    """YYYY-MM-DD (or YYYYMMDD) -> YYYYMMDD int."""
    text = str(value or "").strip().replace("-", "")
    if len(text) != 8 or not text.isdigit():
        raise BackendError("invalid trade date: " + str(value))
    return int(text)


def ratio_to_percent(value):
    """API stores pct_chg as a ratio (0.0074) - the charts work in percent (0.74)."""
    if value is None:
        return None
    try:
        return float(value) * 100.0
    except (TypeError, ValueError):
        return None


def as_number(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def is_stock_code(code):
    """True for the A-share codes this service reports (drops ETFs/bonds/indices)."""
    text = str(code or "")
    return len(text) == 6 and text.isdigit() and text.startswith(CODE_PREFIXES)


def chunks(items, size):
    for start in range(0, len(items), size):
        yield items[start : start + size]


# --------------------------------------------------------------------------
# Trading calendar
# --------------------------------------------------------------------------


def load_calendar(start, end):
    """Trading days covering [start, end], ascending, never beyond today."""
    try:
        start_day = int(start)
        end_day = int(end)
    except (TypeError, ValueError) as error:
        raise BackendError("start/end must be YYYYMMDD") from error

    # One month of lookback: resolve_boundaries() needs the last trading day
    # strictly before start as the anchor.
    query_start = shift_day(start_day, 30)
    query_end = min(end_day, int(datetime.now().strftime("%Y%m%d")))
    if query_end < query_start:
        raise BackendError("end date is earlier than start date")

    days = _calendar_cache.get(
        (query_start, query_end), lambda: _fetch_calendar(query_start, query_end)
    )
    if not days:
        raise BackendError("DuckDb-Stock returned no trading days for the requested period")
    return list(days)


def _fetch_calendar(start, end):
    data = api_call(
        "/calendar",
        {"market": "*", "start": iso_day(start), "end": iso_day(end)},
    )
    raw = (data or {}).get("trade_days") or []
    return sorted({day_int(item) for item in raw})


def shift_day(day, days):
    """Calendar-day arithmetic on a YYYYMMDD int via datetime (never int subtraction)."""
    return int((datetime.strptime(str(day), "%Y%m%d") - timedelta(days=days)).strftime("%Y%m%d"))


def calendar_lookback_days(wanted):
    """Calendar-day span that comfortably covers wanted trading days.

    A-share years hold ~242 trading days, so 2x + 60 leaves room for the Spring
    Festival break and other long holidays. Never do "YYYYMMDD minus N" with
    integers: 20261031 - 400 is 20260631, which is not a date at all.
    """
    return wanted * 2 + 60


def relative_window_bounds(wanted, now=None):
    """Calendar bounds used to load the trading calendar for days=<wanted>."""
    if not 1 <= wanted <= MAX_TRADING_DAYS:
        raise BackendError("days must be an integer between 1 and " + str(MAX_TRADING_DAYS))
    moment = now or datetime.now()
    start = int((moment - timedelta(days=calendar_lookback_days(wanted))).strftime("%Y%m%d"))
    return start, int(moment.strftime("%Y%m%d"))


def pick_trading_window(days, wanted):
    """(start, end) of the last wanted trading days, both inclusive.

    The range backend prices a window as close(end) / close(day before start) - 1,
    so it needs one extra trading day as the anchor. That makes days=1 the latest
    trading day's own move, not a zero-length window.
    """
    if wanted < 1:
        raise BackendError("days must be at least 1")
    if len(days) < wanted + 1:
        raise BackendError(
            "not enough trading days in local history for the last "
            + str(wanted)
            + " trading days"
        )
    return days[-wanted], days[-1]


def resolve_boundaries(days, start, end):
    """anchor = last trading day before start, end_day = last trading day <= end."""
    end_index = bisect.bisect_right(days, end) - 1
    if end_index < 0:
        raise BackendError("end date is before the first available trading day")
    end_day = days[end_index]

    anchor_index = bisect.bisect_left(days, start) - 1
    if anchor_index < 0:
        # Requested start predates the local history; fall back to the first
        # available day so the caller still gets a usable (clamped) range.
        anchor_day = days[0]
    else:
        anchor_day = days[anchor_index]

    if anchor_day >= end_day:
        anchor_day = days[end_index - 1] if end_index > 0 else end_day
    return anchor_day, end_day


def parse_day(raw, field):
    value = (raw or "").strip()
    if len(value) != 8 or not value.isdigit():
        raise BackendError(field + " must be YYYYMMDD")
    try:
        datetime.strptime(value, "%Y%m%d")
    except ValueError as error:
        raise BackendError(field + " is not a valid date: " + value) from error
    return int(value)


# --------------------------------------------------------------------------
# Point-in-time snapshots (one cross-section per market, cached per day)
# --------------------------------------------------------------------------


def instruments():
    """code -> {instrumentId, name, isSt, securityType} for the whole market."""
    return _instrument_cache.get("all", _fetch_instruments)


def _fetch_instruments():
    merged = {}
    for market in MARKETS:
        data = api_call(
            "/instruments",
            {"market": market, "status": "ALL", "limit": CROSS_SECTION_LIMIT},
        )
        for item in (data or {}).get("instruments") or []:
            code = str(item.get("code") or "").strip()
            if not code:
                continue
            merged[code] = {
                "instrumentId": item.get("instrument_id") or (market + ":" + code),
                "name": item.get("name") or code,
                "isSt": bool(item.get("is_st")),
                "securityType": item.get("security_type") or "",
            }
    if not merged:
        raise BackendError("DuckDb-Stock returned an empty instrument list")
    return merged


def instrument_id_for(code, table=None):
    """6-digit code -> SSE:600000 style id (metadata first, prefix as fallback)."""
    meta = (table if table is not None else instruments()).get(code)
    if meta and meta.get("instrumentId"):
        return meta["instrumentId"]
    if code.startswith("6"):
        return "SSE:" + code
    if code.startswith(("0", "3")):
        return "SZSE:" + code
    if code.startswith(("920", "4", "8")):
        return "BSE:" + code
    return "SSE:" + code


def name_is_st(name):
    """Name prefix marks ST status (is_st in dim_instrument is only "today")."""
    text = str(name or "").upper().replace(" ", "")
    return text.startswith(("ST", "*ST", "S*ST", "SST"))


def day_rows(day):
    """code -> full snapshot row for every A-share traded on day (cached)."""
    return _day_cache.get(day, lambda: _fetch_day_rows(day))


def _fetch_day_rows(day):
    """One day's cross-section for every A-share, joined with instrument metadata.

    DuckDb-Stock keeps neither a name nor an is_st on the daily bar, so both come
    from dim_instrument — which only holds *today's* flags. Historical ST windows
    are therefore approximated by the current flag plus an ST-prefixed name; that
    matters only for limit-price width (5% vs 10%) on days a stock changed status.

    float_mv is taken verbatim from the row (unit: yuan); 0.0 means "unknown" and
    is left for the caller to handle. It is genuinely missing for ~1% of names
    (48 of them on BSE), so the unknown branch is not dead code.
    """
    table = instruments()
    rows = {}
    for market in MARKETS:
        data = api_call(
            "/cross-section/daily",
            {"date": iso_day(day), "market": market, "limit": CROSS_SECTION_LIMIT},
        )
        for item in (data or {}).get("rows") or []:
            instrument_id = str(item.get("instrument_id") or "")
            _, sep, code = instrument_id.partition(":")
            if not sep or not is_stock_code(code):
                continue
            meta = table.get(code) or {}
            if meta.get("securityType") and meta["securityType"] != "STOCK":
                continue
            name = meta.get("name") or code
            rows[code] = {
                "instrumentId": instrument_id,
                "name": name,
                "close": as_number(item.get("close")),
                "preClose": as_number(item.get("pre_close")),
                "pct": ratio_to_percent(item.get("pct_chg")),
                "amount": as_number(item.get("amount")) or 0.0,
                # Real 流通市值 from DuckDb-Stock (yuan, same day). No local
                # estimate: read the column, and 0 means "unknown".
                "floatMv": as_number(item.get("float_mv")) or 0.0,
                "isSt": bool(meta.get("isSt")) or name_is_st(name),
            }
    return rows


def day_with_data(days, index):
    """(day, rows) for days[index], or the nearest earlier day that has bars.

    The DuckDb-Stock calendar also lists days that are scheduled but not yet
    collected (it ships a full-year calendar), and today's bars only land after
    the close. Taking the calendar's last day blindly would price the range off
    an empty cross-section, so probe backwards a few days first.
    """
    probe = index
    while probe >= 0 and index - probe < DATA_PROBE_DAYS:
        rows = day_rows(days[probe])
        if rows:
            return days[probe], rows
        probe -= 1
    raise BackendError(
        "no local daily bars on or before " + str(days[index]) + " (DuckDb-Stock)"
    )


def snapshot(day):
    """code -> {name, close, amount, floatMv} for one trading day."""
    return {
        code: {
            "name": row["name"],
            "close": row["close"],
            "amount": row["amount"],
            "floatMv": row["floatMv"],
        }
        for code, row in day_rows(day).items()
    }


def day_snapshot(day):
    """code -> close / previous close / change / market cap for one trading day."""
    return {
        code: {
            "name": row["name"],
            "close": row["close"],
            "preClose": row["preClose"],
            "pct": row["pct"],
            "amount": row["amount"],
            "floatMv": row["floatMv"] or 0.0,
            "isSt": row["isSt"],
        }
        for code, row in day_rows(day).items()
    }


# --------------------------------------------------------------------------
# 涨跌分布（zdfb）
# --------------------------------------------------------------------------


def round_price(value):
    """Exchange limit prices are rounded half-up to the cent."""
    return float(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def price_limit_pct(code, is_st):
    if code.startswith("920"):
        return 30.0  # 北交所
    if code.startswith(("300", "301", "688", "689")):
        return 20.0  # 创业板 / 科创板
    if is_st:
        return 5.0  # 主板 ST
    return 10.0


def is_at_limit(close, prev_close, limit_pct, up):
    """Compare the close against the exchange limit price (half-cent tolerance)."""
    factor = 1 + limit_pct / 100.0 if up else 1 - limit_pct / 100.0
    return abs(close - round_price(prev_close * factor)) < 0.005


# 涨跌分布十档：跌 → 涨（图表从左往右），涨跌停单独成档，不重复计入「7% 以上」。
# (key, label, tone)，tone 只决定柱子颜色（up 红 / down 绿）。
ZDFB_BUCKETS = (
    ("limitDown", "跌停板", "down"),
    ("downGte7", "跌7%以上", "down"),
    ("down5To7", "跌5~7%", "down"),
    ("down2To5", "跌2~5%", "down"),
    ("down0To2", "跌0~2%", "down"),
    ("up0To2", "涨0~2%", "up"),
    ("up2To5", "涨2~5%", "up"),
    ("up5To7", "涨5~7%", "up"),
    ("upGte7", "涨7%以上", "up"),
    ("limitUp", "涨停板", "up"),
)


def zdfb_bucket(pct, at_limit_up=False, at_limit_down=False):
    """Which of the ten 涨跌分布 buckets a day's change belongs to.

    区间统一按**左闭右开**理解（涨侧 [0,2) / [2,5) / [5,7) / >=7），跌侧镜像
    ((-2,0] / (-5,-2] / (-7,-5] / <=-7)。十档里没有「平盘」这一档，所以 ±0.1%
    的平盘带被两侧相邻档吸收（0 ~ 0.1% 进「涨0~2%」，-0.1% ~ 0 进「跌0~2%」）；
    涨跌比仍按 ±0.1% 的平盘带算，两者口径不同是刻意的。每只有涨跌幅的股票都
    **恰好落进一档**，十档合计 + 停牌 = 总计。

    涨跌停先判定再排除：一只 10% 涨停的票属于「涨停板」，不属于「涨7%以上」。
    """
    if at_limit_up:
        return "limitUp"
    if at_limit_down:
        return "limitDown"
    if pct is None:
        return None
    if pct >= 7:
        return "upGte7"
    if pct >= 5:
        return "up5To7"
    if pct >= 2:
        return "up2To5"
    if pct >= 0:
        return "up0To2"
    if pct > -2:
        return "down0To2"
    if pct > -5:
        return "down2To5"
    if pct > -7:
        return "down5To7"
    return "downGte7"


def build_zdfb(target_day):
    """涨跌分布 for one trading day: ten change buckets, suspended, ratio."""
    today = int(datetime.now().strftime("%Y%m%d"))
    if target_day > today:
        raise BackendError("date cannot be later than today: " + str(target_day))
    query_start = shift_day(target_day, 30)
    days = load_calendar(query_start, target_day)
    end_index = bisect.bisect_right(days, target_day) - 1
    if end_index < 0:
        raise BackendError("no trading day on or before " + str(target_day))
    end_day, _rows = day_with_data(days, end_index)
    end_index = days.index(end_day)
    if end_index == 0:
        raise BackendError("no previous trading day for " + str(end_day))
    anchor_day = days[end_index - 1]

    end_rows = day_snapshot(end_day)
    anchor_rows = day_snapshot(anchor_day)

    advance = flat = decline = 0
    limit_up = limit_down = 0
    bucket_counts = {key: 0 for key, _, _ in ZDFB_BUCKETS}

    for code, row in end_rows.items():
        pct = row["pct"]
        close = row["close"]
        if pct is None or not close:
            continue
        if pct > FLAT_THRESHOLD:
            advance += 1
        elif pct < -FLAT_THRESHOLD:
            decline += 1
        else:
            flat += 1

        # 与 zttj 同一口径：优先用当日行情自带的 pre_close（除权日已调整），
        # 只有它缺失时才回退到锚日收盘；两者都没有说明是新股首日，不计入涨跌停
        # （但它的涨跌幅照样进分档 —— 新股首日也是涨跌，只是没有涨跌停价）。
        pre_close = row.get("preClose")
        anchor = anchor_rows.get(code)
        base_close = pre_close or (anchor["close"] if anchor else None)
        at_limit_up = at_limit_down = False
        if base_close:
            base_close = limit_base_close(close, base_close, pct)
            limit_pct = price_limit_pct(code, row["isSt"])
            at_limit_up = is_at_limit(close, base_close, limit_pct, True)
            at_limit_down = (not at_limit_up) and is_at_limit(
                close, base_close, limit_pct, False
            )
        if at_limit_up:
            limit_up += 1
        elif at_limit_down:
            limit_down += 1

        key = zdfb_bucket(pct, at_limit_up, at_limit_down)
        if key:
            bucket_counts[key] += 1

    # 停牌：锚日有记录、当日无记录。总数含停牌，涨跌比分母用总数。
    suspended = sum(1 for code in anchor_rows if code not in end_rows)
    total = len(end_rows) + suspended
    ratio = round(advance / total * 100, 2) if total else None
    bucketed = sum(bucket_counts.values())

    return {
        "date": end_day,
        "anchorDate": anchor_day,
        "title": "涨跌分布",
        "counts": {
            "limitUp": limit_up,
            "limitDown": limit_down,
            "advance": advance,
            "flat": flat,
            "decline": decline,
            "suspended": suspended,
            "total": total,
            # 十档合计；与 total 的差就是没涨跌幅的（新股首日 / 缺字段）。
            "bucketed": bucketed,
        },
        "buckets": [
            {"key": key, "label": label, "tone": tone, "count": bucket_counts[key]}
            for key, label, tone in ZDFB_BUCKETS
        ],
        "ratio": ratio,
        "updatedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
    }


def cached_zdfb(target_day):
    key = ("zdfb", target_day)
    now = time.time()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < CACHE_TTL_SECONDS:
            return hit[1]
    payload = build_zdfb(target_day)
    with _cache_lock:
        _cache[key] = (time.time(), payload)
        if len(_cache) > 16:
            for stale_key, _ in sorted(_cache.items(), key=lambda item: item[1][0])[:-8]:
                _cache.pop(stale_key, None)
    return payload


# --------------------------------------------------------------------------
# 涨停统计（zttj）：连板分布 + 流通市值分布 + 近 365 日回撤分布
# --------------------------------------------------------------------------

# 连板分布最多画 8 列：首板、2 板 …… 7 板，更长的连板并入最后一列。
ZTTJ_BOARD_SLOTS = 8
# 回撤窗口：涨停前一日往前 365 个自然日（不是交易日）。
ZTTJ_DRAWDOWN_DAYS = 365
# 每 20 个百分点一档：0~20% / 20~40% / 40~60% / 60~80% / 80~100%。
ZTTJ_DRAWDOWN_STEP = 20
MAX_OFFSET = MAX_TRADING_DAYS

# (key, label, lower bound, upper bound)，单位：元。
MARKET_VALUE_BUCKETS = (
    ("lt50", "<50 亿", 0.0, 5e9),
    ("50to100", "50–100 亿", 5e9, 1e10),
    ("100to200", "100–200 亿", 1e10, 2e10),
    ("200to500", "200–500 亿", 2e10, 5e10),
    ("500to1000", "500–1000 亿", 5e10, 1e11),
    ("gte1000", "1000 亿以上", 1e11, None),
)

DRAWDOWN_BUCKETS = tuple(
    ("dd" + str(index), str(index * ZTTJ_DRAWDOWN_STEP) + "~" + str((index + 1) * ZTTJ_DRAWDOWN_STEP) + "%")
    for index in range(5)
)


def limit_base_close(close, pre_close, pct):
    """前收：除权日 pre_close 与 close/pct 对不上时按涨跌幅反推，避免误判涨跌停。"""
    if not close:
        return None
    base = pre_close
    if base and pct is not None and abs((close / base - 1) * 100 - pct) > 0.5:
        base = close / (1 + pct / 100.0)
    return base


def is_limit_up_row(code, row):
    close = row.get("close")
    base = limit_base_close(close, row.get("preClose"), row.get("pct"))
    if not close or not base:
        return False
    return is_at_limit(close, base, price_limit_pct(code, row.get("isSt")), True)


def find_limit_up(day):
    """code -> snapshot row for every A-share that closed at the up limit on day."""
    return {
        code: row for code, row in day_snapshot(day).items() if is_limit_up_row(code, row)
    }


def consecutive_boards(records, day, code, is_st, ceiling=None):
    """连续涨停天数（含 day 当天），从 day 往前逐日比对涨停价，遇到非涨停即停。"""
    limit = ceiling or ZTTJ_BOARD_SLOTS + 12
    boards = 0
    for record in sorted(records, key=lambda item: int(item["date"]), reverse=True):
        if int(record["date"]) > day:
            continue
        close = record.get("close")
        base = limit_base_close(close, record.get("pre_close"), record.get("pct_chg"))
        if not close or not base:
            break
        is_st = bool(record.get("is_st", is_st))
        if not is_at_limit(close, base, price_limit_pct(code, is_st), True):
            break
        boards += 1
        if boards >= limit:
            break
    return boards


def board_bucket_label(boards):
    if boards <= 1:
        return "首板"
    if boards >= ZTTJ_BOARD_SLOTS:
        return str(ZTTJ_BOARD_SLOTS) + " 板以上"
    return str(boards) + " 板"


def board_bucket_index(boards):
    """1 板 -> 0，2 板 -> 1 …… 8 板及以上 -> 最后一列。"""
    return min(max(boards, 1), ZTTJ_BOARD_SLOTS) - 1


def market_value_bucket_index(float_mv):
    value = float_mv or 0.0
    for index, (_, _, lower, upper) in enumerate(MARKET_VALUE_BUCKETS):
        if value >= lower and (upper is None or value < upper):
            return index
    return len(MARKET_VALUE_BUCKETS) - 1


def drawdown_bucket_index(drawdown_pct):
    """回撤深度 -x% 落到 (n*20, (n+1)*20] 档：20% 恰好归 0~20%，20.1% 起算 20~40%。"""
    depth = -float(drawdown_pct)
    if depth <= 0:
        return 0
    index = int(math.ceil(depth / ZTTJ_DRAWDOWN_STEP)) - 1
    return max(0, min(len(DRAWDOWN_BUCKETS) - 1, index))


def median_of(values):
    if not values:
        return None
    ordered = sorted(values)
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return round(ordered[middle], 2)
    return round((ordered[middle - 1] + ordered[middle]) / 2, 2)


def resolve_target_day(target_day=None, offset=None, today=None):
    """目标交易日（zdfb / zttj 共用）：显式日期取 <= 它的最近交易日；offset=N 取往前第 N 个。"""
    now = today or int(datetime.now().strftime("%Y%m%d"))
    if target_day is not None and offset is not None:
        raise BackendError("date 与 offset 只能给一个")
    if target_day is not None:
        if target_day > now:
            raise BackendError("date cannot be later than today: " + str(target_day))
        days = load_calendar(shift_day(target_day, 30), target_day)
        index = bisect.bisect_right(days, target_day) - 1
        if index < 0:
            raise BackendError("no trading day on or before " + str(target_day))
        return days[index]
    if offset is not None:
        if not 1 <= offset <= MAX_OFFSET:
            raise BackendError("offset must be an integer between 1 and " + str(MAX_OFFSET))
        start, end = relative_window_bounds(offset)
        days = load_calendar(start, end)
        if len(days) < offset:
            raise BackendError("not enough trading days in local history for offset " + str(offset))
        return days[-offset]
    return resolve_target_day(target_day=now, today=now)


def fill_missing_prev_close(records):
    """Backfill pre_close / pct_chg from the previous bar in the same series.

    DuckDb-Stock merges live frames into a range that includes today, and those
    frames carry no pre_close / pct_chg (the intraday adapter only knows OHLCV).
    A missing base stops consecutive_boards() on the report day itself, which
    would report every limit-up stock as a first board. The previous bar's close
    is the same number the exchange used, so it restores the streak — except on
    an ex-rights day, where the adjusted pre_close is still preferred when given.
    """
    previous_close = None
    for record in records:
        if record.get("pre_close") is None and previous_close:
            record["pre_close"] = previous_close
        close = record.get("close")
        if record.get("pct_chg") is None and close and record.get("pre_close"):
            record["pct_chg"] = (close / record["pre_close"] - 1) * 100
        previous_close = close or previous_close
    return records


def fetch_bars(codes, start, end, adjust):
    """Batch daily bars for a list of codes: {code: [record, ...]} (ascending by date).

    The batch endpoint takes repeated symbols parameters and caps at 50 per
    call, so the request is chunked here. Records keep the shapes the pure
    helpers below expect: date as YYYYMMDD int and pct_chg in percent.
    """
    if not codes:
        return {}
    table = instruments()
    result = {}
    for chunk in chunks(sorted(codes), BATCH_SYMBOLS):
        symbols = [instrument_id_for(code, table) for code in chunk]
        data = api_call(
            "/bars/daily/batch",
            {
                "symbols": symbols,
                "start": iso_day(start),
                "end": iso_day(end),
                "adjust": adjust or "none",
            },
            method="POST",
        )
        grouped = (data or {}).get("bars") or {}
        for symbol, bars in grouped.items():
            code = symbol.partition(":")[2] or symbol
            result[code] = fill_missing_prev_close(
                sorted(
                    (
                        {
                            "date": day_int(bar.get("trade_date")),
                            "close": as_number(bar.get("close")),
                            "pre_close": as_number(bar.get("pre_close")),
                            "pct_chg": ratio_to_percent(bar.get("pct_chg")),
                        }
                        for bar in bars or []
                    ),
                    key=lambda item: item["date"],
                )
            )
    return result


def build_zttj(target_day=None, offset=None):
    """涨停统计：连板分布、流通市值分布、近 365 日回撤分布（到涨停前一日为止）。"""
    day = resolve_target_day(target_day, offset)
    # Same "latest day that actually has bars" rule as the range endpoint: the
    # calendar lists today before the daily bars land, and an empty cross-section
    # would report "0 涨停" as if the market had no limit-ups.
    days = load_calendar(shift_day(day, 30), day)
    day, _rows = day_with_data(days, days.index(day))
    day_index = days.index(day)
    if day_index == 0:
        raise BackendError("no previous trading day for " + str(day))
    anchor = days[day_index - 1]
    limit_up = find_limit_up(day)
    codes = sorted(limit_up)
    window_start = shift_day(anchor, ZTTJ_DRAWDOWN_DAYS)

    # 连板用不复权价比对交易所涨停价（复权会把分级舍入带偏），
    # 回撤用前复权价衡量持有体验（除权跳空不算下跌）。
    raw_bars = fetch_bars(codes, window_start, day, None)
    qfq_bars = fetch_bars(codes, window_start, anchor, "qfq")

    board_counts = [0] * ZTTJ_BOARD_SLOTS
    market_counts = [0] * len(MARKET_VALUE_BUCKETS)
    drawdowns = []
    stocks = []
    missing = 0
    # float_mv 缺失（上游没给）时不计入任何市值档：把「未知」塞进「<50 亿」
    # 会把一只大盘股算成小盘股，图表就成了假数。
    market_missing = 0

    for code in codes:
        row = limit_up[code]
        boards = consecutive_boards(raw_bars.get(code) or [], day, code, row["isSt"])
        board_counts[board_bucket_index(boards)] += 1
        float_mv = row["floatMv"] or 0.0
        market_bucket = market_value_bucket_index(float_mv) if float_mv > 0 else None
        if market_bucket is None:
            market_missing += 1
        else:
            market_counts[market_bucket] += 1

        window = [
            item
            for item in (qfq_bars.get(code) or [])
            if window_start <= int(item["date"]) <= anchor and item.get("close")
        ]
        drawdown = None
        if window:
            high = max(item["close"] for item in window)
            last = window[-1]["close"]
            if high:
                drawdown = (last / high - 1) * 100
        if drawdown is None:
            missing += 1
        else:
            drawdowns.append(drawdown)
        stocks.append({
            "code": code,
            "name": row["name"],
            "floatMv": round(float_mv, 2),
            "mvBucket": MARKET_VALUE_BUCKETS[market_bucket][0] if market_bucket is not None else "",
            "boards": boards,
            "drawdown": round(drawdown, 2) if drawdown is not None else None,
        })

    # 只数最多的板块排前面；同只数按市值降序，前端不再排序。
    stocks.sort(key=lambda item: (item["boards"], item["floatMv"]), reverse=True)

    drawdown_counts = [0] * len(DRAWDOWN_BUCKETS)
    for value in drawdowns:
        drawdown_counts[drawdown_bucket_index(value)] += 1
    counted = len(drawdowns)
    deep_count = sum(1 for value in drawdowns if value <= -50)

    return {
        "date": day,
        "anchorDate": anchor,
        "title": "涨停统计",
        "total": len(codes),
        "boards": [
            {"boards": index + 1, "label": board_bucket_label(index + 1), "count": count}
            for index, count in enumerate(board_counts)
        ],
        "marketValue": [
            {"key": key, "label": label, "count": market_counts[index]}
            for index, (key, label, _, _) in enumerate(MARKET_VALUE_BUCKETS)
        ],
        # 不在 marketValue 六档里的只数（float_mv 缺失）。前端可选择性展示。
        "marketValueMissing": market_missing,
        "stocks": stocks,
        "drawdown": {
            "windowStart": window_start,
            "windowEnd": anchor,
            "median": median_of(drawdowns),
            "buckets": [
                {
                    "key": key,
                    "label": label,
                    "count": drawdown_counts[index],
                    "ratio": round(drawdown_counts[index] / counted * 100, 2) if counted else None,
                }
                for index, (key, label) in enumerate(DRAWDOWN_BUCKETS)
            ],
            "counted": counted,
            "missing": missing,
            "deepCount": deep_count,
            "deepRatio": round(deep_count / counted * 100, 2) if counted else None,
        },
        "updatedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
    }


def cached_zttj(target_day=None, offset=None):
    key = ("zttj", target_day, offset)
    now = time.time()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < CACHE_TTL_SECONDS:
            return hit[1]
    payload = build_zttj(target_day, offset)
    with _cache_lock:
        _cache[key] = (time.time(), payload)
        if len(_cache) > 16:
            for stale_key, _ in sorted(_cache.items(), key=lambda item: item[1][0])[:-8]:
                _cache.pop(stale_key, None)
    return payload


# --------------------------------------------------------------------------
# 日期区间涨跌（range）
# --------------------------------------------------------------------------


def build_range(start, end):
    days = load_calendar(start, end)
    anchor_day, end_day = resolve_boundaries(days, start, end)
    end_day, _rows = day_with_data(days, days.index(end_day))
    if anchor_day >= end_day:
        end_index = days.index(end_day)
        anchor_day = days[end_index - 1] if end_index > 0 else end_day

    anchor_rows = snapshot(anchor_day)
    end_snapshot = snapshot(end_day)

    stocks = []
    missing = 0
    for code, row in end_snapshot.items():
        base = anchor_rows.get(code)
        close = row["close"]
        base_close = base["close"] if base else None
        if not base_close or not close:
            missing += 1
            continue
        change_pct = (close / base_close - 1) * 100
        if change_pct != change_pct:  # NaN guard
            missing += 1
            continue
        stocks.append({
            "code": code,
            "name": row["name"],
            "close": close,
            "changePct": round(change_pct, 4),
            "amount": row["amount"],
            "floatMv": row["floatMv"],
        })

    stocks.sort(key=lambda item: item["floatMv"] or 0, reverse=True)
    return {
        "start": start,
        "end": end,
        "anchorDate": anchor_day,
        "endDate": end_day,
        "count": len(stocks),
        "missingAnchor": missing,
        "updatedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
        "stocks": stocks,
    }


def cached_range(start, end):
    key = (start, end)
    now = time.time()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < CACHE_TTL_SECONDS:
            return hit[1]
    payload = build_range(start, end)
    with _cache_lock:
        _cache[key] = (time.time(), payload)
        if len(_cache) > 16:
            for stale_key, _ in sorted(_cache.items(), key=lambda item: item[1][0])[:-8]:
                _cache.pop(stale_key, None)
    return payload


def health():
    """Probe DuckDb-Stock for real (a bare "ok" cannot tell a broken DB apart)."""
    started = time.time()
    data = api_call("/health") or {}
    return {
        "ok": True,
        "backend": "duckdb-stock",
        "apiBase": API_BASE,
        "database": bool(data.get("database")),
        "status": data.get("status"),
        "latencyMs": round((time.time() - started) * 1000),
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "DuckDbStockRange/1.0"

    def log_message(self, fmt, *args):  # keep the console readable
        sys.stderr.write("[range] " + (fmt % args) + "\n")

    def _send(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802 - http.server API
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        try:
            if parsed.path in ("/health", "/api/health"):
                try:
                    self._send(200, health())
                except DataSourceUnavailable as error:
                    self._send(503, {
                        "ok": False,
                        "backend": "duckdb-stock",
                        "apiBase": API_BASE,
                        "message": str(error),
                    })
                return
            if parsed.path in ("/api/zdfb", "/zdfb"):
                raw_date = (query.get("date") or [""])[0].strip()
                raw_offset = (query.get("offset") or [""])[0].strip()
                if raw_date and raw_offset:
                    raise BackendError("date 与 offset 只能给一个")
                target_day = parse_day(raw_date.replace("-", ""), "date") if raw_date else None
                offset = None
                if raw_offset:
                    if not raw_offset.isdigit() or int(raw_offset) < 1:
                        raise BackendError("offset must be a positive integer")
                    offset = int(raw_offset)
                payload = cached_zdfb(resolve_target_day(target_day, offset))
                self._send(200, {"success": True, **payload})
                return
            if parsed.path in ("/api/zttj", "/zttj"):
                raw_date = (query.get("date") or [""])[0].strip()
                raw_offset = (query.get("offset") or [""])[0].strip()
                if raw_date and raw_offset:
                    raise BackendError("date 与 offset 只能给一个")
                target_day = parse_day(raw_date.replace("-", ""), "date") if raw_date else None
                offset = None
                if raw_offset:
                    if not raw_offset.isdigit() or int(raw_offset) < 1:
                        raise BackendError("offset must be a positive integer")
                    offset = int(raw_offset)
                payload = cached_zttj(target_day, offset)
                self._send(200, {"success": True, **payload})
                return
            if parsed.path in ("/api/range", "/range"):
                days_param = (query.get("days") or [""])[0].strip()
                offset_param = (query.get("offset") or [""])[0].strip()
                if days_param and offset_param:
                    raise BackendError("days 与 offset 只能给一个")
                if offset_param:
                    # 单日快照：往前数第 N 个交易日（含今天，今天算第 1 个）。
                    # start = end = 那一天，anchor 仍是它的前一交易日，所以
                    # changePct 就是这一天的涨跌幅，而不是 N 天的区间涨跌。
                    if not offset_param.isdigit():
                        raise BackendError("offset must be a positive integer")
                    wanted = int(offset_param)
                    if not 1 <= wanted <= MAX_TRADING_DAYS:
                        raise BackendError(
                            "offset must be an integer between 1 and " + str(MAX_TRADING_DAYS)
                        )
                    window_start, window_end = relative_window_bounds(wanted)
                    days = load_calendar(window_start, window_end)
                    if len(days) < wanted:
                        raise BackendError(
                            "not enough trading days in local history for offset " + str(wanted)
                        )
                    target = days[-wanted]
                    payload = cached_range(target, target)
                    self._send(200, {"success": True, **payload})
                    return
                if days_param:
                    # Relative window: the last N trading days, not the last N
                    # calendar days. Markdown reports use this so "近 20 日" never
                    # needs manual dates.
                    if not days_param.isdigit():
                        raise BackendError("days must be an integer between 1 and " + str(MAX_TRADING_DAYS))
                    wanted = int(days_param)
                    window_start, window_end = relative_window_bounds(wanted)
                    days = load_calendar(window_start, window_end)
                    start, end = pick_trading_window(days, wanted)
                else:
                    start = parse_day((query.get("start") or [""])[0], "start")
                    end = parse_day((query.get("end") or [""])[0], "end")
                if start > end:
                    raise BackendError("start must be on or before end")
                span = (datetime.strptime(str(end), "%Y%m%d") - datetime.strptime(str(start), "%Y%m%d")).days
                if span > MAX_SPAN_DAYS:
                    raise BackendError("range longer than " + str(MAX_SPAN_DAYS) + " days is not supported")
                payload = cached_range(start, end)
                self._send(200, {"success": True, **payload})
                return
            self._send(404, {"success": False, "message": "unknown path " + parsed.path})
        except DataSourceUnavailable as error:
            self._send(503, {"success": False, "message": str(error)})
        except BackendError as error:
            self._send(400, {"success": False, "message": str(error)})
        except Exception as error:  # pragma: no cover - defensive
            traceback.print_exc()
            self._send(503, {"success": False, "message": "range backend failed: " + str(error)})


def main():
    try:
        health()
    except BackendError as error:
        # Keep listening on purpose: the data service is often started a moment
        # later, and /health reports 503 until it answers. Dying here would make
        # the Next.js autostart spawn a process that immediately exits.
        sys.stderr.write("[range] DuckDb-Stock unavailable: " + str(error) + "\n")
        sys.stderr.write("[range] start it (G:\\DuckDb-Stock, app serve) and retry.\n")
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    sys.stdout.write(
        "[range] DuckDb-Stock range backend listening on http://" + HOST + ":" + str(PORT) + "\n"
    )
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
