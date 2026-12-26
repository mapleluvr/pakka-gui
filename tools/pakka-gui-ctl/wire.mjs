import { connect } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

export async function until(read, description, timeout = 7500) {
  const end = performance.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(60);
  } while (performance.now() < end);
  throw new Error(`Timed out waiting for ${description}`);
}

export function readFrame(socket, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let frame = "";
    socket.setEncoding("utf8");
    socket.setTimeout(25000, () => socket.destroy(new Error("Control response timed out")));
    socket.once("error", reject);
    socket.once("end", () => reject(new Error("Control stream closed before its response")));
    socket.on("data", (text) => {
      frame += text;
      if (Buffer.byteLength(frame) > maxBytes) {
        socket.destroy(new Error("Control frame exceeds its byte budget"));
        return;
      }
      const end = frame.indexOf("\n");
      if (end < 0) return;
      try {
        if (frame.slice(end + 1).trim()) throw new Error("Only one control frame is accepted");
        resolve(JSON.parse(frame.slice(0, end)));
      } catch (error) {
        socket.destroy();
        reject(error);
      }
    });
  });
}

export async function sendFrame({ port, token }, command) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[0-9a-f]{64}$/.test(token)) {
    throw new Error("Invalid isolated control endpoint");
  }
  const socket = connect({ host: "127.0.0.1", port });
  try {
    const answer = readFrame(socket, 4 * 1024 * 1024);
    socket.write(`${JSON.stringify({ token, command })}\n`);
    return await answer;
  } finally {
    socket.destroy();
  }
}

export const delivered = (data, outcome = "verified", evidence = []) => ({
  ok: true,
  execution: "completed",
  delivery: "acknowledged",
  outcome,
  data,
  evidence,
});

export const refused = (error, evidence = []) => ({
  ok: false,
  execution: "not-started",
  delivery: "not-sent",
  outcome: "refused",
  data: { error },
  evidence,
});

export const unknown = (error, evidence = []) => ({
  ok: false,
  execution: "interrupted",
  delivery: "unknown",
  outcome: "unknown",
  data: { error },
  evidence,
});
