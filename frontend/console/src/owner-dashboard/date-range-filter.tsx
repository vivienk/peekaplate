// Overview date filter, laid out like an analytics range picker: a button showing the chosen preset
// and dates, then a panel with presets on the left, Start/End date fields on the right, and Cancel
// and Apply. Nothing changes until Apply; Cancel, Escape and clicking outside keep the old range.
// Built from existing parts: the dashboard Btn, the design-system TextField and the chevron icon.
import { ownerReportCalendarDay } from '@peekaplate/contracts/owner-report';
import { useEffect, useId, useRef, useState } from 'react';
import { TextField } from '../foundations/TextField';
import chevron from './assets/icons/angle-small-down.svg';
import { Btn } from './controls';
import {
  customRange,
  DATE_PRESETS,
  type DatePreset,
  type DateRange,
  formatRange,
  presetLabel,
  presetRange,
} from './date-range';

export function DateRangeFilter({
  value,
  onApply,
  onClear,
  maxDays,
  now = new Date(),
}: {
  value: DateRange | null;
  onApply: (range: DateRange) => void;
  onClear?: (() => void) | undefined;
  maxDays?: number | undefined;
  /** Injected in tests; defaults to the current time. */
  now?: Date;
}) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [preset, setPreset] = useState<DateRange['preset'] | 'latest'>(value?.preset ?? 'latest');
  const [start, setStart] = useState(value?.start ?? '');
  const [end, setEnd] = useState(value?.end ?? '');
  const boxRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const today = ownerReportCalendarDay(now);
  const draft = customRange(start, end, now);
  const error =
    preset === 'latest'
      ? undefined
      : draft
        ? maxDays !== undefined && Date.parse(end) - Date.parse(start) >= maxDays * 86_400_000
          ? `Choose ${maxDays} days or fewer.`
          : undefined
        : !start || !end
          ? 'Enter a start and end date.'
          : end > today
            ? 'The end date cannot be in the future.'
            : 'The start date must be on or before the end date.';

  const reset = () => {
    setPreset(value?.preset ?? 'latest');
    setStart(value?.start ?? '');
    setEnd(value?.end ?? '');
  };
  const close = (refocus = true) => {
    setOpen(false);
    reset();
    if (refocus) triggerRef.current?.focus();
  };
  const pick = (id: DatePreset) => {
    const range = presetRange(id, now);
    setPreset(id);
    setStart(range.start);
    setEnd(range.end);
  };
  const apply = () => {
    if (error) return;
    if (preset === 'latest') onClear?.();
    else if (draft) onApply({ ...draft, preset });
    setOpen(false);
    triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (!boxRef.current?.contains(event.target as Node)) close(false);
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  });

  return (
    // Escape closes from anywhere in the filter, including the button that opened it.
    <div
      className="drf"
      ref={boxRef}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.preventDefault();
          close();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="drf__trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={`${uid}-panel`}
        onClick={() => {
          if (open) close();
          else {
            reset();
            setOpen(true);
          }
        }}
      >
        <span className="drf__preset">{value ? presetLabel(value.preset) : 'Latest report'}</span>
        {value && <span className="drf__dates">{formatRange(value)}</span>}
        <img src={chevron} alt="" width={16} height={16} />
      </button>
      {open && (
        <div
          className="drf__panel"
          id={`${uid}-panel`}
          role="dialog"
          aria-label="Choose a date range"
        >
          <fieldset className="drf__presets">
            <legend className="drf__sr">Date range</legend>
            {onClear && (
              <label className="drf__option">
                <input
                  type="radio"
                  name={`${uid}-preset`}
                  value="latest"
                  checked={preset === 'latest'}
                  onChange={() => setPreset('latest')}
                />
                Latest report
              </label>
            )}
            {[...DATE_PRESETS, { id: 'custom', label: 'Custom' } as const].map((option) => (
              <label key={option.id} className="drf__option">
                <input
                  type="radio"
                  name={`${uid}-preset`}
                  value={option.id}
                  checked={preset === option.id}
                  onChange={() => (option.id === 'custom' ? setPreset('custom') : pick(option.id))}
                />
                {option.label}
              </label>
            ))}
          </fieldset>
          <div className="drf__custom">
            <div className="drf__dates-row">
              <TextField
                type="date"
                label="Start date"
                value={start}
                max={end || today}
                onChange={(event) => {
                  setPreset('custom');
                  setStart(event.target.value);
                }}
              />
              <TextField
                type="date"
                label="End date"
                value={end}
                min={start || undefined}
                max={today}
                onChange={(event) => {
                  setPreset('custom');
                  setEnd(event.target.value);
                }}
              />
            </div>
            <p className="drf__note" role={error ? 'alert' : undefined}>
              {error ??
                (onClear
                  ? 'Dates are in Pacific time (San Francisco). Today shows settled activity so far.'
                  : 'Dates are in Pacific time (San Francisco). Each day runs from midnight to midnight.')}
            </p>
            <div className="drf__foot">
              <Btn kind="text" size="md" type="button" onClick={() => close()}>
                Cancel
              </Btn>
              <Btn
                kind="primary"
                size="md"
                type="button"
                disabled={Boolean(error) || (preset === 'latest' && !value)}
                onClick={apply}
              >
                Apply
              </Btn>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
