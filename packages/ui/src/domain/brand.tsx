import { cn } from 'cn';

import {
  BRAND_MARK_BERRY,
  BRAND_MARK_CALYX,
  BRAND_MARK_GRID,
} from '#lib/brand-mark';

function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox={`0 0 ${String(BRAND_MARK_GRID)} ${String(BRAND_MARK_GRID)}`} aria-hidden className={cn('size-5 shrink-0', className)}>
      <circle cx={BRAND_MARK_BERRY.cx} cy={BRAND_MARK_BERRY.cy} r={BRAND_MARK_BERRY.r} className="fill-brand-fruit" />
      <path d={BRAND_MARK_CALYX} className="fill-brand-calyx" />
    </svg>
  );
}

function Brand() {
  return (
    <span className="flex items-center gap-2">
      <BrandMark />
      <span className="text-lg font-extrabold tracking-tight text-foreground">Physalis</span>
    </span>
  );
}

export { Brand, BrandMark };
