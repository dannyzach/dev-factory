#!/usr/bin/env node
// A stand-in for api.github.com in the tests: an HTTP server that gives each
// request to fake-gh.mjs. It prints its address on the first line of stdout.
// It answers only requests that carry the token "test-token".
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FAKE_GH = join(dirname(fileURLToPath(import.meta.url)), "fake-gh.mjs");

const server = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    if (req.headers.authorization !== "Bearer test-token") {
      res.writeHead(401).end(JSON.stringify({ message: "Bad credentials" }));
      return;
    }
    const url = new URL(req.url, "http://localhost");
    const fields = { ...Object.fromEntries(url.searchParams), ...(body ? JSON.parse(body) : {}) };
    const args = ["api", "-X", req.method, url.pathname.slice(1)];
    for (const [k, v] of Object.entries(fields)) args.push("-f", `${k}=${v}`);
    const r = spawnSync(process.execPath, [FAKE_GH, ...args], { encoding: "utf8" });
    res.writeHead(r.status === 0 ? 200 : 422).end(r.stdout);
  });
});
server.listen(0, "127.0.0.1", () => console.log(`http://127.0.0.1:${server.address().port}`));
