import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

// The development proxy carries a per-launch desktop token. Its upstream
// must be the loopback server started by the dev scripts.
const apiTarget = "http://127.0.0.1:8788";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: true,
      },
      "/preview-media": {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
  build: {
    // The two large chunks above this limit are lazily loaded Shiki grammar
    // chunks (C++ / Emacs Lisp); they are not part of the initial JS payload.
    // The entry and vendor chunks stay well below the 500 kB default.
    chunkSizeWarningLimit: 800,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react-vendor",
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: "radix-vendor",
              test: /node_modules[\\/](@radix-ui|@floating-ui|radix-ui|react-remove-scroll|aria-hidden)[\\/]/,
              priority: 20,
            },
          ],
        },
      },
    },
  },
});
