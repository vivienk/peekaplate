// Shared pieces of the Owner Dashboard demo: icons, buttons, labels, KPIs and hand-built SVG
// charts (one scale per chart).
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { pctChg, THUMBS } from './data';

export { Btn, type BtnKind, Icon, type IconName, IconTile, Note } from './controls';

import { Btn, Icon, type IconName } from './controls';

const LAB_TEXT: Record<string, string> = {
  obs: 'Observed',
  ver: 'Verified order',
  unk: 'Unknown',
  rsn: 'Possible reason',
};
// Today's date, formatted like the S6-FE-14 owner shell (#139), for example "Nov 13, 2026".
const DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

/** YYYY-MM-DD in the owner's local time zone (toISOString would give the UTC day). */
const localDate = (date: Date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((n) => String(n).padStart(2, '0'))
    .join('-');

export function TodayChip({ className, today = new Date() }: { className?: string; today?: Date }) {
  return (
    <time className={className} dateTime={localDate(today)}>
      {DATE_FORMAT.format(today)}
    </time>
  );
}

export function Lab({ k, children }: { k: string; children?: ReactNode }) {
  return <span className={`lab ${k}`}>{children || LAB_TEXT[k] || ''}</span>;
}

export function Thumb({ id, lg }: { id: string; lg?: boolean }) {
  return (
    <span className={`thumb${lg ? ' lg' : ''}`}>
      <img src={THUMBS[id]} alt="" draggable={false} />
    </span>
  );
}

export function Delta({ a, b }: { a: number; b: number }) {
  const c = pctChg(a, b);
  return (
    <span className={`delta ${c > 0 ? 'up' : ''}`}>
      {c > 0 ? '▲' : c < 0 ? '▼' : '■'} {Math.abs(c)}%
    </span>
  );
}

export function Kpi({
  label,
  value,
  unit,
  tag,
  foot,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  tag?: ReactNode;
  foot: ReactNode;
}) {
  return (
    <div className="kpi">
      <span className="eyebrow">{label}</span>
      <div className="v num">
        {value}
        {unit && <small>{unit}</small>}
      </div>
      <div className="d">{foot}</div>
      {/* Pinned to the bottom so the status label lines up across cards with different text. */}
      {tag && <div className="kpi-tag">{tag}</div>}
    </div>
  );
}

/* ---------- charts ---------- */
function niceMax(v: number) {
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

export type Series = {
  name: string;
  color: string;
  values: (number | null)[];
  dash?: string;
  label?: boolean;
  faint?: boolean;
};

export function LineChart({
  labels,
  series,
  h = 230,
  unit = '',
  desc,
  maxAxisLabels,
}: {
  labels: string[];
  series: Series[];
  h?: number;
  unit?: string;
  desc?: string;
  maxAxisLabels?: number;
}) {
  const W = 640;
  const L = 38;
  const R = 18;
  const Tp = 14;
  const B = 26;
  const [hi, setHi] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  const peak = Math.max(
    0,
    ...series.flatMap((s) => s.values.filter((value): value is number => value !== null)),
  );
  const max = niceMax(peak > 0 ? peak * 1.05 : 1);
  const min = 0;
  const n = labels.length;
  const tickLimit = Math.max(2, maxAxisLabels ?? n);
  const axisTicks =
    n > tickLimit
      ? Array.from({ length: tickLimit }, (_, index) =>
          Math.round((index * (n - 1)) / (tickLimit - 1)),
        )
      : labels.map((_, index) => index);
  const x = (i: number) => L + (W - L - R) * (n === 1 ? 0.5 : i / (n - 1));
  const y = (v: number) => Tp + (h - Tp - B) * (1 - (v - min) / (max - min));
  const ticks = Number.isInteger(max)
    ? [...new Set([0, Math.floor(max / 2), max])]
    : [0, max / 2, max];
  const at = (s: Series, i: number) => s.values[i] ?? null;
  const move = (e: MouseEvent<SVGSVGElement>) => {
    if (!ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    let b = 0;
    let bd = 1e9;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(x(i) - px);
      if (d < bd) {
        bd = d;
        b = i;
      }
    }
    setHi(b);
  };
  const key = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      setHi((v) => Math.min(n - 1, (v ?? -1) + 1));
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setHi((v) => Math.max(0, (v ?? n) - 1));
    }
  };
  return (
    <div className="chartbox">
      <svg
        ref={ref}
        className="chart"
        viewBox={`0 0 ${W} ${h}`}
        role="img"
        aria-label={desc || 'Line chart'}
        tabIndex={0}
        onMouseMove={move}
        onMouseLeave={() => setHi(null)}
        onBlur={() => setHi(null)}
        onKeyDown={key}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="var(--grid)" strokeWidth="1" />
            <text x={L - 8} y={y(t) + 4} textAnchor="end">
              {t}
            </text>
          </g>
        ))}
        {axisTicks.map((i) => (
          <text
            key={i}
            x={x(i)}
            y={h - 6}
            textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}
          >
            {labels[i]}
          </text>
        ))}
        {series.map((s) => (
          <g key={s.name}>
            <path
              className="ln"
              d={s.values
                .map((v, i) =>
                  v === null ? '' : `${i && s.values[i - 1] !== null ? 'L' : 'M'}${x(i)} ${y(v)}`,
                )
                .join(' ')}
              stroke={s.color}
              strokeDasharray={s.dash || undefined}
              opacity={s.faint ? 0.75 : 1}
            />
            {s.values.map(
              (value, i) =>
                value !== null &&
                (i === n - 1 || (at(s, i - 1) === null && at(s, i + 1) === null)) && (
                  <circle
                    key={labels[i]}
                    cx={x(i)}
                    cy={y(value)}
                    r="4.5"
                    fill={s.color}
                    stroke="var(--pp-color-white)"
                    strokeWidth="2"
                  />
                ),
            )}
            {s.label !== false && at(s, n - 1) !== null && (
              <text
                x={x(n - 1)}
                y={y(at(s, n - 1)!) - 10}
                textAnchor="end"
                style={{ fill: 'var(--ink)', fontWeight: 600 }}
              >
                {at(s, n - 1)}
                {unit}
              </text>
            )}
          </g>
        ))}
        {hi !== null && (
          <g>
            <line x1={x(hi)} x2={x(hi)} y1={Tp} y2={h - B} stroke="var(--line2)" strokeWidth="1" />
            {series.map(
              (s) =>
                at(s, hi) !== null && (
                  <circle
                    key={s.name}
                    cx={x(hi)}
                    cy={y(at(s, hi)!)}
                    r="5"
                    fill={s.color}
                    stroke="var(--pp-color-white)"
                    strokeWidth="2"
                  />
                ),
            )}
          </g>
        )}
      </svg>
      {hi !== null && (
        <div className="tip" style={{ left: `${(x(hi) / W) * 100}%`, top: '28px' }}>
          <b>{labels[hi]}</b>
          {series.map((s) => (
            <div key={s.name}>
              {s.name}: {at(s, hi) ?? 'Unavailable'}
              {at(s, hi) !== null && unit}
            </div>
          ))}
        </div>
      )}
      {series.length > 1 && (
        <div className="legend">
          {series.map((s) => (
            <span key={s.name}>
              <i style={{ background: s.color }} />
              {s.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function Spark({
  values,
  color = 'var(--c1)',
  w = 84,
  h = 28,
}: {
  values: number[];
  color?: string;
  w?: number;
  h?: number;
}) {
  const mx = Math.max(...values);
  const mn = Math.min(...values);
  const x = (i: number) => 3 + ((w - 6) * i) / (values.length - 1);
  const y = (v: number) => h - 4 - (h - 8) * ((v - mn) / (mx - mn || 1));
  const last = values[values.length - 1] ?? 0;
  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label={`Trend, 4 weeks: ${values.join(', ')}`}
    >
      <path
        d={values.map((v, i) => `${i ? 'L' : 'M'}${x(i)} ${y(v)}`).join(' ')}
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={x(values.length - 1)} cy={y(last)} r="3.2" fill={color} />
    </svg>
  );
}

export type BarRow = {
  id: string;
  label: string;
  sub?: string;
  vals: number[];
  text?: ReactNode;
  none?: string;
  onClick?: () => void;
};
export type Segment = { name: string; color: string };

export function HBars({
  rows,
  segs,
  max,
  legend = true,
  formatValue = (value: number) => String(value),
}: {
  rows: BarRow[];
  segs: Segment[];
  max?: number;
  legend?: boolean;
  formatValue?: (value: number) => string;
}) {
  const total = (r: BarRow) => r.vals.reduce((a, b) => a + b, 0);
  const mx = max || Math.max(...rows.map(total));
  return (
    <div>
      <div className="hb">
        {rows.map((r) => {
          const inner = (
            <>
              <span className="nm">
                {r.label}
                {r.sub && <small>{r.sub}</small>}
              </span>
              <span
                className="hb-track"
                role="img"
                aria-label={
                  r.none
                    ? `${r.label}: ${r.none}`
                    : `${r.label}: ${r.vals.map((v, i) => `${segs[i]?.name} ${formatValue(v)}`).join(', ')}`
                }
              >
                {!r.none &&
                  r.vals.map((v, i) => (
                    <span
                      key={i}
                      className="hb-seg"
                      style={{ width: `${(100 * v) / mx}%`, background: segs[i]?.color }}
                      title={`${r.label}: ${segs[i]?.name} ${formatValue(v)}`}
                    />
                  ))}
              </span>
              <span className="hb-val num">{r.none ? r.none : (r.text ?? total(r))}</span>
            </>
          );
          return r.onClick ? (
            <button
              type="button"
              key={r.id}
              className={`hb-row hb-btn${r.none ? ' nodata' : ''}`}
              onClick={r.onClick}
              aria-label={`Open ${r.label}: ${r.none ?? r.vals.map((v, i) => `${segs[i]?.name} ${formatValue(v)}`).join(', ')}`}
            >
              {inner}
            </button>
          ) : (
            <div key={r.id} className={`hb-row${r.none ? ' nodata' : ''}`}>
              {inner}
            </div>
          );
        })}
      </div>
      {legend && segs.length > 0 && (
        <div className="legend">
          {segs.map((s) => (
            <span key={s.name}>
              <i style={{ background: s.color }} />
              {s.name}
            </span>
          ))}
          {rows.some((r) => r.none) && (
            <span>
              <i
                style={{
                  background:
                    'repeating-linear-gradient(135deg,transparent 0 3px,var(--line2) 3px 5px)',
                  border: '1px solid var(--line2)',
                }}
              />
              No record (Unknown)
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export function DataTable({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="scrollx">
      <table className="tbl">
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={h} className={i ? 'r' : ''}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className={j ? 'r num' : ''}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ChartCard({
  title,
  sub,
  tag,
  head,
  rows,
  children,
  right,
}: {
  title: string;
  sub?: string;
  tag?: ReactNode;
  head?: string[];
  rows?: ReactNode[][];
  children: ReactNode;
  right?: ReactNode;
}) {
  const [tv, setTv] = useState(false);
  return (
    <section className="card">
      <div className="card-h">
        <div>
          <h3>{title}</h3>
          {sub && <div className="sub">{sub}</div>}
        </div>
        <div className="row">
          {tag}
          {right}
          {head && (
            <Btn kind="text" type="button" aria-pressed={tv} onClick={() => setTv((v) => !v)}>
              {tv ? 'Show chart' : 'View as table'}
            </Btn>
          )}
        </div>
      </div>
      {tv && head ? <DataTable head={head} rows={rows ?? []} /> : children}
    </section>
  );
}

export type ScatterAxis = {
  label: string;
  kind: 'count' | 'seconds' | 'rate';
};

export type ScatterPoint = {
  id: string;
  label: string;
  x: number;
  y: number;
  xText: string;
  yText: string;
};

export function ScatterChart({
  xAxis,
  yAxis,
  points,
}: {
  xAxis: ScatterAxis;
  yAxis: ScatterAxis;
  points: ScatterPoint[];
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const lastAmbiguousClick = useRef<string | null>(null);
  const measurementRef = useRef<SVGGElement>(null);
  const [labelBounds, setLabelBounds] = useState<
    Record<string, { x: number; y: number; width: number; height: number }>
  >({});

  const measurementKey = JSON.stringify(points.map((point) => [point.id, point.label]));

  useLayoutEffect(() => {
    let disposed = false;

    const measure = () => {
      if (disposed) return;

      const bounds: Record<string, { x: number; y: number; width: number; height: number }> = {};

      measurementRef.current?.querySelectorAll<SVGTextElement>('text').forEach((element) => {
        const id = element.dataset.labelId;
        if (!id) return;

        const box = element.getBBox();

        if (box.width > 0 && box.height > 0) {
          bounds[id] = {
            x: box.x,
            y: box.y,
            width: box.width,
            height: box.height,
          };
        }
      });

      setLabelBounds(bounds);
    };

    measure();

    window.addEventListener('resize', measure);
    document.fonts?.addEventListener('loadingdone', measure);
    void document.fonts?.ready.then(measure);

    return () => {
      disposed = true;
      window.removeEventListener('resize', measure);
      document.fonts?.removeEventListener('loadingdone', measure);
    };
  }, [measurementKey]);

  const valid = points.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));

  const active = valid.find((point) => point.id === selected);

  const W = 340;
  const H = 300;
  const L = 58;
  const R = 20;
  const T = 24;
  const B = 52;

  const axisMax = (axis: ScatterAxis, values: number[]) =>
    axis.kind === 'rate' ? 1 : niceMax(Math.max(1, ...values) * 1.05);

  const xMax = axisMax(
    xAxis,
    valid.map((point) => point.x),
  );
  const yMax = axisMax(
    yAxis,
    valid.map((point) => point.y),
  );

  const px = (value: number) => L + (value / xMax) * (W - L - R);

  const py = (value: number) => H - B - (value / yMax) * (H - T - B);

  const unit = (axis: ScatterAxis) =>
    axis.kind === 'rate' ? '%' : axis.kind === 'seconds' ? 's' : 'count';

  const tickText = (value: number, axis: ScatterAxis) =>
    axis.kind === 'rate' ? `${Math.round(value * 100)}%` : String(Number(value.toFixed(2)));

  const describe = (point: ScatterPoint) =>
    `${point.label}: ${xAxis.label} ${point.xText}, ${yAxis.label} ${point.yText}`;

  const ticks = [0, 0.25, 0.5, 0.75, 1];

  const labels: {
    id: string;
    text: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }[] = [];

  for (const point of valid) {
    const measured = labelBounds[point.id];
    if (!measured) continue;

    const width = measured.width + 4;
    const height = measured.height + 4;
    const cx = px(point.x);
    const cy = py(point.y);

    const candidates = [
      { x: cx + 10, y: cy - 9 },
      { x: cx - width - 10, y: cy - 9 },
      { x: cx - width / 2, y: cy - height - 10 },
      { x: cx - width / 2, y: cy + 10 },
    ];

    for (const candidate of candidates) {
      const box = { ...candidate, width, height };

      const inside = box.x >= L && box.x + width <= W - R && box.y >= T && box.y + height <= H - B;

      const overlapsLabel = labels.some(
        (label) =>
          box.x < label.x + label.width + 4 &&
          box.x + width + 4 > label.x &&
          box.y < label.y + label.height + 4 &&
          box.y + height + 4 > label.y,
      );

      const overlapsDot = valid.some((other) => {
        const ox = px(other.x);
        const oy = py(other.y);

        return (
          ox >= box.x - 8 && ox <= box.x + width + 8 && oy >= box.y - 8 && oy <= box.y + height + 8
        );
      });

      if (inside && !overlapsLabel && !overlapsDot) {
        labels.push({
          id: point.id,
          text: point.label,
          ...box,
        });
        break;
      }
    }
  }

  return (
    <div className="scatter-chart">
      {valid.length > 0 ? (
        <>
          <svg
            className="scatter-svg"
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            tabIndex={0}
            aria-label={`${xAxis.label} (${unit(xAxis)}) versus ${yAxis.label} (${unit(yAxis)}). ${valid.map(describe).join('; ')}`}
            onFocus={() => setSelected((current) => current ?? valid[0]?.id ?? null)}
            onKeyDown={(event) => {
              const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
              const backward = event.key === 'ArrowLeft' || event.key === 'ArrowUp';

              if (!forward && !backward) return;

              event.preventDefault();
              lastAmbiguousClick.current = null;

              const index = valid.findIndex((point) => point.id === selected);
              const next =
                index < 0 ? 0 : (index + (forward ? 1 : -1) + valid.length) % valid.length;

              setSelected(valid[next]?.id ?? null);
            }}
          >
            {ticks.map((tick) => (
              <g key={tick}>
                <line
                  x1={L}
                  x2={W - R}
                  y1={py(tick * yMax)}
                  y2={py(tick * yMax)}
                  className="scatter-grid"
                />
                <text x={L - 8} y={py(tick * yMax) + 4} textAnchor="end" className="scatter-tick">
                  {tickText(tick * yMax, yAxis)}
                </text>
                <text
                  x={px(tick * xMax)}
                  y={H - B + 18}
                  textAnchor="middle"
                  className="scatter-tick"
                >
                  {tickText(tick * xMax, xAxis)}
                </text>
              </g>
            ))}

            <line x1={L} y1={T} x2={L} y2={H - B} className="scatter-axis" />
            <line x1={L} y1={H - B} x2={W - R} y2={H - B} className="scatter-axis" />

            <text x={(L + W - R) / 2} y={H - 8} textAnchor="middle" className="scatter-axis-title">
              {xAxis.label} ({unit(xAxis)})
            </text>

            <text
              transform={`translate(14 ${(T + H - B) / 2}) rotate(-90)`}
              textAnchor="middle"
              className="scatter-axis-title"
            >
              {yAxis.label} ({unit(yAxis)})
            </text>

            <g ref={measurementRef} visibility="hidden" aria-hidden="true" pointerEvents="none">
              {points.map((point) => (
                <text
                  key={point.id}
                  data-label-id={point.id}
                  x={0}
                  y={0}
                  className="scatter-label-measure"
                >
                  {point.label}
                </text>
              ))}
            </g>

            {labels.map((label) => (
              <text
                key={label.id}
                x={label.x + 2 - labelBounds[label.id]!.x}
                y={label.y + 2 - labelBounds[label.id]!.y}
                className="scatter-label"
              >
                {label.text}
              </text>
            ))}

            {valid.map((point) => (
              <circle
                key={point.id}
                className="scatter-dot"
                data-dish-id={point.id}
                cx={px(point.x)}
                cy={py(point.y)}
                r={selected === point.id ? 7 : 5}
                fill="var(--pp-color-orange-800)"
                onPointerDown={(event) => {
                  if (event.pointerType === 'touch') {
                    event.preventDefault();
                  }
                }}
                onPointerEnter={(event) => {
                  if (event.pointerType === 'mouse') {
                    setSelected(point.id);
                  }
                }}
                onClick={(event) => {
                  const svg = event.currentTarget.ownerSVGElement;
                  const matrix = svg?.getScreenCTM();

                  if (!svg || !matrix) {
                    setSelected(point.id);
                    return;
                  }

                  const position = svg.createSVGPoint();
                  position.x = event.clientX;
                  position.y = event.clientY;

                  const tap = position.matrixTransform(matrix.inverse());

                  const overlapping = valid.filter((other) => {
                    const radius = other.id === selected ? 7.5 : 5.5;
                    return (
                      other.id === point.id ||
                      Math.hypot(px(other.x) - tap.x, py(other.y) - tap.y) <= radius
                    );
                  });

                  const ambiguityKey =
                    overlapping.length > 1
                      ? JSON.stringify(overlapping.map((other) => other.id))
                      : null;

                  const repeat =
                    ambiguityKey !== null && lastAmbiguousClick.current === ambiguityKey;

                  lastAmbiguousClick.current = ambiguityKey;

                  setSelected((current) => {
                    if (!repeat) return point.id;

                    const index = overlapping.findIndex((other) => other.id === current);

                    if (index < 0) return point.id;

                    return overlapping[(index + 1) % overlapping.length]?.id ?? point.id;
                  });
                }}
              >
                <title>{describe(point)}</title>
              </circle>
            ))}
          </svg>

          <div className="scatter-detail" aria-live="polite">
            {active ? describe(active) : 'Select a dot or use the arrow keys to inspect a dish.'}
          </div>
        </>
      ) : (
        <p className="empty">No dishes have measurable values for both selected metrics.</p>
      )}

      <p className="rpt-note">
        Each dot is one dish. A pattern here is a hint, not proof of cause.
      </p>
    </div>
  );
}
