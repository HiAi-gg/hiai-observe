/**
 * Token usage analytics.
 *
 * Aggregates LLM token usage from stored traces, grouped by model, agent,
 * or workflow. Includes configurable per-model cost estimation.
 */

import { sql } from "drizzle-orm";
import { config } from "../lib/config.js";
import { castDbRows } from "../lib/db-types.js";
import { db } from "../store/db.js";

// ── Types ───────────────────────────────────────────────────────────────

export interface TokenUsageEntry {
  groupKey: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  requestCount: number;
}

export interface TokenUsageParams {
  /** Omit to cover every project (instance admin only). */
  projectId?: string;
  from?: Date;
  to?: Date;
  groupBy: "model" | "agent" | "workflow";
}

// ── Default pricing (USD per 1M tokens) ─────────────────────────────────
// Public list prices checked in December 2026. They change, so override them
// per deployment with MODEL_PRICING (JSON map of model -> { prompt, completion }).
// An id without its own row takes the price of the longest matching prefix.

type ModelPrice = { prompt: number; completion: number };

const DEFAULT_PRICING: Record<string, ModelPrice> = {
  // Anthropic
  "claude-fable-5-2": { prompt: 8, completion: 40 },
  "claude-fable-5": { prompt: 10, completion: 50 },
  "claude-mythos-5-2": { prompt: 8, completion: 40 },
  "claude-mythos-5": { prompt: 10, completion: 50 },
  "claude-opus-5-6": { prompt: 4, completion: 20 },
  "claude-opus-5-5": { prompt: 4, completion: 20 },
  "claude-opus-5": { prompt: 5, completion: 25 },
  "claude-sonnet-5": { prompt: 2, completion: 10 },
  "claude-haiku-5-5": { prompt: 0.1, completion: 0.5 },
  "claude-haiku-4-5": { prompt: 1, completion: 5 },
  // OpenAI
  "gpt-6.3-astra": { prompt: 8, completion: 40 },
  "gpt-6.2-astra": { prompt: 8, completion: 40 },
  "gpt-6-astra": { prompt: 10, completion: 50 },
  "gpt-6.2-sol": { prompt: 2, completion: 10 },
  "gpt-6.1-sol": { prompt: 2, completion: 10 },
  "gpt-6-sol": { prompt: 2, completion: 10 },
  "gpt-6.1-terra": { prompt: 1, completion: 5 },
  "gpt-6-luna": { prompt: 0.1, completion: 0.5 },
  "gpt-5.6-sol": { prompt: 5, completion: 30 },
  "gpt-5.6-terra": { prompt: 2, completion: 12 },
  "gpt-5.6-luna": { prompt: 0.2, completion: 1.2 },
  "gpt-5.5": { prompt: 5, completion: 30 },
  "gpt-5.5-pro": { prompt: 30, completion: 180 },
  "gpt-5.4": { prompt: 2.5, completion: 15 },
  "gpt-5.4-mini": { prompt: 0.75, completion: 4.5 },
  "gpt-5.4-nano": { prompt: 0.2, completion: 1.25 },
  "gpt-5.4-pro": { prompt: 30, completion: 180 },
  "gpt-5.3-codex": { prompt: 1.75, completion: 14 },
  "gpt-5.2": { prompt: 1.75, completion: 14 },
  "gpt-5.2-pro": { prompt: 21, completion: 168 },
  "gpt-5.1": { prompt: 1.25, completion: 10 },
  // Google (standard rate, prompts up to 200K tokens)
  "gemini-4-carbon": { prompt: 4, completion: 20 },
  "gemini-4-neon": { prompt: 3, completion: 15 },
  "gemini-4-hydrogen": { prompt: 1.5, completion: 7.5 },
  "gemini-helium": { prompt: 1.5, completion: 7.5 },
  "gemini-3.8-flash": { prompt: 1.5, completion: 7.5 },
  "gemini-3.6-flash": { prompt: 1.5, completion: 7.5 },
  "gemini-3.5-flash-lite": { prompt: 0.3, completion: 2.5 },
  "gemini-3.1-pro-preview": { prompt: 2, completion: 12 },
  "gemini-3.1-flash-lite": { prompt: 0.25, completion: 1.5 },
  "gemini-3-flash-preview": { prompt: 0.5, completion: 3 },

  // Earlier generations, kept so that stored traces keep their cost.
  "claude-opus-4-8": { prompt: 5, completion: 25 },
  "claude-opus-4-7": { prompt: 5, completion: 25 },
  "claude-opus-4-6": { prompt: 5, completion: 25 },
  "claude-opus-4-5": { prompt: 5, completion: 25 },
  "claude-opus-4": { prompt: 15, completion: 75 },
  "claude-sonnet-4": { prompt: 3, completion: 15 },
  "claude-3-7-sonnet": { prompt: 3, completion: 15 },
  "claude-3-5-sonnet": { prompt: 3, completion: 15 },
  "claude-3-5-haiku": { prompt: 0.8, completion: 4 },
  "claude-3-opus": { prompt: 15, completion: 75 },
  "claude-3-haiku": { prompt: 0.25, completion: 1.25 },
  "gpt-5": { prompt: 1.25, completion: 10 },
  "gpt-5-mini": { prompt: 0.25, completion: 2 },
  "gpt-4.1": { prompt: 2, completion: 8 },
  "gpt-4.1-mini": { prompt: 0.4, completion: 1.6 },
  "gpt-4.1-nano": { prompt: 0.1, completion: 0.4 },
  "gpt-4o": { prompt: 2.5, completion: 10 },
  "gpt-4o-mini": { prompt: 0.15, completion: 0.6 },
  o1: { prompt: 15, completion: 60 },
  o3: { prompt: 2, completion: 8 },
  "o3-mini": { prompt: 1.1, completion: 4.4 },
  "o4-mini": { prompt: 1.1, completion: 4.4 },
  "gemini-2.5-pro": { prompt: 1.25, completion: 10 },
  "gemini-2.5-flash": { prompt: 0.3, completion: 2.5 },
  "gemini-2.5-flash-lite": { prompt: 0.1, completion: 0.4 },
};

/** Parse the optional MODEL_PRICING env override (JSON), merged over defaults. */
function loadPricing(): Record<string, ModelPrice> {
  const raw = config.MODEL_PRICING;
  if (!raw) return DEFAULT_PRICING;
  try {
    const custom = JSON.parse(raw) as Record<string, ModelPrice>;
    const merged: Record<string, ModelPrice> = { ...DEFAULT_PRICING };
    for (const [model, price] of Object.entries(custom)) {
      if (typeof price?.prompt === "number" && typeof price?.completion === "number") {
        merged[model.toLowerCase()] = price;
      }
    }
    return merged;
  } catch {
    return DEFAULT_PRICING;
  }
}

const PRICING = loadPricing();

/**
 * PRICING_MAP and PRICING_KEYS_DESC are built once at module load so that
 * resolvePrice is O(1) for the common exact-match path and O(K) for the
 * prefix-fallback path, where K is the number of configured model keys.
 * This keeps the hot path of getTokenUsage (called per aggregated row)
 * from re-iterating PRICING on every call.
 */
const PRICING_MAP = new Map<string, ModelPrice>(Object.entries(PRICING));
const PRICING_KEYS_DESC: string[] = Array.from(PRICING_MAP.keys()).sort(
  (a, b) => b.length - a.length,
);

/**
 * Resolve a model's price: exact match first, then the longest matching prefix
 * (so dated/versioned ids like "claude-opus-5-6-20260401" map to the base
 * model), else null.
 */
function resolvePrice(normalized: string): ModelPrice | null {
  const exact = PRICING_MAP.get(normalized);
  if (exact) return exact;
  for (const key of PRICING_KEYS_DESC) {
    if (normalized.startsWith(key)) {
      return PRICING_MAP.get(key) ?? null;
    }
  }
  return null;
}

function estimateCost(model: string, promptTokens: number, completionTokens: number): number {
  const normalized = model.toLowerCase().replace(/^.*\//, "");
  const pricing = resolvePrice(normalized);

  if (!pricing) {
    // Fallback: assume $1/1M prompt, $3/1M completion
    return (promptTokens * 1.0 + completionTokens * 3.0) / 1_000_000;
  }

  return (promptTokens * pricing.prompt + completionTokens * pricing.completion) / 1_000_000;
}

// ── Aggregation ─────────────────────────────────────────────────────────

/** First of the given attributes that holds a whole number, else NULL. */
function tokenCount(...names: string[]) {
  const candidates = names.map((name) => {
    const value = sql`t.attributes->>${name}::text`;
    return sql`CASE WHEN ${value} ~ '^[0-9]{1,15}$' THEN (${value})::bigint END`;
  });
  return sql`COALESCE(${sql.join(candidates, sql`, `)})`;
}

/**
 * Agent or workflow of a span. Model spans rarely name the workflow they run
 * in, so fall back to the one named by another span of the same trace.
 */
function traceLabel(name: "mastra.agent" | "mastra.workflow") {
  return sql`COALESCE(
    t.attributes->>${name}::text,
    (SELECT MIN(o.attributes->>${name}::text) FROM traces o
      WHERE o.trace_id = t.trace_id AND o.project_id = t.project_id),
    'unknown'
  )`;
}

export async function getTokenUsage(params: TokenUsageParams): Promise<TokenUsageEntry[]> {
  const { projectId, from, to, groupBy } = params;

  const model = sql`COALESCE(
    t.attributes->>'gen_ai.request.model',
    t.attributes->>'gen_ai.response.model',
    t.attributes->>'model',
    'unknown'
  )`;
  const groupKey =
    groupBy === "agent"
      ? traceLabel("mastra.agent")
      : groupBy === "workflow"
        ? traceLabel("mastra.workflow")
        : model;

  // Three spellings are in use: the current GenAI conventions, the names before
  // them (`prompt_tokens`), and the plain names that Claude Code sends.
  const prompt = tokenCount(
    "gen_ai.usage.input_tokens",
    "gen_ai.usage.prompt_tokens",
    "input_tokens",
  );
  const completion = tokenCount(
    "gen_ai.usage.output_tokens",
    "gen_ai.usage.completion_tokens",
    "output_tokens",
  );
  const total = tokenCount("gen_ai.usage.total_tokens");

  const conditions = [projectId ? sql`t.project_id = ${projectId}` : sql`TRUE`];
  if (from) conditions.push(sql`t.created_at >= ${from.toISOString()}::timestamp`);
  if (to) conditions.push(sql`t.created_at <= ${to.toISOString()}::timestamp`);

  // Grouped by model as well: an agent or workflow can use several models, and
  // each has its own price.
  const rows = await db.execute(sql`
    WITH spans AS (
      SELECT ${groupKey} AS group_key, ${model} AS model,
        COALESCE(${prompt}, 0) AS prompt, COALESCE(${completion}, 0) AS completion,
        ${total} AS total
      FROM traces t
      WHERE ${sql.join(conditions, sql` AND `)}
        AND (${prompt} > 0 OR ${completion} > 0 OR ${total} > 0)
    )
    SELECT group_key, model,
      SUM(prompt) AS prompt_tokens,
      SUM(completion) AS completion_tokens,
      SUM(COALESCE(total, prompt + completion)) AS total_tokens,
      COUNT(*) AS request_count
    FROM spans
    GROUP BY group_key, model
  `);

  const groups = new Map<string, TokenUsageEntry>();
  for (const row of castDbRows<Record<string, unknown>>(rows)) {
    const key = String(row.group_key ?? "unknown");
    const promptTokens = Number(row.prompt_tokens ?? 0);
    const completionTokens = Number(row.completion_tokens ?? 0);
    const entry = groups.get(key) ?? {
      groupKey: key,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      requestCount: 0,
    };
    entry.promptTokens += promptTokens;
    entry.completionTokens += completionTokens;
    entry.totalTokens += Number(row.total_tokens ?? 0);
    entry.estimatedCostUsd += estimateCost(
      String(row.model ?? row.group_key ?? "unknown"),
      promptTokens,
      completionTokens,
    );
    entry.requestCount += Number(row.request_count ?? 0);
    groups.set(key, entry);
  }
  return [...groups.values()].sort((a, b) => b.totalTokens - a.totalTokens);
}

export { estimateCost };
