"use client";

import { useExtraCopy } from "@/lib/ui/site-copy-context";
import type { RoomLayout } from "@/lib/ui/empty-room-layout";
import styles from "./RoomTypesetting.module.css";

type Position = { x: number; y: number };
type Fields = Position & Omit<RoomLayout, "align">;

export function RoomTypesetting({
  layout,
  position,
  vertical,
  pinned,
  onChange,
  onMove,
  onReset,
}: Readonly<{
  layout: RoomLayout;
  position: Position;
  vertical: boolean;
  pinned: boolean;
  onChange: (layout: RoomLayout) => void;
  onMove: (position: Position) => void;
  onReset: () => void;
}>) {
  const copy = useExtraCopy("wanderExtra");
  const values: Fields = { ...layout, x: position.x, y: position.y };
  const alignment = vertical ? copy.vertical : copy.horizontal;
  function slider(field: keyof Fields, label: string, min: number, max: number, unit: string) {
    const value = values[field];
    const display = `${value}${unit}`;
    return (
      <label>
        <span>{label}</span>
        <span aria-hidden="true">{display}</span>
        <input
          type="range"
          aria-label={label}
          aria-valuetext={display}
          min={min}
          max={max}
          value={value}
          step={1}
          onChange={(event) => {
            const next = event.currentTarget.valueAsNumber;
            if (field === "x" || field === "y")
              onMove({ x: position.x, y: position.y, [field]: next });
            else onChange({ ...layout, [field]: next });
          }}
        />
      </label>
    );
  }
  return (
    <div className={styles.controls}>
      {slider("size", copy.size, 50, 200, "%")}
      {slider("wrap", vertical ? copy.column : copy.wrap, 4, 40, copy.chars)}
      {slider("leading", copy.leading, 100, 250, "%")}
      {slider("tracking", copy.tracking, 0, 50, "%")}
      {!pinned && slider("x", copy.x, 40, 960, "")}
      {!pinned && slider("y", copy.y, 40, 710, "")}
      <label>
        {copy.align}
        <select
          value={layout.align}
          onChange={(event) =>
            onChange({ ...layout, align: event.currentTarget.value as RoomLayout["align"] })
          }
        >
          <option value="start">{alignment.start}</option>
          <option value="center">{alignment.center}</option>
          <option value="end">{alignment.end}</option>
        </select>
      </label>
      <button type="button" onClick={onReset}>
        {copy.reset}
      </button>
    </div>
  );
}
