import path from "path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    host: "localhost",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          "three-vendor": ["three", "@react-three/fiber", "@react-three/drei"],
          "markdown-vendor": [
            "react-markdown",
            "remark-gfm",
            "react-syntax-highlighter",
          ],
          "firebase-vendor": ["firebase/app", "firebase/analytics"],
          "ui-vendor": ["framer-motion", "lucide-react", "@radix-ui/react-dialog"],
        },
      },
    },
  },
});
