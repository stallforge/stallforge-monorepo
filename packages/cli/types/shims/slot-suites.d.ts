export function runSlotSuite(
  slot: string,
  dir: string,
  options?: unknown,
): Promise<{
  slot: string;
  ok: boolean;
  results: { id: string; status: string; message: string; part: string }[];
}>;
