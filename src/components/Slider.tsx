import React, { useEffect, useRef, useState } from 'react';

interface SliderProps extends React.InputHTMLAttributes<HTMLInputElement> {
  displayValue?: string | number;
  formatValue?: (value: number) => string | number;
}

const THUMB_WIDTH = 56;
const HOVER_IDLE_MS = 500;

export const Slider: React.FC<SliderProps> = ({ displayValue, formatValue, className = '', style, onMouseMove, onMouseLeave, onMouseDown, ...props }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hoverState, setHoverState] = useState<{ x: number; value: number } | null>(null);

  const min = parseFloat(String(props.min ?? 0));
  const max = parseFloat(String(props.max ?? 100));
  const val = parseFloat(String(props.value ?? props.defaultValue ?? min));
  const frac = max > min ? Math.min(Math.max((val - min) / (max - min), 0), 1) : 0;

  const clearHover = () => {
    if (hoverTimerRef.current !== null) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverState(null);
  };

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  const handleMouseMove = (e: React.MouseEvent<HTMLInputElement>) => {
    onMouseMove?.(e);
    if (hoverTimerRef.current !== null) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverState(null);

    const input = inputRef.current;
    if (!input || max <= min || props.disabled) return;
    const rect = input.getBoundingClientRect();
    if (rect.width <= 0) return;

    const x = Math.min(Math.max(e.clientX - rect.left, 0), rect.width);
    const usableWidth = rect.width - THUMB_WIDTH;
    const hoverFrac = usableWidth > 0
      ? Math.min(Math.max((e.clientX - rect.left - THUMB_WIDTH / 2) / usableWidth, 0), 1)
      : Math.min(Math.max(x / rect.width, 0), 1);

    const rawVal = min + hoverFrac * (max - min);
    let snappedVal = rawVal;
    const stepProp = props.step;
    const stepNum = stepProp !== undefined && stepProp !== 'any' ? parseFloat(String(stepProp)) : 1;
    if (stepProp !== 'any' && Number.isFinite(stepNum) && stepNum > 0) {
      snappedVal = min + Math.round((rawVal - min) / stepNum) * stepNum;
      snappedVal = Math.min(Math.max(snappedVal, min), max);
      const stepStr = String(stepProp ?? 1);
      const decimals = stepStr.includes('.') ? stepStr.split('.')[1].length : 0;
      snappedVal = Number(snappedVal.toFixed(decimals));
    }

    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null;
      setHoverState({ x, value: snappedVal });
    }, HOVER_IDLE_MS);
  };

  const handleMouseLeave = (e: React.MouseEvent<HTMLInputElement>) => {
    onMouseLeave?.(e);
    clearHover();
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLInputElement>) => {
    onMouseDown?.(e);
    clearHover();
  };

  const hoverDisplay = hoverState !== null
    ? (formatValue ? formatValue(hoverState.value) : hoverState.value)
    : null;

  return (
    <div
      className={`slider-wrapper ${className}`.trim()}
      style={{ ...style, ['--slider-frac' as string]: frac }}
      draggable={false}
      onDragStart={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <input
        ref={inputRef}
        type="range"
        draggable={false}
        onDragStart={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onMouseDown={handleMouseDown}
        {...props}
      />
      {hoverState !== null && hoverDisplay !== null && hoverDisplay !== undefined && (
        <span
          className="slider-hover-display"
          style={{ left: `${hoverState.x}px` }}
          aria-hidden="true"
        >
          {hoverDisplay}
        </span>
      )}
      {displayValue !== undefined && displayValue !== null && (
        <span className="slider-value-display">{displayValue}</span>
      )}
    </div>
  );
};
