import { once } from "node:events";
import type { Server } from "node:http";

// Windows can hand listen(0) a port that Fetch and Chrome reject before sending.
// Fixture listeners only: skip privileged ports and Fetch's remaining bad ports.
// https://fetch.spec.whatwg.org/#port-blocking
const blocked = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6679, 6697, 10080,
]);

export function fetchCompatiblePort(port: number): boolean {
  return Number.isInteger(port) && port >= 1024 && port <= 65535 && !blocked.has(port);
}

export async function listenTestHttp(server: Server): Promise<number> {
  for (let attempt = 0; attempt < 16; attempt++) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address && typeof address !== "string" && fetchCompatiblePort(address.port)) {
      return address.port;
    }
    const closed = once(server, "close");
    server.close();
    await closed;
    if (!address || typeof address === "string") throw new Error("Missing test listener address");
  }
  throw new Error("No Fetch-compatible loopback port allocated for the test");
}
