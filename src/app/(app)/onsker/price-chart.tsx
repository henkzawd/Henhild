"use client";

import { useState } from "react";

export type PricePoint = { at: string; price: number; store: string | null };

const W = 320;
const H = 140;
const PAD = { top: 12, right: 12, bottom: 22, left: 12 };
const kr = (n: number) => `${Math.round(n).toLocaleString("nb-NO")} kr`;
const day = (iso: string) => new Date(iso).toLocaleDateString("nb-NO", { day: "numeric", month: "short", timeZone: "Europe/Oslo" });

/** Price history for one wish: one line, the target as a dashed line, tap or hover to read a point. */
export function PriceChart({ points, target, title }: { points: PricePoint[]; target: number | null; title: string }) {
  const [active, setActive] = useState<number | null>(null);
  if (points.length < 2) return null;

  const times = points.map((p) => Date.parse(p.at));
  const prices = points.map((p) => p.price);
  const lo = Math.min(...prices, target ?? Infinity);
  const hi = Math.max(...prices, target ?? -Infinity);
  const span = hi - lo || hi * 0.1 || 1;
  const yMin = lo - span * 0.15;
  const yMax = hi + span * 0.15;
  const t0 = times[0];
  const t1 = times[times.length - 1];
  const x = (t: number) => PAD.left + ((t - t0) / (t1 - t0 || 1)) * (W - PAD.left - PAD.right);
  const y = (p: number) => PAD.top + (1 - (p - yMin) / (yMax - yMin)) * (H - PAD.top - PAD.bottom);
  const path = points.map((p, i) => `${i ? "L" : "M"}${x(times[i]).toFixed(1)},${y(p.price).toFixed(1)}`).join(" ");
  const lowestIndex = prices.indexOf(Math.min(...prices));
  const last = points.length - 1;
  const shown = active ?? last;

  const pick = (clientX: number, rect: DOMRect) => {
    const px = ((clientX - rect.left) / rect.width) * W;
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(x(times[i]) - px) < Math.abs(x(times[best]) - px)) best = i;
    setActive(best);
  };

  return (
    <figure className="mt-3">
      <figcaption className="mb-1 flex justify-between text-xs text-muted-foreground">
        <span>
          {day(points[shown].at)}: <span className="font-medium text-foreground">{kr(points[shown].price)}</span>
          {points[shown].store ? ` · ${points[shown].store}` : ""}
        </span>
        {target !== null && <span>Mål {kr(target)}</span>}
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full touch-none select-none"
        role="img"
        aria-label={`Prisutvikling for ${title}: fra ${kr(prices[0])} til ${kr(prices[last])}, lavest ${kr(prices[lowestIndex])}.`}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerDown={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={() => setActive(null)}
      >
        <line x1={PAD.left} x2={W - PAD.right} y1={H - PAD.bottom} y2={H - PAD.bottom} stroke="var(--color-border)" strokeWidth={1} />
        {target !== null && (
          <line
            x1={PAD.left}
            x2={W - PAD.right}
            y1={y(target)}
            y2={y(target)}
            stroke="var(--color-muted-foreground)"
            strokeWidth={1}
            strokeDasharray="4 4"
          />
        )}
        <path d={path} fill="none" stroke="var(--color-primary)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {active !== null && (
          <line x1={x(times[active])} x2={x(times[active])} y1={PAD.top} y2={H - PAD.bottom} stroke="var(--color-border)" strokeWidth={1} />
        )}
        {[lowestIndex, shown].map((i, k) => (
          <circle
            key={k}
            cx={x(times[i])}
            cy={y(prices[i])}
            r={4.5}
            fill="var(--color-primary)"
            stroke="var(--color-surface)"
            strokeWidth={2}
          />
        ))}
        <text x={PAD.left} y={H - 6} fontSize={10} fill="var(--color-muted-foreground)">
          {day(points[0].at)}
        </text>
        <text x={W - PAD.right} y={H - 6} fontSize={10} textAnchor="end" fill="var(--color-muted-foreground)">
          {day(points[last].at)}
        </text>
        {lowestIndex !== shown && (
          <text
            x={Math.min(Math.max(x(times[lowestIndex]), 40), W - 40)}
            y={Math.min(y(prices[lowestIndex]) + 16, H - PAD.bottom - 4)}
            fontSize={10}
            textAnchor="middle"
            fill="var(--color-muted-foreground)"
          >
            lavest {kr(prices[lowestIndex])}
          </text>
        )}
      </svg>
      <details className="mt-1 text-xs text-muted-foreground">
        <summary className="cursor-pointer">Vis som tabell</summary>
        <table className="mt-2 w-full">
          <tbody>
            {[...points].reverse().map((p, i) => (
              <tr key={i} className="border-t border-border">
                <td className="py-1">{day(p.at)}</td>
                <td className="py-1 text-right tabular-nums text-foreground">{kr(p.price)}</td>
                <td className="py-1 pl-3">{p.store ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
