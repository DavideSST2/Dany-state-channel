/**
 * Minimal, dependency-free SVG line-chart renderer for the gas evaluation suite. Not a general
 * charting library -- just enough to plot "total gas used vs. swept parameter, one line per
 * protocol" as a standalone .svg file that opens in any browser or image viewer.
 *
 * Palette and mark specs follow the dataviz skill's reference palette: categorical slot 1 (blue,
 * #2a78d6) and slot 2 (orange, #eb6834), validated for this pair (worst-case CVD deltaE 24.7,
 * normal-vision deltaE 33.6 -- both clear of every floor). Color always encodes protocol identity;
 * where a sweep has a second dimension (crash vs. grief), that rides on line style (solid/dashed)
 * instead of a third hue.
 */

export interface ChartPoint {
  x: number;
  y: number | null; // null = no data (e.g. the run exceeded the block gas limit)
}

export interface ChartSeries {
  label: string;
  color: string;
  dash?: string; // SVG stroke-dasharray, e.g. "7,5"; omit for a solid line
  points: ChartPoint[];
}

export interface ChartSpec {
  title: string;
  xLabel: string;
  yLabel: string;
  series: ChartSeries[];
  xTickFormat?: (x: number) => string;
  /** Explicit tick positions. Defaults to one tick per unique x value, which only reads well for
   *  a handful of points (a parameter sweep); a dense series (e.g. one point per round over 100
   *  rounds) should pass an explicit, sparse list instead. */
  xTicks?: number[];
  /** "log" when series span multiple orders of magnitude (a linear axis would flatten the small
   *  ones to invisible). Zero-valued points are clamped to one decade below the smallest positive
   *  value across all series for plotting -- log(0) is undefined, and this reads as "negligible,
   *  off the bottom of the chart" rather than being silently dropped. Default "linear". */
  yScale?: "linear" | "log";
}

const COLORS = {
  surface: "#fcfcfb",
  primaryInk: "#0b0b0b",
  secondaryInk: "#52514e",
  mutedInk: "#898781",
  gridline: "#e1e0d9",
  axis: "#c3c2b7",
};

const WIDTH = 880;
const BASE_HEIGHT = 520;
const MARGIN_TOP = 64;
const MARGIN_RIGHT = 36;
const MARGIN_LEFT = 92;
const BASE_MARGIN_BOTTOM = 96; // enough for one legend row
const LEGEND_ROW_HEIGHT = 22;
const PLOT_W = WIDTH - MARGIN_LEFT - MARGIN_RIGHT;

function legendItemWidth(label: string): number {
  return 28 + 28 + label.length * 6.5; // swatch (22px + 6 gap) + text-to-next-item padding + estimated text width
}

/** Wraps legend entries onto rows that fit within `availableWidth`, one row minimum. */
function layoutLegend(series: ChartSeries[], availableWidth: number): { series: ChartSeries; row: number }[] {
  const placed: { series: ChartSeries; row: number }[] = [];
  let row = 0;
  let rowWidth = 0;
  for (const s of series) {
    const w = legendItemWidth(s.label);
    if (rowWidth > 0 && rowWidth + w > availableWidth) {
      row++;
      rowWidth = 0;
    }
    placed.push({ series: s, row });
    rowWidth += w;
  }
  return placed;
}

function formatGas(n: number): string {
  if (n === 0) return "0";
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(abs >= 10_000 ? 0 : 1)}K`;
  return String(n);
}

/** Picks a "nice" (1/2/5 x 10^n) step so axis ticks land on round numbers. */
function niceStep(roughStep: number): number {
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const residual = roughStep / magnitude;
  const step = residual >= 5 ? 10 : residual >= 2 ? 5 : residual >= 1 ? 2 : 1;
  return step * magnitude;
}

function niceTicks(max: number, targetCount = 5): number[] {
  if (max <= 0) return [0];
  const step = niceStep(max / targetCount);
  // The top tick must be >= max (Math.ceil, not a "stop once past max" loop bound) -- otherwise
  // the last tick can land below the actual max data value whenever max sits between two
  // multiples of a coarse step, silently clipping the highest points above the plot area.
  const topTick = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= topTick + step * 0.001; v += step) ticks.push(Math.round(v));
  return ticks;
}

/** Like niceTicks, but for an arbitrary [min, max] range (e.g. round 1..100) rather than [0, max];
 *  always includes both endpoints so the domain's actual start/end are labeled. */
function niceTicksInRange(min: number, max: number, targetCount = 6): number[] {
  if (max <= min) return [min];
  const step = niceStep((max - min) / targetCount);
  const start = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 0.001; v += step) ticks.push(Math.round(v));
  if (ticks.length === 0 || ticks[0] !== min) ticks.unshift(min);
  if (ticks[ticks.length - 1] !== max) ticks.push(max);
  return ticks;
}

/** One tick per power of ten from floor to (at least) max, e.g. [1e4, 1e5, 1e6, 1e7, 1e8]. */
function logTicks(floor: number, max: number): number[] {
  const ticks: number[] = [];
  const startExp = Math.round(Math.log10(floor));
  const endExp = Math.max(startExp, Math.ceil(Math.log10(max)));
  for (let e = startExp; e <= endExp; e++) ticks.push(Math.pow(10, e));
  return ticks;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function renderLineChartSVG(spec: ChartSpec): string {
  const legendPlacement = layoutLegend(spec.series, PLOT_W);
  const legendRows = spec.series.length >= 2 ? Math.max(...legendPlacement.map((p) => p.row)) + 1 : 0;
  const extraLegendHeight = Math.max(0, legendRows - 1) * LEGEND_ROW_HEIGHT;
  const HEIGHT = BASE_HEIGHT + extraLegendHeight;
  const MARGIN = { top: MARGIN_TOP, right: MARGIN_RIGHT, bottom: BASE_MARGIN_BOTTOM + extraLegendHeight, left: MARGIN_LEFT };
  const PLOT_H = HEIGHT - MARGIN.top - MARGIN.bottom;

  const allX = spec.series.flatMap((s) => s.points.map((p) => p.x));
  const allY = spec.series.flatMap((s) => s.points.map((p) => p.y).filter((y): y is number => y !== null));
  const xMin = Math.min(...allX);
  const xMax = Math.max(...allX);
  const yMax = Math.max(1, ...allY);
  const isLog = spec.yScale === "log";

  const positiveY = allY.filter((y) => y > 0);
  // One decade below the smallest real value in the data -- zero-valued points clamp here, which
  // reads as "negligible" (hugging the axis floor) rather than being mathematically undefined.
  const logFloor = positiveY.length > 0 ? Math.pow(10, Math.floor(Math.log10(Math.min(...positiveY))) - 1) : 1;

  const yTicks = isLog ? logTicks(logFloor, yMax) : niceTicks(yMax);
  const yAxisMax = yTicks[yTicks.length - 1];
  const yAxisMin = isLog ? yTicks[0] : 0;
  const logRange = Math.max(0.0001, Math.log10(yAxisMax) - Math.log10(yAxisMin));

  const xOf = (x: number): number => (xMax === xMin ? PLOT_W / 2 : ((x - xMin) / (xMax - xMin)) * PLOT_W);
  const yOf = (y: number): number =>
    isLog
      ? PLOT_H - ((Math.log10(Math.max(y, yAxisMin)) - Math.log10(yAxisMin)) / logRange) * PLOT_H
      : PLOT_H - (y / yAxisMax) * PLOT_H;
  const xTickFormat = spec.xTickFormat ?? ((x: number) => String(x));

  const uniqueX = Array.from(new Set(allX)).sort((a, b) => a - b);
  const xTickValues = spec.xTicks ?? (uniqueX.length > 12 ? niceTicksInRange(xMin, xMax, 6) : uniqueX);

  const parts: string[] = [];
  parts.push(
    `<svg viewBox="0 0 ${WIDTH} ${HEIGHT}" xmlns="http://www.w3.org/2000/svg" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif">`
  );
  parts.push(`<rect width="${WIDTH}" height="${HEIGHT}" fill="${COLORS.surface}"/>`);
  parts.push(
    `<text x="${WIDTH / 2}" y="32" text-anchor="middle" font-size="18" font-weight="600" fill="${COLORS.primaryInk}">${esc(
      spec.title
    )}</text>`
  );

  parts.push(`<g transform="translate(${MARGIN.left},${MARGIN.top})">`);

  // gridlines + y-axis ticks (hairline, solid, recessive)
  for (const t of yTicks) {
    const y = yOf(t);
    parts.push(`<line x1="0" y1="${y}" x2="${PLOT_W}" y2="${y}" stroke="${COLORS.gridline}" stroke-width="1"/>`);
    parts.push(
      `<text x="-10" y="${y + 4}" text-anchor="end" font-size="12" fill="${COLORS.mutedInk}" font-variant-numeric="tabular-nums">${formatGas(
        t
      )}</text>`
    );
  }

  // x-axis baseline + ticks. On a true linear scale, closely-spaced values (e.g. a sweep running
  // 0,1,2,5,10...) can crowd their labels together; always draw the tick mark, but skip a label
  // that would land too close to the last one drawn rather than let them overlap.
  parts.push(`<line x1="0" y1="${PLOT_H}" x2="${PLOT_W}" y2="${PLOT_H}" stroke="${COLORS.axis}" stroke-width="1"/>`);
  const MIN_LABEL_SPACING = 26;
  let lastLabelPx = -Infinity;
  for (const x of xTickValues) {
    const px = xOf(x);
    parts.push(`<line x1="${px}" y1="${PLOT_H}" x2="${px}" y2="${PLOT_H + 5}" stroke="${COLORS.axis}" stroke-width="1"/>`);
    const isLast = x === xTickValues[xTickValues.length - 1];
    if (px - lastLabelPx >= MIN_LABEL_SPACING || isLast) {
      parts.push(
        `<text x="${px}" y="${PLOT_H + 20}" text-anchor="middle" font-size="12" fill="${COLORS.mutedInk}">${esc(
          xTickFormat(x)
        )}</text>`
      );
      lastLabelPx = px;
    }
  }

  // axis labels
  parts.push(
    `<text x="${PLOT_W / 2}" y="${PLOT_H + 52}" text-anchor="middle" font-size="13" fill="${COLORS.secondaryInk}">${esc(
      spec.xLabel
    )}</text>`
  );
  parts.push(
    `<text x="${-PLOT_H / 2}" y="${-68}" transform="rotate(-90)" text-anchor="middle" font-size="13" fill="${
      COLORS.secondaryInk
    }">${esc(spec.yLabel)}</text>`
  );

  // series lines + markers + gap annotations for missing points; end labels are collected and
  // placed in a separate pass below so colliding labels (near-identical end values) can be
  // resolved against each other instead of overlapping.
  const endLabels: { px: number; py: number; text: string; color: string }[] = [];
  for (const series of spec.series) {
    const sorted = [...series.points].sort((a, b) => a.x - b.x);
    let path = "";
    let drawing = false;
    for (const p of sorted) {
      if (p.y === null) {
        drawing = false;
        continue;
      }
      const px = xOf(p.x);
      const py = yOf(p.y);
      path += drawing ? ` L ${px} ${py}` : `M ${px} ${py}`;
      drawing = true;
    }
    if (path) {
      const dashAttr = series.dash ? ` stroke-dasharray="${series.dash}"` : "";
      parts.push(`<path d="${path}" fill="none" stroke="${series.color}" stroke-width="2"${dashAttr} stroke-linejoin="round" stroke-linecap="round"/>`);
    }

    // A marker per point reads as data on a handful of points but as visual noise past a few
    // dozen (e.g. one point per round over 100 rounds) -- the line shape carries the trend there,
    // so drop per-point markers once a series gets dense and keep only its end marker.
    if (sorted.length <= 30) {
      for (const p of sorted) {
        if (p.y === null) continue;
        const px = xOf(p.x);
        const py = yOf(p.y);
        parts.push(`<circle cx="${px}" cy="${py}" r="4" fill="${series.color}" stroke="${COLORS.surface}" stroke-width="2"/>`);
      }
    }

    const last = [...sorted].reverse().find((p) => p.y !== null);
    if (last && last.y !== null) {
      const px = xOf(last.x);
      const py = yOf(last.y);
      if (sorted.length > 30) {
        parts.push(`<circle cx="${px}" cy="${py}" r="4" fill="${series.color}" stroke="${COLORS.surface}" stroke-width="2"/>`);
      }
      endLabels.push({ px, py, text: formatGas(last.y), color: series.color });
    }

    // Annotate any missing point (e.g. exceeded the block gas limit): a dashed guide through the
    // full plot height, with the label near the top -- clear of both the crowded x-tick row below
    // and the series lines, which top out well below the y-axis max in practice -- and anchored
    // away from the plot edge so it can't run outside the chart.
    for (const p of sorted) {
      if (p.y !== null) continue;
      const px = xOf(p.x);
      const nearRight = px > PLOT_W - 60;
      const nearLeft = px < 60;
      const anchor = nearRight ? "end" : nearLeft ? "start" : "middle";
      const labelX = nearRight ? px - 4 : nearLeft ? px + 4 : px;
      parts.push(`<line x1="${px}" y1="0" x2="${px}" y2="${PLOT_H}" stroke="${COLORS.mutedInk}" stroke-width="1" stroke-dasharray="2,3"/>`);
      parts.push(
        `<text x="${labelX}" y="16" text-anchor="${anchor}" font-size="10" fill="${COLORS.mutedInk}">gas limit exceeded</text>`
      );
    }
  }

  // Place end labels, resolving collisions instead of stacking them illegibly: cluster labels
  // that land at nearly the same x (the common case -- most series run the full x range and so
  // share a right edge), sort each cluster by value, and enforce a minimum vertical gap between
  // neighbors, nudging down as needed rather than letting near-identical values overlap.
  const MIN_LABEL_GAP = 13;
  const byCluster = new Map<number, typeof endLabels>();
  for (const label of endLabels) {
    const clusterKey = Math.round(label.px / 30) * 30;
    if (!byCluster.has(clusterKey)) byCluster.set(clusterKey, []);
    byCluster.get(clusterKey)!.push(label);
  }
  for (const cluster of byCluster.values()) {
    cluster.sort((a, b) => a.py - b.py);
    for (let i = 1; i < cluster.length; i++) {
      const minY = cluster[i - 1].py + MIN_LABEL_GAP;
      if (cluster[i].py < minY) cluster[i].py = minY;
    }
  }
  for (const { px, py, text, color } of endLabels) {
    // A colored key-dot rides beside each label rather than coloring the text itself (text stays
    // in the ink palette) -- needed once a label has been nudged and may no longer sit right next
    // to its own point.
    const nearTop = py < 16;
    const nearRight = px > PLOT_W - 46;
    const anchor = nearRight ? "end" : "start";
    const dotX = nearRight ? px - 6 : px + 6;
    const textX = nearRight ? px - 16 : px + 16;
    const labelY = nearTop ? py + 16 : py - 8;
    parts.push(
      `<circle cx="${dotX}" cy="${labelY - 3}" r="3" fill="${color}"/>` +
        `<text x="${textX}" y="${labelY}" text-anchor="${anchor}" font-size="11" fill="${
          COLORS.secondaryInk
        }" font-variant-numeric="tabular-nums">${text}</text>`
    );
  }

  parts.push(`</g>`);

  // Legend (always present for >= 2 series), wrapped onto as many rows as needed -- computed by
  // layoutLegend up front, since HEIGHT/MARGIN.bottom above already reserved room for it. The
  // last row always sits at the same fixed distance from the bottom regardless of row count.
  let currentRow = -1;
  let legendX = MARGIN.left;
  for (const { series, row } of legendPlacement) {
    if (row !== currentRow) {
      currentRow = row;
      legendX = MARGIN.left;
    }
    const legendY = HEIGHT - 24 - (legendRows - 1 - row) * LEGEND_ROW_HEIGHT;
    parts.push(
      `<line x1="${legendX}" y1="${legendY}" x2="${legendX + 22}" y2="${legendY}" stroke="${series.color}" stroke-width="2"${
        series.dash ? ` stroke-dasharray="${series.dash}"` : ""
      } stroke-linecap="round"/>`
    );
    parts.push(
      `<text x="${legendX + 28}" y="${legendY + 4}" font-size="12" fill="${COLORS.secondaryInk}">${esc(series.label)}</text>`
    );
    legendX += legendItemWidth(series.label);
  }

  parts.push(`</svg>`);
  return parts.join("\n");
}
