/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import electron from "vite-plugin-electron/simple";

// `npm run dev:web` (mode "web") is the deployed web app's shape in a
// browser: no Electron window, and the API under /api on the same
// origin, proxied to a backend the way deploy/nginx.conf does it.
// STUDIO_API points the proxy elsewhere than the local backend.
export default defineConfig(({ mode }) => {
  const web = mode === "web";
  return {
    plugins: [
      react(),
      ...(web
        ? []
        : [
            electron({
              main: {
                entry: "electron/main.ts",
              },
              preload: {
                input: "electron/preload.ts",
              },
            }),
          ]),
    ],
    server: web
      ? {
          proxy: {
            "/api": {
              target: process.env.STUDIO_API ?? "http://127.0.0.1:8000",
              changeOrigin: true,
              rewrite: (path: string) => path.replace(/^\/api/, ""),
            },
          },
        }
      : undefined,
    test: {
      environment: "jsdom",
      globals: true,
      setupFiles: ["./tests/setup.ts"],
      include: ["tests/**/*.test.tsx", "tests/**/*.test.ts"],
    },
  };
});
