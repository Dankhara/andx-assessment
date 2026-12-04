#!/usr/bin/env python3
"""Per-endpoint / per-phase breakdown of a raw k6 JSON output file (stdlib only).
Usage: python3 -I load/analyze.py evidence/load/<run>.json"""
import json, sys, collections, math, gzip

def pct(xs, p):
    if not xs: return None
    xs = sorted(xs); k = max(0, math.ceil(p / 100 * len(xs)) - 1)
    return round(xs[k], 2)

dur = collections.defaultdict(list); status = collections.defaultdict(collections.Counter)
correct = collections.defaultdict(lambda: [0, 0]); dropped = 0; t_first = t_last = None
opener = gzip.open if sys.argv[1].endswith(".gz") else open
for line in opener(sys.argv[1], "rt"):
    o = json.loads(line)
    if o.get("type") != "Point": continue
    m, d = o["metric"], o["data"]; tags = d.get("tags", {})
    key = (tags.get("phase", "-"), tags.get("endpoint", "-"))
    if m == "http_req_duration":
        dur[key].append(d["value"]); status[key][tags.get("status")] += 1
        t = d["time"]; t_first = t_first or t; t_last = t
    elif m == "semantic_correctness":
        correct[key][0] += int(d["value"]); correct[key][1] += 1
    elif m == "dropped_iterations":
        dropped += d["value"]
rows = []
for key in sorted(dur):
    xs = dur[key]
    rows.append({"phase": key[0], "endpoint": key[1], "requests": len(xs), "status": dict(status[key]),
                 "p50_ms": pct(xs, 50), "p95_ms": pct(xs, 95), "p99_ms": pct(xs, 99), "max_ms": round(max(xs), 2),
                 "semantic_ok": f"{correct[key][0]}/{correct[key][1]}"})
print(json.dumps({"file": sys.argv[1], "first": t_first, "last": t_last, "dropped_iterations": dropped, "breakdown": rows}, indent=2))
