import { describe, expect, it } from "vitest";
import { resolveDemoUrl } from "../../src/lib/demo-url.js";

const DEFAULT_CFG = {
  PORT: 8001,
  OBSERVE_URL: "http://localhost:8001",
  BETTER_AUTH_URL: "http://localhost:8001",
};

describe("resolveDemoUrl", () => {
  it("defaults to http://localhost:8001 when no option or custom config is set", () => {
    expect(resolveDemoUrl([], DEFAULT_CFG)).toBe("http://localhost:8001");
  });

  it("uses PORT from config when no public URL is configured", () => {
    expect(resolveDemoUrl([], { ...DEFAULT_CFG, PORT: 9090 })).toBe("http://localhost:9090");
  });

  it("prefers a non-default OBSERVE_URL and strips trailing slashes", () => {
    expect(
      resolveDemoUrl([], {
        ...DEFAULT_CFG,
        PORT: 9090,
        OBSERVE_URL: "https://observe.example.com/",
      }),
    ).toBe("https://observe.example.com");
  });

  it("falls back to a non-default BETTER_AUTH_URL when OBSERVE_URL is default", () => {
    expect(
      resolveDemoUrl([], { ...DEFAULT_CFG, BETTER_AUTH_URL: "https://auth.example.com///" }),
    ).toBe("https://auth.example.com");
  });

  it("prefers --url <value> and --url=<value> over config", () => {
    expect(
      resolveDemoUrl(["--url", "https://demo.example.com/"], {
        ...DEFAULT_CFG,
        OBSERVE_URL: "https://observe.example.com",
      }),
    ).toBe("https://demo.example.com");
    expect(resolveDemoUrl(["--url=http://127.0.0.1:4000/"], DEFAULT_CFG)).toBe(
      "http://127.0.0.1:4000",
    );
  });

  it("rejects missing or invalid --url values", () => {
    expect(() => resolveDemoUrl(["--url"], DEFAULT_CFG)).toThrow(/--url/);
    expect(() => resolveDemoUrl(["--url", "--remove"], DEFAULT_CFG)).toThrow(/--url/);
    expect(() => resolveDemoUrl(["--url=ftp://example.com"], DEFAULT_CFG)).toThrow(/http/i);
    expect(() => resolveDemoUrl(["--url=not-a-url"], DEFAULT_CFG)).toThrow(/--url/);
  });
});
