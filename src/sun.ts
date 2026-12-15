/**
 * Approximate sunrise/sunset in UTC minutes after midnight for a given UTC
 * calendar date (official zenith 90.833°). Accuracy is about ±2 minutes at
 * mid latitudes. Returns null during polar day/night.
 */
export function solarEventUtcMinutes(
  year: number,
  month: number,
  day: number,
  lat: number,
  lon: number,
  event: "sunrise" | "sunset",
): number | null {
  const rad = Math.PI / 180;
  const n1 = Math.floor((275 * month) / 9);
  const n2 = Math.floor((month + 9) / 12);
  const n3 = 1 + Math.floor((year - 4 * Math.floor(year / 4) + 2) / 3);
  const dayOfYear = n1 - n2 * n3 + day - 30;
  const lngHour = lon / 15;
  const t = dayOfYear + ((event === "sunrise" ? 6 : 18) - lngHour) / 24;
  const m = 0.9856 * t - 3.289;
  let l = m + 1.916 * Math.sin(m * rad) + 0.02 * Math.sin(2 * m * rad) + 282.634;
  l = ((l % 360) + 360) % 360;
  let ra = Math.atan(0.91764 * Math.tan(l * rad)) / rad;
  ra = ((ra % 360) + 360) % 360;
  ra += Math.floor(l / 90) * 90 - Math.floor(ra / 90) * 90;
  ra /= 15;
  const sinDec = 0.39782 * Math.sin(l * rad);
  const cosDec = Math.cos(Math.asin(sinDec));
  const cosH = (Math.cos(90.833 * rad) - sinDec * Math.sin(lat * rad)) / (cosDec * Math.cos(lat * rad));
  if (cosH > 1 || cosH < -1) return null;
  let h = event === "sunrise" ? 360 - Math.acos(cosH) / rad : Math.acos(cosH) / rad;
  h /= 15;
  const localMean = h + ra - 0.06571 * t - 6.622;
  let ut = (localMean - lngHour) % 24;
  if (ut < 0) ut += 24;
  return Math.round(ut * 60) % 1440;
}
