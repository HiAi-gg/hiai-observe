import { describe, expect, it } from "vitest";
import { estimateCost } from "../../src/mastra/token-aggregator.js";

const MILLION = 1_000_000;

describe("estimateCost", () => {
  it.each([
    ["claude-opus-5-6", 24],
    ["claude-sonnet-5-6", 12],
    ["claude-haiku-5-5", 0.6],
    ["gpt-6.2-sol", 12],
    ["gpt-6-luna", 0.6],
    ["gemini-3.8-flash", 9],
  ])("prices one million tokens each way for %s", (model, cost) => {
    expect(estimateCost(model, MILLION, MILLION)).toBeCloseTo(cost, 6);
  });

  it("ignores the provider prefix and letter case", () => {
    expect(estimateCost("anthropic/Claude-Opus-5-6", MILLION, 0)).toBeCloseTo(4, 6);
  });

  it("uses the longest matching prefix for ids without their own row", () => {
    expect(estimateCost("claude-opus-5-6-20260401", MILLION, 0)).toBeCloseTo(4, 6);
    expect(estimateCost("claude-sonnet-4-6", MILLION, 0)).toBeCloseTo(3, 6);
    expect(estimateCost("gpt-5.4-mini-2026-03-01", MILLION, 0)).toBeCloseTo(0.75, 6);
  });

  it("keeps the price of earlier generations for stored traces", () => {
    expect(estimateCost("claude-3-5-sonnet-20241022", MILLION, MILLION)).toBeCloseTo(18, 6);
  });

  it("falls back to $1 / $3 for unknown models", () => {
    expect(estimateCost("some-custom-model", MILLION, MILLION)).toBeCloseTo(4, 6);
  });

  it("scales with the token count", () => {
    expect(estimateCost("claude-opus-5-6", 0, 0)).toBe(0);
    expect(estimateCost("claude-opus-5-6", 1000, 0)).toBeCloseTo(0.004, 9);
  });
});
