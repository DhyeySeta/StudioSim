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
    rollupOptions: { output: { manualChunks(id) {
        if (id.includes("src/assets/photos")) return "photos";
        if (id.includes("src/assets/models")) return "models";
        if (id.includes("src/assets/people")) return "people";
        if (id.includes("src/assets/textures")) return "textures";
        if (id.includes("node_modules/three") || id.includes("node_modules/@react-three")) return "three";
        if (id.includes("node_modules/gsap") || id.includes("node_modules/@gsap")) return "gsap";
        if (id.includes("node_modules/react")) return "react";
      } } },
  },
  server: { port: 5173, open: true },
  preview: { port: 4173, open: true },
});
