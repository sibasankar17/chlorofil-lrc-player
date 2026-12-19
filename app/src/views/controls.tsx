/** Form rows for the cards' settings views and the stage's options: a label with one control. */
import type { ReactNode } from "react";

const FIELD = "rounded-md border border-input bg-background px-2 py-1 text-sm";

/** One settings row: the label, the control and, under it, what the setting does. */
export function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-1.5 text-sm">
      <span className="flex min-w-0 flex-col">
        <span className="font-medium">{label}</span>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

export function Select<T extends string>({
  value,
  options,
  names,
  disabled,
  label,
  onPick,
}: {
  value: T;
  options: readonly T[];
  names?: Partial<Record<T, string>>;
  disabled?: boolean;
  label?: string;
  onPick: (value: T) => void;
}) {
  return (
    <select
      value={value}
      disabled={disabled}
      aria-label={label}
      onChange={(event) => {
        onPick(event.target.value as T);
      }}
      className={`${FIELD} capitalize`}
    >
      {options.map((option) => (
        <option key={option} value={option}>
          {names?.[option] ?? option}
        </option>
      ))}
    </select>
  );
}

export function Toggle({
  on,
  disabled,
  label,
  onChange,
}: {
  on: boolean;
  disabled?: boolean;
  label?: string;
  onChange: (on: boolean) => void;
}) {
  return (
    <input
      type="checkbox"
      checked={on}
      disabled={disabled}
      aria-label={label}
      onChange={(event) => {
        onChange(event.target.checked);
      }}
      className="h-4 w-4 rounded border-input text-primary focus:ring-ring"
    />
  );
}

/** A number with its unit, changed by a slider. */
export function Slider({
  value,
  min,
  max,
  step,
  unit = "",
  disabled,
  label,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  disabled?: boolean;
  label?: string;
  onChange: (value: number) => void;
}) {
  return (
    <span className="flex items-center gap-2">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={label}
        onChange={(event) => {
          onChange(Number(event.target.value));
        }}
        className="h-1.5 w-28 cursor-pointer accent-primary sm:h-1 sm:w-36"
      />
      <span className="w-14 text-right text-xs tabular-nums text-muted-foreground">
        {value > 0 && min < 0 ? "+" : ""}
        {value.toFixed(step < 1 ? 2 : 0).replace(/\.?0+$/, "") || "0"}
        {unit}
      </span>
    </span>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col">
      <h4 className="border-b border-border pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h4>
      {children}
    </section>
  );
}

/** A row of exclusive choices. */
export function Choice<T extends string>({
  label,
  options,
  value,
  names,
  onPick,
}: {
  label: string;
  options: readonly T[];
  value: T;
  names?: Partial<Record<T, string>>;
  onPick: (option: T) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={label}>
      <span className="mr-1 text-xs text-muted-foreground">{label}</span>
      {options.map((option) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={option === value}
          onClick={() => {
            onPick(option);
          }}
          className={`rounded-full px-2.5 py-0.5 text-xs capitalize ${
            option === value
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-muted-foreground hover:text-foreground"
          }`}
        >
          {names?.[option] ?? option}
        </button>
      ))}
    </div>
  );
}
