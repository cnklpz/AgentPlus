import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useFloatingMenu, useListNav, usePopover } from "../hooks";
import { t } from "../i18n";
import { scrub } from "../privacy";
import { Icon } from "./icons";

export interface DropdownOption {
  value: string;
  label: string;
  hint?: string;
  icon?: ReactNode;
  /** Section heading, shown above the first option of each group. */
  group?: string;
}

interface Props {
  value: string;
  options: DropdownOption[];
  onChange: (v: string) => void;
  disabled?: boolean;
  label?: string;
  /** Tallest the menu may grow (default 280). */
  maxHeight?: number;
}

/**
 * A styled replacement for <select>: keyboard and outside-click aware. The menu is
 * fixed-positioned so scrolling containers (dialogs, side panels) never clip it, and it
 * opens upwards when there is no room below.
 */
export function Dropdown({ value, options, onChange, disabled, label, maxHeight = 280 }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const nav = useListNav(options.length);
  const cur = options.find((o) => o.value === value);

  // Start on the chosen option.
  useEffect(() => { if (open) nav.setHi(Math.max(0, options.findIndex((o) => o.value === value))); }, [open]);
  usePopover(open, () => setOpen(false), [root], { scroll: true, resize: true });
  const groups = new Set(options.map((o) => o.group).filter(Boolean)).size;
  const float = useFloatingMenu(root, nav.list, open, options.length * 44 + groups * 28 + 12, { maxHeight });

  const pick = (v: string) => { onChange(v); setOpen(false); };

  return (
    <div className="dd" ref={root}>
      <button
        type="button"
        className={`dd-btn${open ? " open" : ""}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) { e.preventDefault(); setOpen(true); return; }
          if (!open || nav.onKey(e)) return;
          if (e.key === "Enter") { e.preventDefault(); const o = options[nav.hi]; if (o) pick(o.value); else setOpen(false); }
        }}
      >
        <span className="dd-cur minw0">{cur?.icon}<span className="ellipsis">{cur?.label ?? value}</span></span>
        <Icon.chevron />
      </button>
      {open && float && (
        <div ref={nav.list} className={`dd-menu dd-float${float.up ? " up" : ""}`} role="listbox" style={float.style}>
          {options.map((o, i) => [
            o.group && o.group !== options[i - 1]?.group && <div key={`g:${o.group}`} className="dd-group tiny muted">{o.group}</div>,
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === value}
              className={`dd-item${i === nav.hi ? " hi" : ""}${o.value === value ? " sel" : ""}`}
              onMouseEnter={() => nav.setHi(i)}
              onClick={() => pick(o.value)}
            >
              {o.icon}
              <span className="grow minw0">
                <span className="block ellipsis">{o.label}</span>
                {o.hint && <span className="block tiny muted ellipsis">{scrub(o.hint)}</span>}
              </span>
              {o.value === value && <Icon.check size={13} sw={2.6} />}
            </button>,
          ])}
        </div>
      )}
    </div>
  );
}

interface MultiProps extends Omit<Props, "value" | "onChange"> {
  /** The chosen values, in the order they were picked. */
  values: string[];
  onChange: (v: string[]) => void;
  /** Shown on the button while nothing is chosen. */
  placeholder: string;
}

/** A Dropdown for several values: it stays open while picking and numbers the chosen ones. */
export function MultiDropdown({ values, options, onChange, disabled, label, placeholder, maxHeight = 280 }: MultiProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const nav = useListNav(options.length);
  useEffect(() => { if (open) nav.setHi(0); }, [open]);
  usePopover(open, () => setOpen(false), [root], { scroll: true, resize: true });
  const float = useFloatingMenu(root, nav.list, open, options.length * 44 + 12, { maxHeight });

  const toggle = (v: string) => onChange(values.includes(v) ? values.filter((x) => x !== v) : [...values, v]);
  const id = useId();
  // An option can leave the list when it is unticked (a provider that is gone).
  const hi = Math.min(nav.hi, options.length - 1);
  const names = values.map((v) => options.find((o) => o.value === v)?.label ?? v);

  return (
    <div className="dd" ref={root}>
      <button
        type="button"
        className={`dd-btn${open ? " open" : ""}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open && hi >= 0 ? `${id}-${hi}` : undefined}
        aria-label={[label, names.join(t("common.listSep")) || placeholder].filter(Boolean).join(" ")}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) { e.preventDefault(); setOpen(true); return; }
          if (open && e.key === "Tab") { setOpen(false); return; }
          if (!open || nav.onKey(e)) return;
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); const o = options[hi]; if (o) toggle(o.value); }
        }}
      >
        <span className="dd-cur minw0"><span className={`ellipsis${names.length ? "" : " muted"}`}>{names.length ? names.join(t("common.listSep")) : placeholder}</span></span>
        <Icon.chevron />
      </button>
      {open && float && (
        <div ref={nav.list} className={`dd-menu dd-float${float.up ? " up" : ""}`} id={id} role="listbox" aria-multiselectable="true" aria-label={label} style={float.style}>
          {options.map((o, i) => {
            const at = values.indexOf(o.value);
            return (
              <button
                key={o.value}
                type="button"
                id={`${id}-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={at >= 0}
                className={`dd-item${i === hi ? " hi" : ""}${at >= 0 ? " sel" : ""}`}
                onMouseEnter={() => nav.setHi(i)}
                // The focus stays on the button, which handles the keys.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => toggle(o.value)}
              >
                {o.icon}
                <span className="grow minw0">
                  <span className="block ellipsis">{o.label}</span>
                  {o.hint && <span className="block tiny muted ellipsis">{scrub(o.hint)}</span>}
                </span>
                <span className="dd-order" aria-hidden="true">{at >= 0 ? at + 1 : ""}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
