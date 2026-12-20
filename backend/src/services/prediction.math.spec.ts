import { et0Factor, fitLine, hoursUntilDry, rainIntoTankLitres } from './prediction.math';

describe('prediction maths', () => {
  it('fits a perfect drying line', () => {
    const pts = [0, 1, 2, 3, 4].map((h) => ({ hours: h, pct: 60 - 2 * h }));
    const fit = fitLine(pts)!;
    expect(fit.slope).toBeCloseTo(-2);
    expect(fit.intercept).toBeCloseTo(60);
    expect(fit.r2).toBeCloseTo(1);
  });

  it('returns null for too few points', () => {
    expect(fitLine([{ hours: 0, pct: 50 }])).toBeNull();
  });

  it('predicts hours until the dry threshold', () => {
    // 60% -> 35% at 2.5 %/h = 10 h
    expect(hoursUntilDry(60, 35, 2.5)!.hours).toBeCloseTo(10, 1);
  });

  it('dries faster on a hotter forecast', () => {
    const normal = hoursUntilDry(60, 35, 2.5)!.hours;
    const hot = hoursUntilDry(60, 35, 2.5, () => 1.25)!.hours;
    expect(hot).toBeLessThan(normal);
    expect(hot).toBeCloseTo(8, 1);
  });

  it('returns null when the soil is not drying', () => {
    expect(hoursUntilDry(60, 35, 0)).toBeNull();
  });

  it('returns 0 when already dry', () => {
    expect(hoursUntilDry(30, 35, 1)!.hours).toBe(0);
  });

  it('clamps the weather factor', () => {
    expect(et0Factor(10, 2)).toBe(2);
    expect(et0Factor(1, 4)).toBe(0.5);
    expect(et0Factor(undefined, 4)).toBe(1);
  });

  it('converts rain to litres', () => {
    expect(rainIntoTankLitres(12, 0.5)).toBe(6);
  });
});
