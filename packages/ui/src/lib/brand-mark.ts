export const BRAND_MARK_GRID = 20;

export const BRAND_MARK_BOUNDS = { min: 0.7, max: 19.3 } as const;

export interface BrandMarkCircle {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
}

export const BRAND_MARK_CALYX =
  'M10 18.4C9.55 17.75 9.05 17.25 8.15 16.85C5.25 15.6 3.05 12.85 2.35 9.2C1.95 7.15 1.35 5.85 0.7 5.2C3.35 4.9 5.45 6.5 6.1 9.45C6.8 12.6 8.15 14.3 10 14.85C11.85 14.3 13.2 12.6 13.9 9.45C14.55 6.5 16.65 4.9 19.3 5.2C18.65 5.85 18.05 7.15 17.65 9.2C16.95 12.85 14.75 15.6 11.85 16.85C10.95 17.25 10.45 17.75 10 18.4Z';

export const BRAND_MARK_BERRY: BrandMarkCircle = { cx: 10, cy: 9.2, r: 3.85 };
