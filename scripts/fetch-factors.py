"""Fetch the free macro/crypto factors used in Stage 5."""
import json, urllib.request, time, csv, io

UA = {"User-Agent": "Mozilla/5.0"}
out = {}

def yahoo(sym, rng="5y"):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(sym)}?interval=1d&range={rng}"
    d = json.load(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=40))
    r = d["chart"]["result"][0]
    ts, q = r["timestamp"], r["indicators"]["quote"][0]
    rows = []
    for i, t in enumerate(ts):
        c = q["close"][i]
        if c is None:
            continue
        rows.append({"time": int(t), "close": float(c)})
    return rows

import urllib.parse
for sym, key in [("DX-Y.NYB", "DXY"), ("^TNX", "US10Y"), ("GC=F", "GOLD"), ("BTC-USD", "BTC")]:
    try:
        out[key] = yahoo(sym)
        print(key, len(out[key]))
    except Exception as e:
        print(key, "ERR", str(e)[:60])

# FRED 10-year real yield
try:
    url = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DFII10"
    raw = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=40).read().decode()
    rows = []
    for rec in csv.DictReader(io.StringIO(raw)):
        v = rec.get("DFII10", "")
        if v in ("", "."):
            continue
        rows.append({"date": rec["DATE"], "close": float(v)})
    out["REAL10"] = rows
    print("REAL10", len(rows), rows[0], rows[-1])
except Exception as e:
    print("REAL10 ERR", str(e)[:80])

# Bybit funding history for BTCUSDT (8h funding, paginated)
try:
    funding = []
    cursor = None
    for _ in range(14):
        url = "https://api.bybit.com/v5/market/funding/history?category=linear&symbol=BTCUSDT&limit=200"
        if cursor:
            url += f"&endTime={cursor}"
        d = json.load(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=40))
        lst = d["result"]["list"]
        if not lst:
            break
        funding.extend({"time": int(x["fundingRateTimestamp"]) // 1000, "rate": float(x["fundingRate"])} for x in lst)
        cursor = min(int(x["fundingRateTimestamp"]) for x in lst) - 1
        if len(lst) < 200:
            break
        time.sleep(0.2)
    funding.sort(key=lambda x: x["time"])
    out["FUNDING"] = funding
    print("FUNDING", len(funding), funding[0] if funding else None, funding[-1] if funding else None)
except Exception as e:
    print("FUNDING ERR", str(e)[:100])

json.dump(out, open("data/factors.json", "w"))
print("saved", list(out.keys()))
