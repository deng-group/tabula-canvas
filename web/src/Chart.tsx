/**
 * A chart card's output, drawn here with Observable Plot (SVG) from the data the script printed. Series of different kinds (scatter, line, bar) share one pair of axes; reference lines may be vertical, horizontal or sloped (`y = slope x + intercept`, the parity diagonal). Axis labels and legend entries render `$...$` as LaTeX. Reference lines that name a page variable (`{"$var": "image"}`) follow it in the browser, so moving a slider never reruns the script.
 */
import * as Plot from "@observablehq/plot";
import katex from "katex";
import "katex/dist/katex.min.css";
import { useEffect, useRef, useState } from "react";
import { useValue } from "tldraw";
import { values } from "./model";

type Position = number | { $var: string };
type Kind = "line" | "scatter" | "bar";

export interface ChartSpec {
  kind: Kind;
  x?: { label?: string; min?: number; max?: number; data?: (number | string)[]; log?: boolean };
  y?: { label?: string; min?: number; max?: number; log?: boolean };
  series: {
    label?: string;
    kind?: Kind;
    data?: (number | null)[];
    points?: { x: number; y: number; ey?: number }[];
    lo?: (number | null)[];
    hi?: (number | null)[];
    color?: string;
    size?: number;
    width?: number;
    dash?: boolean;
    marker?: boolean;
    opacity?: number;
  }[];
  lines: { x?: Position; y?: Position; slope?: number; intercept?: number; label?: string; dash?: boolean; color?: string }[];
  legend?: "bottom" | "top" | "none";
  font?: number;
  grid?: boolean;
  equal?: boolean;
}

/** Achromatic ink for axes and text, a restrained palette for the data. */
const PALETTE = ["#2f5d8a", "#c2652a", "#3d8b5a", "#8a4f9e", "#9a7b2f", "#4f8a8b", "#b0475f", "#5b5b66"];
const INK = "#16161a";
const MUTED = "#5c5c66";
const FONT_FAMILY = 'Arial, Helvetica, "Liberation Sans", sans-serif';
const FONT_SIZE = 11;
const MARKER_RADIUS = 2;
const LINE_WIDTH = 1.25;

function TeX({ text }: { text: string }) {
  if (!text.includes("$")) return <>{text}</>;
  const parts = text.split(/(\$[^$]+\$)/);
  const html: string[] = [];
  for (const part of parts) {
    if (/^\$[^$]+\$$/.test(part)) html.push(katex.renderToString(part.slice(1, -1), { throwOnError: false }));
    else html.push(part.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!));
  }
  return <span dangerouslySetInnerHTML={{ __html: html.join("") }} />;
}

type Row = { x: number | string; y: number; lo?: number; hi?: number; series: string };

function rowsOf(series: ChartSpec["series"][number], name: string, xs: (number | string)[] | undefined): Row[] {
  const rows: Row[] = [];
  if (series.points) {
    for (const p of series.points) {
      const row: Row = { x: p.x, y: p.y, series: name };
      if (p.ey !== undefined) {
        row.lo = p.y - p.ey;
        row.hi = p.y + p.ey;
      }
      rows.push(row);
    }
    return rows;
  }
  const data = series.data ?? [];
  for (let i = 0; i < data.length; i++) {
    const y = data[i];
    if (y === null || y === undefined || xs?.[i] === undefined) continue;
    const row: Row = { x: xs[i], y, series: name };
    const lo = series.lo?.[i];
    const hi = series.hi?.[i];
    if (lo !== null && lo !== undefined && hi !== null && hi !== undefined) {
      row.lo = lo;
      row.hi = hi;
    }
    rows.push(row);
  }
  return rows;
}

/** Splits a line at its gaps (null values), so the line breaks there instead of bridging. */
function segmentsOf(series: ChartSpec["series"][number], xs: (number | string)[] | undefined): number[] {
  const z: number[] = [];
  let segment = 0;
  const data = series.data ?? [];
  for (let i = 0; i < data.length; i++) {
    if (data[i] === null || data[i] === undefined) segment += 1;
    else if (xs?.[i] !== undefined) z.push(segment);
  }
  return z;
}

const SVG = "http://www.w3.org/2000/svg";

/** Log-axis tick labels as plain decimals (0.01, 0.1, 1, 10, 1e+5 beyond), never SI prefixes such as "100m". */
function format(v: number): string {
  return Math.abs(v) >= 1e5 || (v !== 0 && Math.abs(v) < 1e-4) ? v.toExponential(0) : String(+v.toPrecision(6));
}

/** The line y = slope x + intercept across the whole frame, sampled so it stays straight on log axes too, clipped to the frame; drawn after the scales are set, so it never widens them. */
function slopedLine(slope: number, intercept: number, stroke: string, dasharray: string | undefined): Plot.RenderFunction {
  return (_index, scales, _values, dims) => {
    const x = scales.x!;
    const y = scales.y!;
    const [d0, d1] = scales.scales.x!.domain as number[];
    const log = scales.scales.x!.type === "log";
    const steps = 200;
    const points: string[] = [];
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const v = log ? d0 * Math.pow(d1 / d0, t) : d0 + (d1 - d0) * t;
      const py = y(slope * v + intercept);
      if (Number.isFinite(py)) points.push(`${x(v)},${py}`);
    }
    const group = document.createElementNS(SVG, "g");
    group.setAttribute("class", "chart-reference");
    const id = `clip-${Math.random().toString(36).slice(2)}`;
    const clip = document.createElementNS(SVG, "clipPath");
    clip.setAttribute("id", id);
    const rect = document.createElementNS(SVG, "rect");
    rect.setAttribute("x", String(dims.marginLeft));
    rect.setAttribute("y", String(dims.marginTop));
    rect.setAttribute("width", String(dims.width - dims.marginLeft - dims.marginRight));
    rect.setAttribute("height", String(dims.height - dims.marginTop - dims.marginBottom));
    clip.appendChild(rect);
    const polyline = document.createElementNS(SVG, "polyline");
    polyline.setAttribute("points", points.join(" "));
    polyline.setAttribute("fill", "none");
    polyline.setAttribute("stroke", stroke);
    polyline.setAttribute("stroke-width", "1");
    if (dasharray) polyline.setAttribute("stroke-dasharray", dasharray);
    polyline.setAttribute("clip-path", `url(#${id})`);
    group.append(clip, polyline);
    return group;
  };
}

function buildPlot(spec: ChartSpec, width: number, height: number, at: (p: Position | undefined) => number | undefined): SVGSVGElement | HTMLElement {
  const font = spec.font ?? FONT_SIZE;
  const xs = spec.x?.data;
  const categorical = spec.kind === "bar" || (xs !== undefined && xs.some((v) => typeof v === "string"));
  const marks: Plot.Markish[] = [];
  const bars: Row[] = [];
  let barColors: string[] = [];
  const names: string[] = [];
  for (let i = 0; i < spec.series.length; i++) {
    const s = spec.series[i];
    const name = s.label ?? `series ${i + 1}`;
    names.push(name);
    const color = s.color ?? PALETTE[i % PALETTE.length];
    const kind = s.kind ?? spec.kind;
    const rows = rowsOf(s, name, xs);
    const opacity = s.opacity ?? 1;
    if (kind === "bar") {
      for (const r of rows) bars.push(r);
      barColors.push(color);
      continue;
    }
    if (rows.some((r) => r.lo !== undefined) && kind === "line" && !s.points) {
      marks.push(Plot.areaY(rows.filter((r) => r.lo !== undefined), { x: "x", y1: "lo", y2: "hi", fill: color, fillOpacity: 0.15 }));
    }
    if (kind === "line") {
      const z = s.points ? undefined : segmentsOf(s, xs);
      marks.push(Plot.line(rows, { x: "x", y: "y", z: z ? (_: Row, j: number) => z[j] : undefined, stroke: color, strokeWidth: s.width ?? LINE_WIDTH, strokeDasharray: s.dash ? "4 3" : undefined, strokeOpacity: opacity }));
      const showMarker = s.marker ?? rows.length <= 60;
      if (showMarker) marks.push(Plot.dot(rows, { x: "x", y: "y", r: s.size ?? MARKER_RADIUS, fill: "white", stroke: color, strokeWidth: 1, title: (r: Row) => `${name}\n${r.x}, ${r.y}` }));
    } else {
      if (rows.some((r) => r.lo !== undefined)) marks.push(Plot.ruleX(rows.filter((r) => r.lo !== undefined), { x: "x", y1: "lo", y2: "hi", stroke: color, strokeWidth: 0.8, marker: "tick", strokeOpacity: opacity }));
      marks.push(Plot.dot(rows, { x: "x", y: "y", r: s.size ?? MARKER_RADIUS, fill: color, fillOpacity: s.opacity ?? 0.85, stroke: "none", title: (r: Row) => `${name}\n${r.x}, ${r.y}` }));
    }
  }
  if (bars.length) {
    const barNames = [...new Set(bars.map((b) => b.series))];
    barColors = barColors.slice(0, barNames.length);
    const grouped = barNames.length > 1;
    marks.unshift(
      Plot.barY(bars, grouped ? { fx: "x", x: "series", y: "y", fill: "series", title: (b: Row) => `${b.series}\n${b.x}: ${b.y}` } : { x: "x", y: "y", fill: barColors[0], title: (b: Row) => `${b.x}: ${b.y}` }),
      Plot.ruleY([0], { stroke: INK, strokeWidth: 0.8 }),
    );
    if (bars.some((b) => b.lo !== undefined)) marks.push(Plot.ruleX(bars.filter((b) => b.lo !== undefined), { ...(grouped ? { fx: "x", x: "series" } : { x: "x" }), y1: "lo", y2: "hi", stroke: INK, strokeWidth: 0.8, marker: "tick" }));
  }

  const dash = (line: ChartSpec["lines"][number]) => (line.dash ? "4 3" : undefined);
  for (const line of spec.lines) {
    const x = at(line.x);
    const y = at(line.y);
    const stroke = line.color ?? INK;
    if (line.slope !== undefined) {
      marks.push(slopedLine(line.slope, line.intercept ?? 0, stroke, dash(line)));
    } else if (x !== undefined) {
      marks.push(Plot.ruleX([x], { stroke, strokeWidth: 1, strokeDasharray: dash(line), className: "chart-reference" }));
      if (line.label) marks.push(Plot.text([x], { x: (v: number) => v, frameAnchor: "top", dx: 3, textAnchor: "start", text: () => line.label!, fill: MUTED }));
    } else if (y !== undefined) {
      marks.push(Plot.ruleY([y], { stroke, strokeWidth: 1, strokeDasharray: dash(line), className: "chart-reference" }));
      if (line.label) marks.push(Plot.text([y], { y: (v: number) => v, frameAnchor: "right", dy: -6, textAnchor: "end", text: () => line.label!, fill: MUTED }));
    }
  }

  const domain = (axis: { min?: number; max?: number } | undefined) => (axis?.min !== undefined && axis?.max !== undefined ? [axis.min, axis.max] : undefined);
  const xAxis = spec.x;
  const yAxis = spec.y;
  let xDomain: (number | string)[] | undefined = categorical ? xs : domain(xAxis);
  let yDomain: (number | string)[] | undefined = domain(yAxis);
  let plotWidth = width;
  if (spec.equal) {
    const all: number[] = [];
    for (const s of spec.series) for (const p of s.points ?? []) all.push(p.x, p.y);
    const shared = xDomain ?? yDomain ?? [Math.min(...all), Math.max(...all)];
    xDomain = shared;
    yDomain = shared;
    plotWidth = Math.min(width, height + 20);
  }
  const barNames = [...new Set(bars.map((b) => b.series))];
  const grouped = barNames.length > 1;
  const logTicks = (v: number) => format(v);
  return Plot.plot({
    width: plotWidth,
    height,
    marginTop: 8,
    marginRight: 12,
    style: { fontFamily: FONT_FAMILY, fontSize: `${font}px`, color: INK, background: "transparent", overflow: "visible" },
    grid: spec.grid ?? false,
    x: grouped ? { axis: null, padding: 0.1, domain: barNames } : {
      label: null,
      type: categorical ? "band" : xAxis?.log ? "log" : "linear",
      domain: xDomain as never,
      padding: categorical ? 0.2 : undefined,
      clamp: false,
      nice: xDomain === undefined && !categorical && !xAxis?.log,
      tickSize: 3,
      line: true,
      tickFormat: xAxis?.log ? logTicks : undefined,
    },
    fx: grouped ? { label: null, domain: xs as never, padding: 0.2 } : undefined,
    y: { label: null, type: yAxis?.log ? "log" : "linear", domain: yDomain as never, nice: yDomain === undefined && !yAxis?.log, tickSize: 3, line: !bars.length, zero: bars.length > 0 && !yAxis?.log, tickFormat: yAxis?.log ? logTicks : undefined },
    color: grouped ? { domain: barNames, range: barColors } : undefined,
    marks,
  });
}

export function ChartView({ spec, page }: { spec: ChartSpec; page: string }) {
  const held = useValue("chart values", () => values.get()[page] ?? {}, [page]);
  const frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const el = frame.current;
    if (!el || !size || size.w < 40 || size.h < 40) return;
    const at = (position: Position | undefined): number | undefined => {
      if (position === undefined) return undefined;
      if (typeof position === "number") return position;
      const value = held[position.$var];
      return typeof value === "number" ? value : undefined;
    };
    let drawn: Element;
    try {
      drawn = buildPlot(spec, size.w, size.h, at);
    } catch (error) {
      const message = document.createElement("div");
      message.className = "card-error";
      message.textContent = `chart: ${(error as Error).message}`;
      drawn = message;
    }
    el.replaceChildren(drawn);
  }, [spec, size, held]);

  const font = spec.font ?? FONT_SIZE;
  const legend = spec.legend ?? (spec.series.length > 1 ? "bottom" : "none");
  const entries = spec.series.map((s, i) => {
    const kind = s.kind ?? spec.kind;
    const color = s.color ?? PALETTE[i % PALETTE.length];
    const swatch = kind === "line"
      ? <svg width="16" height="8"><line x1="0" y1="4" x2="16" y2="4" stroke={color} strokeWidth={s.width ?? LINE_WIDTH} strokeDasharray={s.dash ? "4 3" : undefined} /></svg>
      : kind === "bar"
        ? <svg width="8" height="8"><rect width="8" height="8" fill={color} /></svg>
        : <svg width="8" height="8"><circle cx="4" cy="4" r={Math.min(4, s.size ?? MARKER_RADIUS + 0.5)} fill={color} /></svg>;
    return (
      <span key={i} className="chart-legend-entry">
        {swatch}
        <TeX text={s.label ?? `series ${i + 1}`} />
      </span>
    );
  });
  const legendRow = legend === "none" ? null : <div className="chart-legend">{entries}</div>;
  return (
    <div className="card-chart" style={{ fontFamily: FONT_FAMILY, fontSize: font, color: INK }}>
      {legend === "top" ? legendRow : null}
      <div className="chart-body">
        {spec.y?.label ? <div className="chart-ylabel"><span><TeX text={spec.y.label} /></span></div> : null}
        <div className="chart-plot" ref={frame} />
      </div>
      {spec.x?.label ? <div className="chart-xlabel"><TeX text={spec.x.label} /></div> : null}
      {legend === "bottom" ? legendRow : null}
    </div>
  );
}
