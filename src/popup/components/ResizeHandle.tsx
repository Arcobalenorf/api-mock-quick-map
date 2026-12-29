import { t } from "../../i18n";
import { useLayoutEffect, useRef, useState } from "react";

const key = "apiMock.listWidth";
const minimum = 318;
const initial = (available: number) => Math.max(357, Math.min(495, Math.round(available * 0.34)));

function readWidth() {
  try {
    const saved = Number(localStorage.getItem(key));
    if (Number.isFinite(saved) && saved >= minimum) return saved;
  } catch {
    /* A session-only split still works. */
  }
  return null;
}

// Only the handle rerenders while dragging. CSS owns the two pane sizes.
export function ResizeHandle() {
  const handle = useRef<HTMLDivElement>(null);
  const pointerOffset = useRef<number | null>(null);
  const [space, setSpace] = useState({ available: 0, max: 600 });
  const [preferred, setPreferred] = useState(readWidth);
  const width = Math.round(Math.min(space.max, Math.max(minimum, preferred ?? initial(space.available))));
  useLayoutEffect(() => {
    const node = handle.current;
    const area = node?.parentElement;
    if (!area || !node) return;
    const measure = () => {
      const available = area.clientWidth;
      const max = Math.max(minimum, Math.min(660, available - node.offsetWidth - 390));
      setSpace((prev) => (prev.max === max && prev.available === available ? prev : { available, max }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => {
      observer.disconnect();
      area.style.removeProperty("--split-width");
    };
  }, []);
  useLayoutEffect(() => {
    handle.current?.parentElement?.style.setProperty("--split-width", width + "px");
  }, [width]);
  const change = (pixels: number | null, persist: boolean) => {
    const value = pixels === null ? null : Math.round(Math.min(space.max, Math.max(minimum, pixels)));
    setPreferred(value);
    if (!persist) return;
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, String(value));
    } catch {
      /* Use the chosen width for the current view. */
    }
  };
  return (
    <div
      ref={handle}
      className="split-handle"
      role="separator"
      tabIndex={0}
      aria-label={t("调整请求列表宽度")}
      aria-orientation="vertical"
      aria-controls="request-list"
      aria-valuenow={width}
      aria-valuemin={minimum}
      aria-valuemax={space.max}
      aria-valuetext={width + t(" 像素")}
      title={t("拖动调整列表宽度，双击恢复默认宽度")}
      onDoubleClick={() => change(null, true)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 48 : 16;
        if (event.key === "ArrowLeft") change(width - step, true);
        else if (event.key === "ArrowRight") change(width + step, true);
        else if (event.key === "Home") change(minimum, true);
        else if (event.key === "End") change(space.max, true);
        else if (event.key === "Enter") change(null, true);
        else return;
        event.preventDefault();
      }}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        const node = event.currentTarget;
        node.setPointerCapture(event.pointerId);
        pointerOffset.current = event.clientX - width;
        node.classList.add("dragging");
      }}
      onPointerMove={(event) => {
        if (pointerOffset.current !== null && event.currentTarget.hasPointerCapture(event.pointerId))
          change(event.clientX - pointerOffset.current, false);
      }}
      onPointerUp={(event) => {
        if (pointerOffset.current !== null && event.currentTarget.hasPointerCapture(event.pointerId))
          change(event.clientX - pointerOffset.current, true);
      }}
      onLostPointerCapture={(event) => {
        pointerOffset.current = null;
        event.currentTarget.classList.remove("dragging");
      }}
    />
  );
}
