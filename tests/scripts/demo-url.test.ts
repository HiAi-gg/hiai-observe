import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/store/db.js", () => ({
  db: {},
}));

import { resolveDemoUrl } from "../../scripts/demo.js";

describe("resolveDemoUrl", () => {
  const defaults = { PORT: 8001, BETTER_AUTH_URL: "http://localhost:8001" };

  it("returns http://localhost:8001 by default", () => {
    expect(resolveDemoUrl([], defaults)).toBe("http://localhost:8001");
  });

  it("uses PORT from config when changed", () => {
    expect(resolveDemoUrl([], { ...defaults, PORT: 9000 })).toBe("http://localhost:9000");
  });

  it("uses BETTER_AUTH_URL when set to a public address", () => {
    expect(
      resolveDemoUrl([], { PORT: 8001, BETTER_AUTH_URL: "https://observe.example.com/" }),
    ).toBe("https://observe.example.com");
  });

  it("prefers --url flag over config", () => {
    expect(
      resolveDemoUrl(["--url", "https://custom.example.com/"], {
        PORT: 9000,
        BETTER_AUTH_URL: "https://observe.example.com",
      }),
    ).toBe("https://custom.example.com");

    expect(resolveDemoUrl(["--url=https://inline.example.com/"], defaults)).toBe(
      "https://inline.example.com",
    );
  });

  it("ignores --url when its value starts with --", () => {
    expect(resolveDemoUrl(["--url", "--remove"], defaults)).toBe("http://localhost:8001");
    expect(resolveDemoUrl(["--url=--remove"], defaults)).toBe("http://localhost:8001");
  });
});
