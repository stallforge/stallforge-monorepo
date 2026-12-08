export function logOnce(event: string, fields: Record<string, string | number | null>): void {
  process.stderr.write(`${JSON.stringify({ event, ...fields })}\n`);
}
