"""Renders the paper figures (PNG) from the CSV files written by `npm run eval`.

Usage: python eval/plot_figures.py <output_dir>
"""
import csv
import os
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import matplotlib.ticker  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
RESULTS = os.path.join(HERE, "results")
OUT = sys.argv[1] if len(sys.argv) > 1 else RESULTS
os.makedirs(OUT, exist_ok=True)

ODFS_COLOR = "#e8692f"
ODFS_MATCHED_COLOR = "#8f3a10"
DANY_RAMP = ["#c6dcf5", "#9fc4ee", "#6ea6e6", "#3d88dc", "#2a6cc0", "#1d4f93", "#123366"]
TX_CAP = 16_777_216

plt.rcParams.update({
    "font.size": 12,
    "axes.edgecolor": "#bbbbb0",
    "axes.grid": True,
    "grid.color": "#e2e2dc",
    "axes.axisbelow": True,
})


def read(name):
    with open(os.path.join(RESULTS, name), newline="") as f:
        return list(csv.DictReader(f))


def comparison(kind, fname):
    rows = read(f"sweep-comparison-{kind}.csv")
    series = {}
    for r in rows:
        series.setdefault(r["series"], []).append((int(r["round"]), int(r["cumulativeGas"])))
    fig, ax = plt.subplots(figsize=(10.2, 5.0))
    labels = list(series.keys())
    dany = [l for l in labels if l.startswith("Dany")]
    for idx, l in enumerate(dany):
        xs, ys = zip(*series[l])
        nice = l.replace("Dany (", "Dany, ").rstrip(")").replace("Dany, no disputes", "Dany (no disputes)")
        ax.plot(xs, ys, color=DANY_RAMP[idx % len(DANY_RAMP)], lw=2.2, label=nice)
    xs, ys = zip(*series["OFDS"])
    ax.plot(xs, ys, color=ODFS_COLOR, lw=3.0, label="ODFS (no faults)" if kind == "crash" else "ODFS (any grief rate)")
    if kind == "crash":
        xs, ys = zip(*series["OFDS (1 crash / window)"])
        ax.plot(xs, ys, color=ODFS_MATCHED_COLOR, lw=2.2, ls="--", label="ODFS, 1 crash / window (matched)")
    ax.set_yscale("symlog", linthresh=1e5)
    ax.set_xlim(1, 100)
    ax.set_ylim(bottom=0)
    ax.set_xlabel("Run")
    ax.set_ylabel("Cumulative gas used (symlog scale)")
    handles, lbls = ax.get_legend_handles_labels()
    order = [i for i, x in enumerate(lbls) if x.startswith("ODFS")] + [i for i, x in enumerate(lbls) if not x.startswith("ODFS")]
    ax.legend([handles[i] for i in order], [lbls[i] for i in order], loc="center left", bbox_to_anchor=(1.01, 0.5), frameon=False)
    fig.tight_layout()
    fig.savefig(os.path.join(OUT, fname), dpi=250)
    plt.close(fig)


def viewsize():
    rows = read("sweep-viewsize.csv")
    fig, ax = plt.subplots(figsize=(8.5, 4.6))
    for proto, color, label in [("OFDS", ODFS_COLOR, "ODFS"), ("Dany", DANY_RAMP[4], "Dany (no disputes)")]:
        pts = [(int(r["viewSize"]), int(r["totalGasUsed"])) for r in rows if r["protocol"] == proto and not r["error"]]
        fails = [int(r["viewSize"]) for r in rows if r["protocol"] == proto and r["error"]]
        xs, ys = zip(*pts)
        ax.plot(xs, ys, marker="o", color=color, lw=2.2, label=label)
        for fx in fails:
            ax.axvline(fx, color=color, ls=":", lw=1.5)
            ax.annotate(f"{label}: tx > $2^{{24}}$ gas", (fx, 1.2e5), rotation=90, color=color, fontsize=10, ha="right", va="bottom")
    ax.set_yscale("log")
    ax.set_xlabel("Messages per run (view size)")
    ax.set_ylabel("Total gas used ($n=4$, $t=5$)")
    ax.legend(frameon=False)
    fig.tight_layout()
    fig.savefig(os.path.join(OUT, "sweep-viewsize.png"), dpi=250)
    plt.close(fig)


def capacity():
    rows = read("sweep-dispute-capacity.csv")
    fig, ax = plt.subplots(figsize=(8.5, 4.8))

    def sel(proto, kind, n):
        return [r for r in rows if r["protocol"] == proto and r["disputeKind"] == kind and int(r["numParticipants"]) == n]

    series = [
        ("Dany, first dispute contribution, $n=5$", sel("Dany", "crash", 5), "maxTxGas", DANY_RAMP[3], "-", "o"),
        ("Dany, first dispute contribution, $n=10$", sel("Dany", "crash", 10), "maxTxGas", DANY_RAMP[6], "--", "s"),
        ("Dany, resolve, $n=5$", sel("Dany", "crash", 5), "gas_resolve", "#2e8b57", "-", "^"),
        ("ODFS, first submitView, $n=5$", sel("OFDS", "crash", 5), "maxTxGas", ODFS_COLOR, ":", "D"),
    ]
    for label, rs, field, color, ls, mk in series:
        pts = [(int(r["viewSize"]), int(r[field])) for r in rs if not r["error"]]
        xs, ys = zip(*pts)
        ax.plot(xs, ys, color=color, ls=ls, marker=mk, lw=2, ms=5, label=label)
    fails = sorted({int(r["viewSize"]) for r in rows if r["error"]})
    if fails:
        ax.axvspan(fails[0], max(fails) + 10, color="#c0392b", alpha=0.08, lw=0)
        ax.text(fails[0] + 6, TX_CAP * 0.80, "infeasible:\nlargest transaction\nexceeds $2^{24}$ gas", color="#c0392b", fontsize=10)
    ax.axhline(TX_CAP, color="#c0392b", lw=1.5)
    ax.text(5, TX_CAP * 1.02, "per-transaction cap $2^{24}=16{,}777{,}216$ gas (EIP-7825)", color="#c0392b", fontsize=10, va="bottom")
    ax.set_xlim(0, max(fails) + 10 if fails else None)
    ax.set_ylim(0, TX_CAP * 1.12)
    ax.yaxis.set_major_locator(matplotlib.ticker.MultipleLocator(4e6))
    ax.yaxis.set_major_formatter(matplotlib.ticker.FuncFormatter(lambda v, _: f"{v / 1e6:.0f}M"))
    ax.set_xlabel("Messages per run (view size)")
    ax.set_ylabel("Gas of a single transaction")
    ax.legend(frameon=True, framealpha=0.95, edgecolor="#dddddd", fontsize=9.5, loc="lower right")
    fig.tight_layout()
    fig.savefig(os.path.join(OUT, "sweep-dispute-capacity.png"), dpi=250)
    plt.close(fig)


comparison("grief", "sweep-comparison-grief.png")
comparison("crash", "sweep-comparison-crash.png")
viewsize()
capacity()
print("figures written to", OUT)
