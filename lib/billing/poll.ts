/** Wait before the next payment check: 3s for the first 30s, 5s until 2 minutes, then 10s */
export function paymentPollDelayMs(elapsedMs: number): number {
  if (elapsedMs < 30_000) return 3_000;
  if (elapsedMs < 120_000) return 5_000;
  return 10_000;
}
