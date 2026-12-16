import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Pipette, Check } from 'lucide-react';

/**
 * 11 hue families x 5 tone steps (pastel/tint -> light -> vibrant -> rich -> deep) = 55 variations.
 */
export const CANVAS_COLOR_COLUMNS: Array<{ name: string; shades: string[] }> = [
  { name: 'Neutral', shades: ['#FFFFFF', '#F1F5F9', '#CBD5E1', '#64748B', '#0F172A'] },
  { name: 'Red', shades: ['#FEF2F2', '#FECACA', '#EF4444', '#DC2626', '#7F1D1D'] },
  { name: 'Orange', shades: ['#FFF7ED', '#FED7AA', '#F97316', '#EA580C', '#7C2D12'] },
  { name: 'Amber', shades: ['#FEF9C3', '#FDE68A', '#F59E0B', '#D97706', '#78350F'] },
  { name: 'Green', shades: ['#F0FDF4', '#BBF7D0', '#22C55E', '#16A34A', '#14532D'] },
  { name: 'Emerald', shades: ['#ECFDF5', '#A7F3D0', '#10B981', '#0D9488', '#134E4A'] },
  { name: 'Sky', shades: ['#F0F9FF', '#BAE6FD', '#0EA5E9', '#0284C7', '#0C4A6E'] },
  { name: 'Blue', shades: ['#EFF6FF', '#BFDBFE', '#3B82F6', '#2563EB', '#1E3A8A'] },
  { name: 'Indigo', shades: ['#EEF2FF', '#C7D2FE', '#6366F1', '#4F46E5', '#1E1B4B'] },
  { name: 'Purple', shades: ['#FAF5FF', '#E9D5FF', '#A855F7', '#9333EA', '#3B0764'] },
  { name: 'Rose', shades: ['#FFF1F2', '#FECDD3', '#F43F5E', '#E11D48', '#881337'] },
];

export const CANVAS_COLOR_PALETTE_FLAT: string[] = CANVAS_COLOR_COLUMNS.flatMap((c) => c.shades);

function normalizeHex(raw: string): string | null {
  const cleaned = raw.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const expanded = cleaned
      .split('')
      .map((ch) => ch + ch)
      .join('');
    return `#${expanded.toUpperCase()}`;
  }
  return null;
}

function isColorDark(hex: string): boolean {
  const norm = normalizeHex(hex);
  if (!norm) return false;
  const r = parseInt(norm.slice(1, 3), 16);
  const g = parseInt(norm.slice(3, 5), 16);
  const b = parseInt(norm.slice(5, 7), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance < 0.55;
}

interface CanvasColorPickerButtonProps {
  mode: 'fill' | 'border' | 'text';
  label: string;
  value: string;
  onChange: (color: string) => void;
  allowTransparent?: boolean;
  recentColors?: string[];
  onRecordRecentColor?: (color: string) => void;
  title?: string;
}

export const CanvasColorPickerButton: React.FC<CanvasColorPickerButtonProps> = ({
  mode,
  label,
  value,
  onChange,
  allowTransparent = true,
  recentColors = [],
  onRecordRecentColor,
  title,
}) => {
  const [open, setOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [hexDraft, setHexDraft] = useState<string>('');
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const isTransparent = !value || value.toLowerCase() === 'transparent' || value.toLowerCase() === 'none';
  const normalizedCurrent = isTransparent ? 'transparent' : normalizeHex(value) || value.toUpperCase();
  const nativeInputValue = normalizeHex(value) || (mode === 'fill' ? '#EEF2FF' : '#4F46E5');

  useEffect(() => {
    if (open) {
      setHexDraft(isTransparent ? '' : normalizedCurrent);
    }
  }, [open, isTransparent, normalizedCurrent]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        popoverRef.current &&
        !popoverRef.current.contains(target) &&
        triggerRef.current &&
        !triggerRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const toggleOpen = () => {
    if (!open && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const popoverW = 292;
      const popoverH = 290;
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - popoverW - 12));
      const top =
        rect.bottom + popoverH + 8 <= window.innerHeight
          ? rect.bottom + 6
          : Math.max(8, rect.top - popoverH - 6);
      setPopoverPos({ top, left });
    }
    setOpen((prev) => !prev);
  };

  const applyColor = (nextColor: string, closeAfter: boolean = false) => {
    onChange(nextColor);
    if (nextColor !== 'transparent' && onRecordRecentColor) {
      onRecordRecentColor(nextColor);
    }
    if (closeAfter) {
      setOpen(false);
    }
  };

  const commitHexDraft = () => {
    const trimmed = hexDraft.trim().toLowerCase();
    if (allowTransparent && (trimmed === '' || trimmed === 'transparent' || trimmed === 'none')) {
      applyColor('transparent');
      return;
    }
    const parsed = normalizeHex(hexDraft);
    if (parsed) {
      applyColor(parsed);
      setHexDraft(parsed);
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggleOpen}
        title={title || `${label} Color`}
        className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-xs font-medium transition shrink-0 ${
          open
            ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-200'
            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700'
        }`}
      >
        {mode === 'fill' && (
          <span
            className="relative w-4 h-4 rounded-sm border border-slate-300 dark:border-slate-600 overflow-hidden shrink-0"
            style={{
              backgroundColor: isTransparent ? '#FFFFFF' : normalizedCurrent,
            }}
          >
            {isTransparent && (
              <span className="absolute inset-0 flex items-center justify-center">
                <span className="w-5 h-[1.5px] bg-rose-500 -rotate-45 block" />
              </span>
            )}
          </span>
        )}

        {mode === 'border' && (
          <span
            className="relative w-4 h-4 rounded-sm shrink-0 bg-white dark:bg-slate-900"
            style={{
              border: isTransparent
                ? '1.5px dashed #94A3B8'
                : `3px solid ${normalizedCurrent}`,
            }}
          >
            {isTransparent && (
              <span className="absolute inset-0 flex items-center justify-center">
                <span className="w-4 h-[1.5px] bg-rose-500 -rotate-45 block" />
              </span>
            )}
          </span>
        )}

        {mode === 'text' && (
          <span className="flex flex-col items-center leading-none shrink-0">
            <span className="text-[11px] font-bold">A</span>
            <span
              className="w-3.5 h-[3px] rounded-full mt-[1px]"
              style={{ backgroundColor: isTransparent ? '#0F172A' : normalizedCurrent }}
            />
          </span>
        )}

        <span>{label}</span>
        <ChevronDown className="w-3 h-3 opacity-60" />
      </button>

      {open && (
        <div
          ref={popoverRef}
          style={{ top: popoverPos.top, left: popoverPos.left }}
          onMouseDown={(e) => e.stopPropagation()}
          className="fixed z-[70] w-[292px] rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-3 space-y-2.5 text-xs select-none"
        >
          {/* Header */}
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
              {label} Color
            </span>
            <div className="flex items-center gap-1.5">
              {allowTransparent && (
                <button
                  type="button"
                  onClick={() => applyColor('transparent', true)}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] font-medium transition ${
                    isTransparent
                      ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                  title="Set transparent / no color"
                >
                  <span className="relative w-3 h-3 rounded-[2px] border border-slate-300 bg-white overflow-hidden">
                    <span className="absolute inset-0 flex items-center justify-center">
                      <span className="w-4 h-[1.5px] bg-rose-500 -rotate-45 block" />
                    </span>
                  </span>
                  <span>None</span>
                </button>
              )}
              <span className="font-mono text-[10px] text-slate-400">
                {isTransparent ? 'none' : normalizedCurrent}
              </span>
            </div>
          </div>

          {/* 11 x 5 Shade Matrix (55 curated color variations) */}
          <div className="grid grid-cols-11 gap-1">
            {[0, 1, 2, 3, 4].map((rowIdx) =>
              CANVAS_COLOR_COLUMNS.map((col) => {
                const hex = col.shades[rowIdx];
                const isActive = !isTransparent && normalizedCurrent === hex.toUpperCase();
                return (
                  <button
                    key={`${col.name}-${rowIdx}`}
                    type="button"
                    onClick={() => applyColor(hex, true)}
                    title={`${col.name} ${hex}`}
                    className={`relative w-5 h-5 rounded-md border transition hover:scale-110 hover:z-10 flex items-center justify-center ${
                      isActive
                        ? 'ring-2 ring-indigo-500 ring-offset-1 dark:ring-offset-slate-900 border-indigo-600'
                        : 'border-slate-200/90 dark:border-slate-700/80'
                    }`}
                    style={{ backgroundColor: hex }}
                  >
                    {isActive && (
                      <Check
                        className={`w-3 h-3 ${
                          isColorDark(hex) ? 'text-white' : 'text-slate-900'
                        }`}
                        strokeWidth={3}
                      />
                    )}
                  </button>
                );
              })
            )}
          </div>

          {/* Recent Colors (if any) */}
          {recentColors.length > 0 && (
            <div className="space-y-1 pt-1 border-t border-slate-100 dark:border-slate-800">
              <div className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
                Recent
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {recentColors.slice(0, 10).map((hex) => {
                  const isActive = !isTransparent && normalizedCurrent === hex.toUpperCase();
                  return (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => applyColor(hex, true)}
                      title={hex}
                      className={`w-5 h-5 rounded-full border transition hover:scale-110 ${
                        isActive
                          ? 'ring-2 ring-indigo-500 ring-offset-1 dark:ring-offset-slate-900 border-indigo-600'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  );
                })}
              </div>
            </div>
          )}

          {/* Custom Color Spectrum Picker + Hex Input */}
          <div className="flex items-center gap-2 pt-1.5 border-t border-slate-100 dark:border-slate-800">
            <label
              className="relative inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer shrink-0"
              title="Open full custom color wheel"
            >
              <Pipette className="w-3.5 h-3.5 text-indigo-500" />
              <span className="text-[11px] font-medium text-slate-700 dark:text-slate-200">
                Custom
              </span>
              <input
                type="color"
                value={nativeInputValue}
                onChange={(e) => {
                  const next = e.target.value.toUpperCase();
                  setHexDraft(next);
                  applyColor(next, false);
                }}
                className="sr-only"
              />
            </label>

            <input
              type="text"
              value={hexDraft}
              onChange={(e) => {
                const raw = e.target.value;
                setHexDraft(raw);
                const parsed = normalizeHex(raw);
                if (parsed) {
                  applyColor(parsed, false);
                }
              }}
              onBlur={commitHexDraft}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  commitHexDraft();
                  setOpen(false);
                }
              }}
              placeholder="#4F46E5"
              className="flex-1 min-w-0 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono text-[11px] text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
            />
          </div>
        </div>
      )}
    </>
  );
};
