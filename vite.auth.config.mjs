import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  define: {
    "process.env.NODE_ENV": JSON.stringify("production")
  },
  build: {
    outDir: ".",
    emptyOutDir: false,
    lib: {
      entry: "auth-ui/main.jsx",
      name: "ChainAuthBundle",
      fileName: () => "auth-bundle.js",
      formats: ["iife"]
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
        extend: true
      }
    }
  }
});
