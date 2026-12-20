/**
 * The prediction maths, kept free of database code so it can be unit-tested.
 * Data-driven, not AI: a straight-line fit of moisture against time, adjusted by the weather forecast.
 */

export interface Point {
  hours: number; // hours since the first point
  pct: number;   // soil moisture %
}

export interface LineFit {
  slope: number;     // % per hour (negative while the soil dries)
  intercept: number;
  r2: number;        // 1 = perfect straight line, 0 = no linear trend
}

/** Least-squares straight line through the points. */
export function fitLine(points: Point[]): LineFit | null {
  const n = points.length;
  if (n < 2) return null;
  const mx = points.reduce((a, p) => a + p.hours, 0) / n;
  const my = points.reduce((a, p) => a + p.pct, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (const p of points) {
    sxy += (p.hours - mx) * (p.pct - my);
    sxx += (p.hours - mx) ** 2;
    syy += (p.pct - my) ** 2;
  }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  const r2 = syy === 0 ? 1 : (sxy * sxy) / (sxx * syy);
  return { slope, intercept: my - slope * mx, r2 };
}

/**
 * Steps forward in time, drying the soil at `ratePerHour` times the weather factor for that hour,
 * until it reaches the dry threshold. Returns hours from now, or null if not within `maxHours`.
 */
export function hoursUntilDry(
  currentPct: number,
  dryThresholdPct: number,
  ratePerHour: number,
  factorAt: (hoursAhead: number) => number = () => 1,
  maxHours = 72,
  stepHours = 0.25,
): { hours: number; avgFactor: number } | null {
  if (currentPct <= dryThresholdPct) return { hours: 0, avgFactor: factorAt(0) };
  if (ratePerHour <= 0) return null;
  let pct = currentPct;
  let factorSum = 0;
  let steps = 0;
  for (let h = 0; h < maxHours; h += stepHours) {
    const f = factorAt(h);
    factorSum += f;
    steps++;
    pct -= ratePerHour * f * stepHours;
    if (pct <= dryThresholdPct) return { hours: h + stepHours, avgFactor: factorSum / steps };
  }
  return null;
}

/**
 * Weather factor: how much faster or slower the soil should dry on a given day compared with the day
 * the drying rate was measured, using reference evapotranspiration (ET0) from the forecast.
 * Clamped to 0.5-2 so one strange forecast cannot produce a silly prediction.
 */
export function et0Factor(et0Day: number | undefined, et0Measured: number | undefined): number {
  if (!et0Day || !et0Measured) return 1;
  return Math.min(2, Math.max(0.5, et0Day / et0Measured));
}

/** 1 mm of rain on 1 m² of roof = 1 litre. */
export function rainIntoTankLitres(rainMm: number, roofAreaM2: number): number {
  return Math.round(Math.max(0, rainMm) * roofAreaM2 * 10) / 10;
}
