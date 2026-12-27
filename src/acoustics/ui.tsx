import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

/** A number with a real minus sign, and without one before zero. */
export const fixed = (value: number, digits = 0) => {
  const text = value.toFixed(digits);
  return text.replace("-", Number(text) === 0 ? "" : "−");
};

/** A titled group of rows, as in the Settings app. */
export function Group({
  title,
  action,
  note,
  children,
}: {
  title?: string;
  action?: ReactNode;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="section">
      {(title || action) && (
        <header>
          <h2>{title}</h2>
          {action}
        </header>
      )}
      <div className="group">{children}</div>
      {note && <p className="note">{note}</p>}
    </section>
  );
}

/** A label with a value that cannot be changed here. */
export const Fact = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <div className="row">
    <span>{label}</span>
    <span className="value">{children}</span>
  </div>
);

export function Choice<T extends string | number>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: readonly (readonly [value: NoInfer<T>, text: string])[];
  onChange(value: NoInfer<T>): void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="row">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          const chosen = options.find(([v]) => String(v) === e.target.value);
          if (chosen) onChange(chosen[0]);
        }}
      >
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}

export function Toggle({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange(checked: boolean): void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="row">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="checkbox"
        // WebKit draws this as the system's own switch.
        {...{ switch: "" }}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
    </div>
  );
}

/** Keeps what is being typed until it is a number within the limits. */
export function NumberInput({
  label,
  value,
  onChange,
  min,
  max,
  step = "any",
}: {
  label: string;
  value: number;
  onChange(value: number): void;
  min?: number;
  max?: number;
  step?: number | "any";
}) {
  const [draft, setDraft] = useState<string>();
  return (
    <input
      type="number"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={draft ?? value}
      onChange={(e) => {
        setDraft(e.target.value);
        const number = e.target.valueAsNumber;
        if (
          Number.isFinite(number) &&
          number >= (min ?? number) &&
          number <= (max ?? number)
        )
          onChange(number);
      }}
      onBlur={() => setDraft(undefined)}
    />
  );
}

export const NumberRow = ({
  unit,
  ...field
}: Parameters<typeof NumberInput>[0] & { unit?: string }) => (
  <div className="row">
    <span>{field.label}</span>
    <span className="quantity">
      <NumberInput {...field} />
      {unit && <span>{unit}</span>}
    </span>
  </div>
);

export function TextRow({
  label,
  value,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string;
  onChange(value: string): void;
}) {
  const id = useId();
  return (
    <div className="row">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export const ActionRow = ({
  children,
  onClick,
  disabled,
  destructive,
}: {
  children: ReactNode;
  onClick(): void;
  disabled?: boolean;
  destructive?: boolean;
}) => (
  <button
    type="button"
    className={destructive ? "row action destructive" : "row action"}
    disabled={disabled}
    onClick={onClick}
  >
    {children}
  </button>
);

/** Opens the file picker of the system. */
export const FileRow = ({
  children,
  accept,
  onFile,
  disabled,
}: {
  children: ReactNode;
  accept: string;
  onFile(file: File): void;
  disabled?: boolean;
}) => (
  <label className="row action">
    {children}
    <input
      type="file"
      accept={accept}
      disabled={disabled}
      onChange={(e) => {
        const file = e.target.files?.[0];
        if (file) onFile(file);
        e.target.value = "";
      }}
    />
  </label>
);

/** A segmented control. */
export const Segments = <T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: readonly NoInfer<T>[];
  value: T;
  onChange(value: NoInfer<T>): void;
  disabled?: boolean;
}) => (
  <fieldset className="segments" aria-label={label} disabled={disabled}>
    {options.map((option) => (
      <button
        type="button"
        key={option}
        aria-pressed={option === value}
        onClick={() => onChange(option)}
      >
        {option}
      </button>
    ))}
  </fieldset>
);

/** A message in front of everything else. Without `actions` it only has to be read. */
export function Alert({
  title,
  detail,
  action,
  destructive,
  onAction,
  onClose,
}: {
  title: string;
  detail?: string;
  /** What the second button does. */
  action?: string;
  destructive?: boolean;
  onAction?(): void;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
    // Otherwise the first button would look as if it had been chosen.
    dialog.current?.focus();
  }, []);
  return (
    <dialog
      ref={dialog}
      role="alertdialog"
      tabIndex={-1}
      className="alert"
      onClose={onClose}
    >
      <h2>{title}</h2>
      {detail && <p>{detail}</p>}
      <form method="dialog">
        <button type="submit">{action ? "キャンセル" : "OK"}</button>
        {action && (
          <button
            type="submit"
            className={destructive ? "destructive" : undefined}
            onClick={onAction}
          >
            {action}
          </button>
        )}
      </form>
    </dialog>
  );
}

/** A level between −80 dB and full scale. */
export const LevelBar = ({ label, db }: { label: string; db: number }) => (
  <meter
    aria-label={label}
    min={-80}
    max={0}
    value={Math.min(0, Math.max(-80, db))}
  />
);

/** A value that changes many times a second. Only the components that show it are drawn again. */
export class Signal<T> {
  value: T;
  private listeners = new Set<() => void>();
  constructor(value: T) {
    this.value = value;
  }
  set(value: T) {
    this.value = value;
    for (const listener of this.listeners) listener();
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
}
export const useSignal = <T,>(signal: Signal<T>) =>
  useSyncExternalStore(signal.subscribe, () => signal.value);

const lightScreen = () => matchMedia("(prefers-color-scheme: light)");
const watchScreen = (changed: () => void) => {
  const screen = lightScreen();
  screen.addEventListener("change", changed);
  return () => screen.removeEventListener("change", changed);
};
/** Whether the device shows light screens. For pictures that cannot take their colours from the style sheet. */
export const useLight = () =>
  useSyncExternalStore(watchScreen, () => lightScreen().matches);

/** The width of an element in CSS pixels, so that a drawing can use real sizes. */
export function useWidth() {
  const [width, setWidth] = useState(0);
  const ref = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(entry.contentRect.width)
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}
