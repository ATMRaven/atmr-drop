export interface RangeResult {
  start: number;
  end: number;
}

export function parseRangeHeader(
  rangeHeader: string | null | undefined,
  totalSize: number
): RangeResult | null;
