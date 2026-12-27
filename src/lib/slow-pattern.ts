/**
 * True for patterns with a repeated group that itself repeats, such as `(a+)+`.
 * They can take exponential time, and rules run on text that callers control.
 */
export function isSlowPattern(pattern: string): boolean {
  return /\((?:[^()\\]|\\.)*(?:[+*]|\{\d+,\d*\})(?:[^()\\]|\\.)*\)(?:[+*]|\{\d+,?\d*\})/.test(
    pattern,
  );
}
