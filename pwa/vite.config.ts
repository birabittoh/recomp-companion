/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from "vite";
import preact from "@preact/preset-vite";
import { brandPlugin } from "./tooling/brand.ts";
import { extPlugin } from "./tooling/ext.ts";
import { mockPlugin } from "./mock/plugin.ts";

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), "RCOMP_"), ...process.env };
  const target = env.RCOMP_API || "http://localhost:8787";
  const mock = env.RCOMP_MOCK === "1";
  const proxy = mock
    ? undefined
    : Object.fromEntries(["/api", "/auth", "/packs"].map((p) => [p, { target, changeOrigin: false, ws: p === "/api" }]));
  return {
    plugins: [preact(), brandPlugin(env.RCOMP_BRAND_DIR), extPlugin(env.RCOMP_EXT_DIR), ...(mock ? [mockPlugin()] : [])],
    server: { host: true, proxy },
    build: { target: "es2022", sourcemap: false },
    test: {
      environment: "jsdom",
      include: ["tests/**/*.test.{ts,tsx}"],
      globals: false,
    },
  };
});
