import { useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n";

export interface Series {
  label: string;
  /** CSS colour, e.g. var(--nx-chart-1). */
  color: string;
  values: (number | null)[];
}

const H = 150;
const PAD = { l: 64, r: 10, t: 10, b: 20 };

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v)!;
}

/**
 * Small time-series chart: thin 2px lines, light area for a single series,
 * recessive grid, crosshair tooltip. Gaps (null) are never interpolated.
 */
export function TimeChart({
  title,
  series,
  times,
  max,
  format,
}: {
  title: string;
  series: Series[];
  times: string[];
  max?: number;
  format: (v: number) => string;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(400);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const n = times.length;
  const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const top = max ?? niceMax(Math.max(0, ...all));
  const iw = w - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const x = (i: number) => PAD.l + (n <= 1 ? iw : (i / (n - 1)) * iw);
  const y = (v: number) => PAD.t + ih - (Math.min(v, top) / top) * ih;

  const paths = series.map((s) => {
    let d = "";
    let pen = false;
    s.values.forEach((v, i) => {
      if (v === null) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  });
  const single = series.length === 1;
  const area =
    single && series[0].values.length
      ? (() => {
          const pts = series[0].values.map((v, i) => (v === null ? null : [x(i), y(v)])).filter(Boolean) as number[][];
          if (pts.length < 2) return "";
          return `M${pts[0][0]},${PAD.t + ih}` + pts.map((p) => `L${p[0]},${p[1]}`).join("") + `L${pts[pts.length - 1][0]},${PAD.t + ih}Z`;
        })()
      : "";

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (n === 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const i = n <= 1 ? 0 : Math.round(((px - PAD.l) / iw) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  const last = (s: Series) => [...s.values].reverse().find((v) => v !== null) ?? null;

  return (
    <figure className="rounded-lg border border-border bg-sidebar p-3" aria-label={title}>
      <figcaption className="mb-1 flex items-baseline gap-3">
        <span className="font-medium text-fg">{title}</span>
        {series.length > 1 ? (
          <span className="flex gap-3 text-[0.78rem] text-fg-2">
            {series.map((s) => (
              <span key={s.label} className="flex items-center gap-1.5">
                <span className="inline-block h-0.5 w-3 rounded" style={{ background: s.color }} />
                {s.label} {last(s) !== null && <span className="text-fg tabular-nums">{format(last(s)!)}</span>}
              </span>
            ))}
          </span>
        ) : (
          last(series[0]) !== null && <span className="text-fg tabular-nums">{format(last(series[0])!)}</span>
        )}
      </figcaption>
      <div ref={ref} className="relative">
        {n === 0 ? (
          <div className="flex h-[150px] items-center justify-center text-[0.85rem] text-muted">{t("monitor.waiting")}</div>
        ) : (
          <svg width={w} height={H} onPointerMove={onMove} onPointerLeave={() => setHover(null)} role="img" aria-label={title}>
            {[0, 0.5, 1].map((f) => (
              <g key={f}>
                <line x1={PAD.l} x2={w - PAD.r} y1={y(top * f)} y2={y(top * f)} stroke="var(--nx-border)" strokeWidth={1} strokeDasharray={f === 0 ? undefined : "2 4"} />
                <text x={PAD.l - 6} y={y(top * f) + 4} textAnchor="end" fontSize={10} fill="var(--nx-muted)">
                  {format(top * f)}
                </text>
              </g>
            ))}
            {area && <path d={area} fill={series[0].color} opacity={0.14} />}
            {paths.map((d, i) => (
              <path key={series[i].label} d={d} fill="none" stroke={series[i].color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {hover !== null && (
              <g>
                <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={PAD.t + ih} stroke="var(--nx-text-2)" strokeWidth={1} opacity={0.5} />
                {series.map((s) =>
                  s.values[hover] === null || s.values[hover] === undefined ? null : (
                    <circle key={s.label} cx={x(hover)} cy={y(s.values[hover]!)} r={4} fill={s.color} stroke="var(--nx-sidebar)" strokeWidth={2} />
                  ),
                )}
              </g>
            )}
            <text x={PAD.l} y={H - 4} fontSize={10} fill="var(--nx-muted)">
              {new Date(times[0]).toLocaleTimeString()}
            </text>
            <text x={w - PAD.r} y={H - 4} fontSize={10} fill="var(--nx-muted)" textAnchor="end">
              {new Date(times[n - 1]).toLocaleTimeString()}
            </text>
          </svg>
        )}
        {hover !== null && n > 0 && (
          <div
            className="pointer-events-none absolute top-1 z-10 rounded border border-border bg-panel px-2 py-1 text-[0.78rem] shadow-lg"
            style={{ left: Math.min(x(hover) + 10, w - 150) }}
          >
            <div className="text-muted">{new Date(times[hover]).toLocaleTimeString()}</div>
            {series.map((s) => (
              <div key={s.label} className="flex items-center gap-1.5 text-fg">
                <span className="inline-block size-2 rounded-full" style={{ background: s.color }} />
                {s.label}: <span className="tabular-nums">{s.values[hover] === null ? "—" : format(s.values[hover]!)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}
