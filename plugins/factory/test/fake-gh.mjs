#!/usr/bin/env node
// A stand-in for `gh api` in the tests. It keeps pull requests in a JSON file
// and does merges in a local bare repository, so no test touches GitHub.
//   FAKE_GH_DIR   folder for the state file
//   FAKE_REMOTE   path of the bare repository that plays GitHub
//   FAKE_CI       JSON list of check runs to report, e.g. [{"name":"tests","status":"completed","conclusion":"success"}]
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.argv[2] === "--version") {
  console.log("fake gh");
  process.exit(0);
}
const args = process.argv.slice(3); // drop "api"
const stateFile = join(process.env.FAKE_GH_DIR, "gh-state.json");
const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { pulls: [], calls: [] };
const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 1));

let method = "GET";
let path = "";
const fields = {};
for (let i = 0; i < args.length; i++) {
  if (args[i] === "-X") method = args[++i];
  else if (args[i] === "-f") {
    const [k, ...v] = args[++i].split("=");
    fields[k] = v.join("=");
  } else if (args[i] === "--jq") i++;
  else path = args[i];
}
state.calls.push(`${method} ${path}`);
save();

const out = (value) => (console.log(JSON.stringify(value)), process.exit(0));
const refuse = (message) => (console.log(JSON.stringify({ message })), process.exit(1));
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

if (/^repos\/[^/]+\/[^/]+$/.test(path)) {
  out({ full_name: path.replace("repos/", "") });
} else if (path.endsWith("/check-runs")) {
  out({ check_runs: JSON.parse(process.env.FAKE_CI ?? "[]") });
} else if (path.endsWith("/pulls") && method === "GET") {
  const head = (fields.head ?? "").split(":").pop();
  out(state.pulls.filter((p) => p.state === "open" && p.head === head));
} else if (path.endsWith("/pulls") && method === "POST") {
  const pull = { number: state.pulls.length + 1, state: "open", head: fields.head, base: fields.base, title: fields.title };
  state.pulls.push(pull);
  save();
  out(pull);
} else if (/\/pulls\/\d+\/merge$/.test(path) && method === "PUT") {
  const pull = state.pulls.find((p) => p.number === Number(path.match(/pulls\/(\d+)/)[1]));
  const tmp = mkdtempSync(join(tmpdir(), "fake-gh-"));
  try {
    git(tmp, "clone", "--quiet", "--branch", pull.base, process.env.FAKE_REMOTE, "c");
    const clone = join(tmp, "c");
    git(clone, "-c", "user.name=gh", "-c", "user.email=gh@example.com", "merge", "--no-ff", "--no-edit", `origin/${pull.head}`);
    git(clone, "push", "--quiet", "origin", pull.base);
  } catch {
    rmSync(tmp, { recursive: true, force: true });
    refuse("Merge conflict");
  }
  rmSync(tmp, { recursive: true, force: true });
  pull.state = "merged";
  save();
  out({ merged: true });
} else if (method === "DELETE" && path.includes("/git/refs/heads/")) {
  try {
    git(process.env.FAKE_REMOTE, "branch", "-D", path.split("/git/refs/heads/")[1]);
  } catch {}
  out({});
} else {
  refuse(`fake gh: no answer for ${method} ${path}`);
}
