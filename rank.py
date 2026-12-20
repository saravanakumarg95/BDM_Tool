import pandas as pd

def rank_outlets(o, b, v, town):
    """Score = typical monthly value x (1 + recent drop) x visit gap."""
    months = sorted(b["Month"].unique())
    p = b.pivot_table(index="Outlet Code", columns="Month", values="Value", aggfunc="sum")
    p = p.reindex(index=o.loc[o["Town"] == town, "Outlet Code"], columns=months).fillna(0)
    avg = p.mean(axis=1)
    now, prev = p[months[-1]], p[months[-2]]
    drop = ((avg - now) / avg.where(avg > 0)).clip(0, 1).fillna(0)
    today = v["Date"].max()
    gap = (today - v.groupby("Outlet Code")["Date"].max()).dt.days.reindex(p.index).fillna(90)
    score = avg * (1 + drop) * (0.5 + gap.clip(0, 30) / 30)
    out = pd.DataFrame({"avg": avg, "now": now, "prev": prev, "drop": drop, "gap": gap, "score": score})
    return out[out["avg"] > 0].sort_values("score", ascending=False), p

def rupees(value):
    """Indian grouping, as in the app: 3868333 -> ₹38,68,333."""
    digits = f"{abs(round(value)):d}"
    head, tail = digits[:-3], digits[-3:]
    groups = []
    while len(head) > 2:
        groups.insert(0, head[-2:])
        head = head[:-2]
    if head:
        groups.insert(0, head)
    return ("-" if value < 0 else "") + "₹" + ",".join(groups + [tail])

def reason(r):
    parts = [f"averages {rupees(r['avg'])} a month"]
    if r["now"] == 0:
        parts.append("nothing billed in the latest month")
    elif r["drop"] > 0.2:
        parts.append(f"latest month {r['drop']:.0%} below average")
    parts.append(f"last visit {r['gap']:.0f} days before data ends")
    return "; ".join(parts).capitalize()
