/// <reference types="vitest/config" />

import { hiaiUi } from "@hiai-gg/hiai-ui/vite";
import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";

/**
 * SvelteKit's pipeline runs Svelte's own compiler for `.svelte.ts` files,
 * which bypasses Vite's `define` substitution. We add a `transform` hook
 * that runs after Svelte's compile and substitutes `__HIAI_OBSERVE_API_KEY__`
 * with the build-time value. The plugin only touches the modules that
 * reference the placeholder, so it's safe to register globally.
 */
function hiaiDefinePlugin(): Plugin {
  const placeholder = "__HIAI_OBSERVE_API_KEY__";
  let replacement = JSON.stringify("");
  return {
    name: "hiai-observe-api-key-define",
    enforce: "post",
    config(_config, { command, isPreview, mode }) {
      const localDevelopment = command === "serve" && !isPreview && mode === "development";
      replacement = JSON.stringify(
        localDevelopment ? (process.env.HIAI_OBSERVE_API_KEY ?? "") : "",
      );
      return { define: { [placeholder]: replacement } };
    },
    transform(code) {
      if (!code.includes(placeholder)) return null;
      return {
        code: code.replaceAll(placeholder, replacement),
        map: null,
      };
    },
  };
}

const LAN_UI_BASE = "/hiai-observe";
function isBasePath(value: string): value is "" | `/${string}` {
  return value === "" || (value.startsWith("/") && !value.startsWith("//"));
}
const kitBase =
  process.env.PUBLIC_BASE_PATH ?? (process.env.NODE_ENV === "development" ? LAN_UI_BASE : "");
if (!isBasePath(kitBase)) {
  throw new Error("PUBLIC_BASE_PATH must be empty or an absolute path");
}
const BASE = (process.env.PUBLIC_BASE_PATH ?? LAN_UI_BASE).replace(/\/$/, "");

export default defineConfig({
  plugins: [
    hiaiUi(),
    tailwindcss(),
    sveltekit({
      preprocess: vitePreprocess(),
      adapter: adapter({
        pages: "build",
        assets: "build",
        fallback: "index.html",
        precompress: false,
        strict: false,
      }),
      paths: { base: kitBase },
    }),
    hiaiDefinePlugin(),
  ],
  server: {
    host: "0.0.0.0",
    port: 5197,
    strictPort: true,
    allowedHosts: true,
    proxy: {
      ...(BASE
        ? {
            [`${BASE}/api`]: {
              target: "http://127.0.0.1:8001",
              changeOrigin: true,
              rewrite: (path) => path.replace(BASE, "") || "/",
            },
            [`${BASE}/ws`]: { target: "ws://127.0.0.1:8001", ws: true },
          }
        : {}),
      "/api": "http://127.0.0.1:8001",
      "/ws": { target: "ws://127.0.0.1:8001", ws: true },
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    globals: true,
  },
});
