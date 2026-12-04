// An optional end date: a date Input with a ✕ that empties it (native date
// pickers have no clear of their own) and, given `min` (the start), refuses
// a day before it: the picker greys those days out and the field says why.
import { Input } from "@heroui/input";

export function ClearFieldButton({ show, onClear, label = "Clear" }: { show: boolean; onClear: () => void; label?: string }) {
  if (!show) return null;
  return (
    <button type="button" aria-label={label} title={label} className="shrink-0 text-default-500 hover:text-default-800 text-base leading-none px-1" onClick={onClear}>
      ✕
    </button>
  );
}

/** Whether an optional end date is before its start (both "YYYY-MM-DD"; blank never is). */
export function endsBeforeStart(start: string | null | undefined, end: string | null | undefined): boolean {
  return !!start && !!end && end < start;
}

export function EndDateInput({
  label,
  value,
  onChange,
  min,
  description,
  size,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  /** The start: an end before it is refused. */
  min?: string | null;
  description?: string;
  size?: "sm" | "md" | "lg";
}) {
  const invalid = endsBeforeStart(min, value);
  return (
    <Input
      label={label}
      type="date"
      size={size}
      placeholder=" "
      value={value}
      min={min ?? undefined}
      onValueChange={onChange}
      isInvalid={invalid}
      errorMessage={invalid ? "Must be on or after the start date" : undefined}
      description={description}
      // Safari gives date inputs a wide minimum; let it shrink so the ✕ stays in the box.
      classNames={{ input: "min-w-0", innerWrapper: "min-w-0" }}
      endContent={<ClearFieldButton show={!!value} label="Clear the date" onClear={() => onChange("")} />}
    />
  );
}
