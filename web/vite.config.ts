import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { invoiceApi } from "./invoice-api";

export default defineConfig({
  plugins: [react(), invoiceApi()],
  define: { global: "globalThis" },
  server: { fs: { allow: [".."] } },
});
