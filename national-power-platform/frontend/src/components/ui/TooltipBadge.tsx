'use client';

import React, { useState, useRef } from 'react';
import { createPortal } from 'react-dom';

interface TooltipBadgeProps {
  content: string;
}

interface TooltipCoords {
  top: number;
  left: number;
  placement: 'top' | 'bottom';
}

/**
 * Inline question-mark badge that renders its hover explanation in a viewport-fixed
 * portal so it is never clipped by parent `overflow-hidden` or scrollable containers.
 */
export const TooltipBadge: React.FC<TooltipBadgeProps> = ({ content }) => {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const [coords, setCoords] = useState<TooltipCoords | null>(null);

  const showTooltip = () => {
    const el = triggerRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const tooltipWidth = 232;
    const margin = 12;
    const rawLeft = rect.left + rect.width / 2;
    const clampedLeft = Math.max(
      tooltipWidth / 2 + margin,
      Math.min(window.innerWidth - tooltipWidth / 2 - margin, rawLeft)
    );
    const placeBelow = rect.top < 110;
    setCoords({
      left: clampedLeft,
      top: placeBelow ? rect.bottom + 8 : rect.top - 8,
      placement: placeBelow ? 'bottom' : 'top',
    });
  };

  const hideTooltip = () => setCoords(null);

  return (
    <span
      ref={triggerRef}
      onMouseEnter={showTooltip}
      onMouseLeave={hideTooltip}
      onFocus={showTooltip}
      onBlur={hideTooltip}
      onClick={(e) => e.stopPropagation()}
      className="relative inline-flex items-center ml-1.5 align-baseline cursor-help"
    >
      <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-slate-200 text-[10px] font-bold text-slate-600 hover:bg-[#500b50] hover:text-white transition">
        ?
      </span>

      {coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <span
            role="tooltip"
            style={{
              position: 'fixed',
              left: `${coords.left}px`,
              top: `${coords.top}px`,
              transform:
                coords.placement === 'top' ? 'translate(-50%, -100%)' : 'translate(-50%, 0)',
              zIndex: 9999,
            }}
            className="pointer-events-none w-58 rounded-lg bg-slate-900 px-2.5 py-2 text-[11px] font-normal normal-case leading-snug text-white shadow-xl text-center"
          >
            {content}
          </span>,
          document.body
        )}
    </span>
  );
};
