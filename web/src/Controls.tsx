/**
 * A variable's control: a slider for a number, a select for a choice. It lives on the canvas as a control card, so it
 * can stand anywhere on the page. A new value reaches bound frames and chart lines at once, in this browser, and the
 * server a moment later, which reruns the cards that depend on it.
 */
import { useRef } from "react";
import { useValue } from "tldraw";
import { READ_ONLY, saveVariable, setValue, values, type Variable } from "./model";

const SEND_EVERY_MS = 120;

export function Control({ page, name, variable }: { page: string; name: string; variable: Variable }) {
  const value = useValue("value", () => values.get()[page]?.[name] ?? variable.value, [page, name]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef<number | string>(value);
  const change = (next: number | string) => {
    setValue(page, name, next);
    latest.current = next;
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      void saveVariable(page, name, latest.current);
    }, SEND_EVERY_MS);
  };
  if (variable.type === "number")
    return (
      <label className="variable">
        <span className="variable-name">{name}</span>
        <input type="range" disabled={READ_ONLY} min={variable.min} max={variable.max} step={variable.step} value={Number(value)} onChange={(e) => change(Number(e.target.value))} onPointerDown={(e) => e.stopPropagation()} />
        <output>{value}</output>
      </label>
    );
  return (
    <label className="variable">
      <span className="variable-name">{name}</span>
      <select disabled={READ_ONLY} value={String(value)} onChange={(e) => change(e.target.value)} onPointerDown={(e) => e.stopPropagation()}>
        {variable.options.map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    </label>
  );
}

