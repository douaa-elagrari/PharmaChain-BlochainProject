import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { networkInterfaces } from "node:os";

const PORT = 5173;

/** First non-internal IPv4 address, so QR codes point to an address phones on the same Wi-Fi can reach. */
function lanIp(): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) return a.address;
  }
  return null;
}
const ip = lanIp();

export default defineConfig({
  plugins: [react()],
  define: { __LAN_ORIGIN__: JSON.stringify(ip ? `http://${ip}:${PORT}` : "") },
  server: {
    port: PORT,
    host: true, // reachable from phones on the same network
    open: true,
    // The browser talks to the chain through the dev server, so phones never need direct access to :8545.
    proxy: { "/rpc": { target: "http://127.0.0.1:8545", changeOrigin: true, rewrite: () => "/" } },
  },
  build: { chunkSizeWarningLimit: 2000 },
});
