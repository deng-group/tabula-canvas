/**
 * A chart card's output, drawn here with MUI X Charts from the data the script printed. Reference lines that name a
 * page variable (`{"$var": "image"}`) follow it in the browser, so moving a slider never reruns the script.
 */
import { BarChart } from "@mui/x-charts/BarChart";
import { ChartsReferenceLine } from "@mui/x-charts/ChartsReferenceLine";
import { LineChart, type MarkElementProps } from "@mui/x-charts/LineChart";
import { ScatterChart } from "@mui/x-charts/ScatterChart";
import { createTheme, ThemeProvider } from "@mui/material/styles";
import { symbol, symbolsFill } from "d3-shape";
import { useValue } from "tldraw";
import { values } from "./model";

type Position = number | { $var: string };

export interface ChartSpec {
  kind: "line" | "scatter" | "bar";
  x?: { label?: string; min?: number; max?: number; data?: (number | string)[]; log?: boolean };
  y?: { label?: string; min?: number; max?: number; log?: boolean };
  series: { label?: string; data?: (number | null)[]; points?: { x: number; y: number }[]; color?: string }[];
  lines: { x?: Position; y?: Position; label?: string }[];
}

/** Achromatic ink for axes and text, a restrained palette for the data, matched to the board's chrome. */
const PALETTE = ["#2f5d8a", "#c2652a", "#3d8b5a", "#8a4f9e", "#9a7b2f", "#4f8a8b", "#b0475f", "#5b5b66"];

const theme = createTheme({
  typography: { fontFamily: 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif', fontSize: 12 },
  palette: { text: { primary: "#16161a", secondary: "#5c5c66" } },
});

const MARGIN = { top: 12, right: 18, bottom: 8, left: 8 };

/** MUI's own line marks are symbols of area 64; these are a quarter of that, half the width, with a thinner rim. */
const MARK_AREA = 16;
const SHAPES = ["circle", "cross", "diamond", "square", "star", "triangle", "wye"];

function SmallMark({ x, y, color, shape, hidden }: MarkElementProps) {
  const path = symbol(symbolsFill[Math.max(0, SHAPES.indexOf(shape))], MARK_AREA)();
  return <path transform={`translate(${x}, ${y})`} d={path ?? undefined} fill="#fff" stroke={color} strokeWidth={1} opacity={hidden ? 0 : 1} pointerEvents="none" />;
}

/** Legend text at the tick labels' size, where MUI would set it smaller. */
const LEGEND_FONT = 12;

function axisOf(axis: ChartSpec["x"] | ChartSpec["y"], band = false) {
  const scaleType = band ? ("band" as const) : axis?.log ? ("log" as const) : ("linear" as const);
  return { label: axis?.label, min: axis?.min, max: axis?.max, scaleType, ...(axis && "data" in axis && axis.data ? { data: axis.data } : {}) };
}

export function ChartView({ spec, page }: { spec: ChartSpec; page: string }) {
  const held = useValue("chart values", () => values.get()[page] ?? {}, [page]);
  const at = (position: Position | undefined): number | undefined => {
    if (position === undefined) return undefined;
    if (typeof position === "number") return position;
    const value = held[position.$var];
    return typeof value === "number" ? value : undefined;
  };
  const lines = spec.lines.map((line, i) => {
    const x = at(line.x);
    const y = at(line.y);
    const style = { lineStyle: { stroke: "#16161a", strokeWidth: 1 }, labelStyle: { fontSize: 11, fill: "#5c5c66" } };
    if (x !== undefined) return <ChartsReferenceLine key={i} x={x} label={line.label} labelAlign="start" {...style} />;
    if (y !== undefined) return <ChartsReferenceLine key={i} y={y} label={line.label} labelAlign="end" {...style} />;
    return null;
  });
  const colored = <T extends { color?: string }>(series: T, i: number) => ({ ...series, color: series.color ?? PALETTE[i % PALETTE.length] });
  const common = { margin: MARGIN, skipAnimation: true, slotProps: { legend: { direction: "horizontal" as const, position: { vertical: "bottom" as const, horizontal: "center" as const }, sx: { fontSize: LEGEND_FONT } } } };
  let drawn;
  if (spec.kind === "scatter") {
    const series = spec.series.map((s, i) => colored({ label: s.label, data: (s.points ?? []).map((p, j) => ({ ...p, id: j })), markerSize: 3, color: s.color }, i));
    drawn = (
      <ScatterChart {...common} series={series} xAxis={[axisOf(spec.x)]} yAxis={[axisOf(spec.y)]}>
        {lines}
      </ScatterChart>
    );
  } else if (spec.kind === "bar") {
    const series = spec.series.map((s, i) => colored({ label: s.label, data: s.data ?? [], color: s.color }, i));
    drawn = (
      <BarChart {...common} series={series} xAxis={[axisOf(spec.x, true)]} yAxis={[axisOf(spec.y)]}>
        {lines}
      </BarChart>
    );
  } else {
    const series = spec.series.map((s, i) => colored({ label: s.label, data: s.data ?? [], showMark: (s.data?.length ?? 0) <= 60, curve: "linear" as const, color: s.color }, i));
    drawn = (
      <LineChart {...common} slots={{ mark: SmallMark }} series={series} xAxis={[axisOf(spec.x)]} yAxis={[axisOf(spec.y)]}>
        {lines}
      </LineChart>
    );
  }
  return (
    <ThemeProvider theme={theme}>
      <div className="card-chart">{drawn}</div>
    </ThemeProvider>
  );
}
