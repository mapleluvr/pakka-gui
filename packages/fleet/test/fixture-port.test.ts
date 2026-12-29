import assert from "node:assert/strict";
import { createServer, Server } from "node:http";
import { listenTestHttp } from "../../../tools/test-http.ts";
import { test } from "node:test";
import { server } from "./fixtures.ts";

test("test listeners discard Fetch-blocked allocations before handing a URL to the client", async (t) => {
  const address = Server.prototype.address;
  const blocked = [1719, 1723, 10080];
  let hits = 0;
  // Keep the OS-assigned socket. Only change which allocation the fixture sees.
  t.mock.method(Server.prototype, "address", function (this: Server) {
    const value = address.call(this);
    if (!value || typeof value === "string" || !blocked.length) return value;
    return { ...value, port: blocked.shift() };
  });
  const url = await server(t, (_req, res) => {
    hits++;
    res.end("ready");
  });
  assert.deepEqual(blocked, []);
  assert.equal(hits, 0);
  assert.equal(await (await fetch(url)).text(), "ready");
  assert.equal(hits, 1);
});

test("repeated blocked allocations reject without a live test listener", async (t) => {
  const http = createServer();
  t.after(() => {
    if (http.listening) http.close();
  });
  t.mock.method(http, "address", () => ({ address: "127.0.0.1", family: "IPv4", port: 1723 }));
  await assert.rejects(listenTestHttp(http), /No Fetch-compatible/);
  assert.equal(http.listening, false);
});
