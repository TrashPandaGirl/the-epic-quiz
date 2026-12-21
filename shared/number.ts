/**
 * Reads a number the way people type it on a German-speaking phone:
 * "1.200" and "1 200" = 1200, "1,5" = 1.5, "1.234,5" = 1234.5.
 * A single point that isn't a thousands group stays a decimal point ("3.5" = 3.5).
 * Returns null for anything that isn't a number.
 */
export function parseNumber(input: string): number | null {
  let s = input.trim().replace(/[\s '’]/g, '').replace(/[−–]/g, '-');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  return Number(s);
}
