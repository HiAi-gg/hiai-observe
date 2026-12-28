import { vi } from "vitest";

export type Rows = Record<string, unknown>[];

// Drizzle chains can be awaited at any point. Preserve both the final value
// and per-operation call records without claiming to implement a real driver.
class QueryChain<T extends Rows | undefined> implements PromiseLike<T> {
  readonly then: Promise<T>["then"];

  constructor(result: T) {
    const promise: Promise<T> = Promise.resolve(result);
    this.then = promise.then.bind(promise);
  }

  private readonly step = (..._args: unknown[]): QueryChain<T> => this;
  readonly from = vi.fn(this.step);
  readonly where = vi.fn(this.step);
  readonly orderBy = vi.fn(this.step);
  readonly limit = vi.fn(this.step);
  readonly offset = vi.fn(this.step);
  readonly returning = vi.fn(this.step);
  readonly set = vi.fn(this.step);
  readonly values = vi.fn(this.step);
  readonly for = vi.fn(this.step);
  readonly delete = vi.fn(this.step);
  readonly groupBy = vi.fn(this.step);
}

export function createChain<T extends Rows | undefined>(result: T) {
  return new QueryChain(result);
}

export function withTransaction<T extends object>(operations: T) {
  return {
    ...operations,
    transaction: vi.fn((run: (tx: T) => unknown) => run(operations)),
  };
}

export function createStoreMock() {
  const db = withTransaction({
    select: vi.fn<() => QueryChain<Rows>>(),
    insert: vi.fn<() => QueryChain<Rows | undefined>>(),
    update: vi.fn<() => QueryChain<Rows>>(),
    delete: vi.fn<() => QueryChain<undefined>>(),
  });
  function mockSelectSequence(results: Rows[]) {
    let index = 0;
    db.select.mockImplementation(() =>
      createChain(results[Math.min(index++, results.length - 1)] ?? []),
    );
  }
  return { db, mockSelectSequence };
}
