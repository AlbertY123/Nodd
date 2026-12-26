import { useEffect, useId, useRef, useState, type PointerEvent } from "react";
import type { Currency, Spot } from "../../server/types.ts";
import { api } from "./api.ts";

// ---------- any place in the world ----------

export function WhereInput({ label, placeholder, value, onChange }: { label: string; placeholder: string; value: Spot | null; onChange: (spot: Spot | null) => void }) {
  const [text, setText] = useState(value?.name ?? "");
  const [spots, setSpots] = useState<Spot[]>([]);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [at, setAt] = useState(0);
  const id = useId();

  useEffect(() => {
    if (value || text.trim().length < 2) return setSpots([]);
    const stop = new AbortController();
    const timer = setTimeout(async () => {
      setNote("Looking...");
      try {
        const found = (await api.where(text, stop.signal)).spots;
        setSpots(found);
        setAt(0);
        setNote(found.length ? "" : "Nothing by that name. Try a suburb or city.");
      } catch (e) {
        if (!stop.signal.aborted) setNote((e as Error).message);
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [text, value]);

  const pick = (spot: Spot) => {
    setText(spot.name);
    setOpen(false);
    setNote("");
    onChange(spot);
  };
  const showing = open && !value && spots.length > 0;
  const rest = (spot: Spot) => spot.label.split(", ").slice(1).join(", ");
  return (
    <div className="where">
      <label htmlFor={id}>{label}</label>
      <input
        id={id} value={text} placeholder={placeholder} autoComplete="off" role="combobox" aria-expanded={showing} aria-controls={`${id}-list`} aria-activedescendant={showing ? `${id}-${at}` : undefined}
        onChange={(e) => { setText(e.target.value); setOpen(true); setNote(""); onChange(null); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (!showing) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((at + (e.key === "ArrowDown" ? 1 : spots.length - 1)) % spots.length); }
          if (e.key === "Enter") { e.preventDefault(); pick(spots[at]!); }
          if (e.key === "Escape") setOpen(false);
        }}
      />
      {showing && (
        <ul id={`${id}-list`} role="listbox">
          {spots.map((s, i) => (
            <li key={s.label} id={`${id}-${i}`} role="option" aria-selected={i === at} onPointerDown={(e) => { e.preventDefault(); pick(s); }}>
              <b>{s.name}</b> <span>{rest(s)}</span>
            </li>
          ))}
          <li className="credit" role="presentation">Places from OpenStreetMap and GeoNames</li>
        </ul>
      )}
      {value ? <p className="quiet">{rest(value)}</p> : note && <p className="quiet" role="status">{note}</p>}
    </div>
  );
}

// ---------- days ----------

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const MAX_DAYS = 4;

/** Three weeks to tap, starting this week. */
export function DayPicker({ value, onChange }: { value: string[]; onChange: (days: string[]) => void }) {
  const today = new Date();
  const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
  const cells = Array.from({ length: 21 }, (_, i) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i));
  return (
    <div className="calendar" role="group" aria-label="Days">
      {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => <span key={i} aria-hidden="true">{d}</span>)}
      {cells.map((d) => {
        const date = iso(d);
        const on = value.includes(date);
        return (
          <button
            key={date} type="button" aria-pressed={on} aria-label={d.toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long" })}
            disabled={date < iso(today) || (!on && value.length >= MAX_DAYS)}
            onClick={() => onChange(on ? value.filter((x) => x !== date) : [...value, date].sort())}
          >
            {d.getDate()}
            {(d.getDate() === 1 || date === iso(monday)) && <small>{d.toLocaleDateString("en-AU", { month: "short" })}</small>}
          </button>
        );
      })}
    </div>
  );
}

// ---------- free times ----------

const HOURS = Array.from({ length: 16 }, (_, i) => i + 8);
const hourLabel = (h: number) => (h === 12 ? "noon" : `${h % 12}${h > 12 ? "pm" : "am"}`);

/** Paint the hours you're free. Tap one, drag over lots, or tap a day's name for all of it. */
export function TimePainter({ days, value, onChange }: { days: { date: string; day: string; label: string }[]; value: string[]; onChange: (free: string[]) => void }) {
  const painting = useRef<boolean | null>(null);
  const latest = useRef(value);
  latest.current = value;
  const set = (cell: string, on: boolean) => {
    if (latest.current.includes(cell) === on) return;
    latest.current = on ? [...latest.current, cell] : latest.current.filter((c) => c !== cell);
    onChange(latest.current);
  };
  const cellAt = (e: PointerEvent) => document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-cell]")?.dataset.cell;
  useEffect(() => {
    const stop = () => (painting.current = null);
    addEventListener("pointerup", stop);
    addEventListener("pointercancel", stop);
    return () => {
      removeEventListener("pointerup", stop);
      removeEventListener("pointercancel", stop);
    };
  }, []);
  return (
    <div
      className="painter" style={{ gridTemplateColumns: `44px repeat(${days.length}, 1fr)` }}
      onPointerMove={(e) => {
        const cell = painting.current === null ? null : cellAt(e);
        if (cell) set(cell, painting.current!);
      }}
    >
      <span />
      {days.map((d) => {
        const all = HOURS.map((h) => `${d.date}T${pad(h)}`);
        const full = all.every((c) => value.includes(c));
        return (
          <button key={d.date} type="button" className="day" aria-label={`All of ${d.day} ${d.label}`} aria-pressed={full} onClick={() => onChange(full ? value.filter((c) => !all.includes(c)) : [...new Set([...value, ...all])])}>
            {d.day.slice(0, 3)}<small>{d.label}</small>
          </button>
        );
      })}
      {HOURS.map((h) => [
        <span key={h} className="hour">{h % 2 === 0 ? hourLabel(h) : ""}</span>,
        ...days.map((d) => {
          const cell = `${d.date}T${pad(h)}`;
          const on = value.includes(cell);
          return (
            <button
              key={cell} type="button" data-cell={cell} className="cell" aria-pressed={on} aria-label={`${d.day}, ${hourLabel(h)} to ${hourLabel(h + 1 === 24 ? 0 : h + 1).replace("0am", "midnight")}`}
              onPointerDown={(e) => {
                e.currentTarget.releasePointerCapture?.(e.pointerId);
                painting.current = !on;
                set(cell, !on);
              }}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); set(cell, !on); } }}
            />
          );
        }),
      ])}
    </div>
  );
}

// ---------- spend ----------

export const money = (amount: number, c: Currency) => `${c.symbol}${amount.toLocaleString("en-AU")}`;

export function SpendSlider({ currency, value, onChange }: { currency: Currency; value: number | null; onChange: (spend: number | null) => void }) {
  const steps = currency.max / currency.step;
  const position = value === null ? steps + 1 : Math.min(steps, Math.round(value / currency.step));
  return (
    <label className="spend">
      Most you'd spend, all up
      <output>{value === null ? "Don't mind" : value === 0 ? "Free things only" : money(value, currency)}</output>
      <input
        type="range" min={0} max={steps + 1} step={1} value={position}
        aria-valuetext={value === null ? "Don't mind" : money(value, currency)}
        style={{ "--fill": `${(position / (steps + 1)) * 100}%` } as React.CSSProperties}
        onChange={(e) => onChange(Number(e.target.value) > steps ? null : Number(e.target.value) * currency.step)}
      />
    </label>
  );
}
