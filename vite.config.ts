import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// base "./" makes the built site work from any folder, a simple local
// server, and (in most browsers) by opening dist/index.html directly.
export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  build: {
    // Vendor chunk stays cached across app updates; smaller first paint.
    rollupOptions: { output: { manualChunks: { react: ["react", "react-dom"] } } },
  },
  server: { port: 5173, open: true },
  preview: { port: 4173, open: true },
});
