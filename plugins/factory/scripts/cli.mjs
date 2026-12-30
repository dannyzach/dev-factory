// The factory's deterministic half. Agents decide; this script records,
// selects, checks and merges, so those steps behave the same on every run.
//
//   node scripts/cli.mjs <command> [args]     run it from the repository the factory works on
//
// Plain JavaScript, no dependencies, Node 18 or newer.
// The skills call it as: node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" <command>.
// There is no bin/ launcher: claude.ai rejects plugins with a top-level bin/ folder.
//
// Commands
//   doctor                          what this machine has and what is missing; changes nothing
//   preflight                       check that the line can run; bring in the latest default branch
//   board                           show every ticket grouped by status, and every record of `later`
//   next [n | F-n]                  JSON list of up to n tickets ready to start, or of one feature's tickets
//   feature <F-n>                   a feature's plan title, its tickets, and whether it is done (JSON)
//   show <id>                       print a ticket, its spec, and its run record
//   set <id> <status> [note]        move a ticket to a new status
//   add --title <t> [--body <b>] [--body-file <f>] [--source <s>] [--type <t>] [--priority <n>] [--depends <ids>] [--feature <F-n>] [--from <L-n>]
//                                   --from: make the ticket from a record of `later`, and close that record
//   later --title <t> [--body <b>]  record a problem for later (L-n); no run takes it
//   log <id> <stage> [json]         append an event to the ticket's run record
//   decide <text>                   record a numbered decision in factory/decisions.md
//   answer <id> <text>              the owner's answer to a stopped ticket; it becomes ready again
//   review-due | review-done        is the architect's system review due; record that it ran
//   spec-check <id> [--agent <a>]   is the spec complete enough to build? Do its requirement ids exist? (JSON)
//                                   with --agent: also record the spec station, and park a spec that needs the owner
//   overlap <id> <id> ...           which specced tickets can build at the same time (JSON)
//   gate <id> <worktree>            scope, protected files, line budget, tests, checks (JSON)
//   check <worktree>                setup, then the fast check with {tests} filled in (JSON)
//   tokens <id>                     tokens used by each logged agent and the helpers it started, per step (JSON)
//   lines <id> <worktree>           lines added and removed by each step (build, code review) and round (JSON)
//   escalation-check <id> <branch> [--park]  hard rules the approver must respect (JSON); --park sends a hit to the owner
//   merge <id> <branch>             the merge queue: push, pull request, CI, merge
//   merge-docs <title>              merge the documents of this branch, which the owner approved: no tests, no wait for CI
//   close                           send the ledger (factory/) to the default branch
//   commit-ledger [message]         commit changes under factory/
//   report [--json]                 yield, rework and escalation numbers
//   hook edit | hook builder-stop   called by the plugin's hooks, not by people
//
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, uptime } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

if (Number(process.versions.node.split(".")[0]) < 18) {
  console.error(`factory: Node ${process.versions.node} is too old. Node 18 or newer is needed.`);
  process.exit(1);
}

// ---------- types and defaults ----------

const STATUSES = ["ready", "specced", "building", "reviewing", "approved", "needs-human", "merged", "rejected"];

const TERMINAL = ["merged", "rejected"];

const DEFAULTS = {
  defaultBranch: "main",
  maxParallel: 3,
  maxRounds: 2,
  commands: { setup: "true", check: "true", full: "", e2e: "true", screenshot: "true", preflight: "true" },
  testQueue: ["check", "full"],
  editChecks: {},
  testPaths: ["tests/**", "test/**", "**/*.test.*", "**/*.spec.*", "**/test_*.py"],
  protected: [],
  escalateProtected: true,
  alwaysEscalate: [".claude/", ".github/", "factory/config.json"],
  ignore: ["**/__pycache__/**", "**/node_modules/**", "**/.pytest_cache/**"],
  flowDocs: [],
  systemSpec: "",
  maxDiffLines: 400,
  maxSkippedTests: 0,
  skippedPattern: "(\\d+) skipped",
  merge: { auto: true, ci: "none", ciTimeoutMinutes: 20, branchPrefix: "factory/" },
  architect: { specReview: "features", systemReviewEvery: 3 },
  migrations: undefined,
};

// ---------- small tools ----------

function now() {
  return new Date().toISOString();
}

function fail(message, code = 1) {
  console.error(`factory: ${message}`);
  process.exit(code);
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function run(cmd, args, cwd, env = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trimEnd() };
}

// Runs one of the project's own commands (from factory/config.json) in a shell.
function shell(command, cwd, env) {
  const sh = process.env.FACTORY_SHELL ?? (process.platform === "win32" ? "bash" : "/bin/sh");
  return run(sh, ["-c", command], cwd, env);
}

// ---------- queues between sessions ----------

// A turn is a folder that holds one file, which names the process that has the
// turn. The folder arrives with the file in it by one rename, which fails while
// another process has the turn. The turn of a process that ended is free: only
// the one that deletes its file by name removes the folder.
const turns = new Map();
const MAX_TURN_MS = 3 * 3600_000;

function turnHolder(dir) {
  try {
    const file = readdirSync(dir)[0];
    return file ? { file, ...JSON.parse(readFileSync(join(dir, file), "utf8")) } : {};
  } catch {
    return undefined; // it changed while we looked
  }
}

function turnIsFree(h, who) {
  if (!h.file) return true;
  if (h.until) return h.who === who || Date.now() > h.until;
  // The number of a process can come back after a restart of the computer.
  if (Date.now() - h.at > MAX_TURN_MS || h.at < Date.now() - uptime() * 1000) return true;
  try {
    process.kill(h.pid, 0);
    return false;
  } catch (e) {
    return e.code !== "EPERM";
  }
}

// Waits for the turn `dir` and takes it until endTurn or the end of this process.
// A queue only saves time: where its folder cannot be written, the work goes on.
function takeTurn(dir, name, who, pollMs) {
  const file = `${process.pid}-${Date.now()}`;
  const mine = `${dir}.${file}`;
  const wait = Number(process.env.FACTORY_POLL_MS ?? pollMs);
  let told = false;
  try {
    mkdirSync(mine, { recursive: true });
    for (let odd = 0; odd < 100; ) {
      writeFileSync(join(mine, file), JSON.stringify({ pid: process.pid, who, at: Date.now() }));
      try {
        renameSync(mine, dir);
        turns.set(dir, file);
        return;
      } catch {}
      const h = turnHolder(dir);
      if (h && !turnIsFree(h, who)) {
        if (!told) console.error(`factory: waiting for the ${name}: ${h.who}`);
        told = true;
        odd = 0;
        sleep(wait);
        continue;
      }
      if (h) dropTurn(dir, h.file);
      odd++;
      sleep(10);
    }
  } catch {}
  try {
    rmSync(mine, { recursive: true, force: true });
  } catch {}
}

function dropTurn(dir, file) {
  try {
    if (file) unlinkSync(join(dir, file));
    rmdirSync(dir);
  } catch {}
}

function endTurn(dir) {
  if (turns.has(dir)) dropTurn(dir, turns.get(dir));
  turns.delete(dir);
}

// Leaves the turn to `who` for some minutes after this process ends.
function keepTurn(dir, who, minutes) {
  const file = turns.get(dir);
  if (!file) return;
  writeFileSync(`${dir}.${file}`, JSON.stringify({ who, until: Date.now() + minutes * 60_000 }));
  renameSync(`${dir}.${file}`, join(dir, file));
  turns.delete(dir);
}

process.on("exit", () => [...turns.keys()].forEach(endTurn));

// One merge at a time in a project: a merge of another session would make the
// full suite of this one out of date.
const mergeTurn = () => join(sharedDir(root()), "merging");
const waitToMerge = (who) => takeTurn(mergeTurn(), "merge queue", who, 1000);

function gitIn(cwd, args, allowFail = false) {
  const r = run("git", args, cwd);
  if (!r.ok && !allowFail) fail(`git ${args.join(" ")} failed in ${cwd}:\n${r.out}`);
  return r;
}

let rootCache;
function root() {
  if (!rootCache) {
    const r = run("git", ["rev-parse", "--show-toplevel"], process.cwd());
    if (!r.ok) fail("not inside a git repository");
    rootCache = r.out.trim();
  }
  return rootCache;
}

function git(args, allowFail = false) {
  return gitIn(root(), args, allowFail);
}

function loadConfig(dir) {
  const path = join(dir, "factory", "config.json");
  if (!existsSync(path)) fail(`${path} not found. Run /factory:init in this repository first.`);
  const raw = JSON.parse(readFileSync(path, "utf8"));
  return {
    ...DEFAULTS,
    ...raw,
    commands: { ...DEFAULTS.commands, ...raw.commands },
    merge: { ...DEFAULTS.merge, ...raw.merge },
    architect: { ...DEFAULTS.architect, ...raw.architect },
  };
}

let configCache;
function config() {
  configCache ??= loadConfig(root());
  return configCache;
}

// A path glob: '**' is any number of folders, '*' is one name part. A pattern
// that ends with '/' matches everything under that folder.
function globToRegex(glob) {
  if (glob.endsWith("/")) glob += "**";
  let out = "";
  for (let i = 0; i < glob.length; ) {
    if (glob.startsWith("**/", i)) (out += "(?:.*/)?"), (i += 3);
    else if (glob.startsWith("**", i)) (out += ".*"), (i += 2);
    else if (glob[i] === "*") (out += "[^/]*"), (i += 1);
    else (out += glob[i].replace(/[.+?^${}()|[\]\\]/g, "\\$&")), (i += 1);
  }
  return new RegExp(`^${out}$`);
}

function matches(path, globs) {
  return globs.some((g) => globToRegex(g).test(path));
}

// A document that people read: a flowDocs file, or a .md file at the top
// level, under docs/ or among the tests. Not one that the project protects,
// and not a text that steers agents (CLAUDE.md, a skill): that is behaviour.
function isDocument(path, cfg) {
  if (matches(path, [...cfg.protected, ...cfg.alwaysEscalate, cfg.systemSpec]) || /(^|\/)(CLAUDE|AGENTS)\.md$/.test(path)) return false;
  return matches(path, cfg.flowDocs) || (path.endsWith(".md") && matches(path, ["*.md", "docs/", ...cfg.testPaths]));
}

// ---------- tickets ----------

function paths() {
  const f = join(root(), "factory");
  return { factory: f, tickets: join(f, "tickets"), specs: join(f, "specs"), runs: join(f, "runs"), features: join(f, "features"), later: join(f, "later") };
}

function parseTicket(file) {
  const raw = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const match = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) throw new Error(`${file} has no frontmatter`);
  const fields = {};
  for (const line of match[1].split("\n")) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv) fields[kv[1]] = kv[2].trim();
  }
  const deps = (fields.depends_on ?? "[]").replace(/[[\]]/g, "").split(",").map((s) => s.trim()).filter(Boolean);
  return {
    id: fields.id,
    title: fields.title,
    status: fields.status ?? "ready",
    type: fields.type ?? "feature",
    priority: Number(fields.priority ?? 5),
    depends_on: deps,
    source: fields.source ?? "manual",
    feature: fields.feature ?? "",
    body: match[2].trim(),
    file,
  };
}

function writeTicket(t) {
  const front = [
    "---",
    `id: ${t.id}`,
    `title: ${t.title}`,
    `status: ${t.status}`,
    `type: ${t.type}`,
    `priority: ${t.priority}`,
    `depends_on: [${t.depends_on.join(", ")}]`,
    `source: ${t.source}`,
    ...(t.feature ? [`feature: ${t.feature}`] : []),
    "---",
    "",
  ].join("\n");
  writeFileSync(t.file, `${front}${t.body}\n`);
}

function allTickets(dir = paths().tickets) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => parseTicket(join(dir, f)))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function getTicket(id) {
  notARecord(id);
  const t = allTickets().find((x) => x.id === id);
  if (!t) fail(`unknown ticket ${id}`);
  return t;
}

// A record of `later` is written like a ticket, in a folder of its own that
// the line never reads. Its status is `later`, `rejected`, or the id of the
// ticket it became.
const isRecord = (id) => /^L-\d+$/.test(id ?? "");

function notARecord(id) {
  if (isRecord(id)) fail(`${id} is only a record, so nothing is built from it. First make it a ticket: /factory:add ${id} (it is clear what to change) or /factory:bugfix ${id} (find the cause first)`);
}

function getRecord(id) {
  const r = allTickets(paths().later).find((x) => x.id === id);
  if (!r) fail(`unknown record ${id}`);
  return r;
}

function closeRecord(r, status, note) {
  r.status = status;
  r.body = `${r.body}\n\n${note} (${now().slice(0, 10)})`;
  writeTicket(r);
}

// ---------- specs ----------

// Reads the block between the first two '---' lines: 'key: value' and '- item' lists.
function readSpec(mainRoot, id) {
  const file = join(mainRoot, "factory", "specs", `${id}.md`);
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const block = text.match(/^---\n([\s\S]*?)\n---/);
  const data = {};
  let key = "";
  for (const line of (block?.[1] ?? "").split("\n")) {
    const item = line.match(/^\s+-\s+(.*)$/);
    const pair = line.match(/^([A-Za-z_]+):\s*(.*)$/);
    if (item && key) {
      if (!Array.isArray(data[key])) data[key] = [];
      data[key].push(item[1].replace(/\s+#.*$/, "").trim().replace(/^["'`]|["'`]$/g, ""));
    } else if (pair) {
      key = pair[1];
      data[key] = pair[2].replace(/\s+#.*$/, "").trim().replace(/^["']|["']$/g, "");
    }
  }
  const yes = (v) => String(v ?? "no").toLowerCase() === "yes";
  const budget = Number(String(data.line_budget ?? "").replace("+", ""));
  return {
    type: String(data.type || "feature"),
    files: Array.isArray(data.files) ? data.files : [],
    requirements: Array.isArray(data.requirements) ? data.requirements : [],
    touches_protected: yes(data.touches_protected),
    no_test_needed: yes(data.no_test_needed),
    line_budget: data.line_budget !== undefined && data.line_budget !== "" && Number.isFinite(budget) ? budget : undefined,
    text,
  };
}

// With an agent id it also records the spec station, and parks a spec that
// needs the owner, so the supervisor does it all in one step.
function specCheck(id, agent) {
  notARecord(id);
  const spec = readSpec(root(), id);
  const problems = [];
  if (!spec) {
    problems.push(`factory/specs/${id}.md does not exist`);
  } else {
    if (!spec.files.length) problems.push("the 'files' list is empty");
    if (spec.line_budget === undefined) problems.push("'line_budget' is missing or not a number");
    const criteria = (section(spec.text, "Acceptance criteria") ?? "")
      .split("\n")
      .filter((l) => /^\d+\.\s/.test(l));
    if (criteria.length < 1 || criteria.length > 6) problems.push(`${criteria.length} acceptance criteria (need 1 to 6)`);
    const unchecked = criteria.filter((l) => !/\(check:/i.test(l)).length;
    if (unchecked) problems.push(`${unchecked} criteria do not say how they are checked: add (check: ...)`);
    // Agents added rules that nobody asked for, so each criterion names who did.
    const unasked = criteria.filter((l) => !/\(source:\s*[^\s)]/i.test(l)).length;
    if (unasked) problems.push(`${unasked} criteria do not say who asked for them: add (source: ...), or remove them`);
    if (section(spec.text, "Choices") !== undefined)
      problems.push("remove the 'Choices' section, and each rule in it that nobody asked for");
    if (!/## Needs human\n+\s*(no|yes)/i.test(spec.text)) problems.push("the 'Needs human' section must start with no or yes");
    const hit = spec.files.filter((f) => matches(f, config().protected));
    if (hit.length && !spec.touches_protected)
      problems.push(`lists protected files but touches_protected is not yes: ${hit.join(", ")}`);
    problems.push(...requirementProblems(spec.requirements));
  }
  const needsHuman = /## Needs human\n+\s*yes/i.test(spec?.text ?? "");
  if (agent) {
    const t = getTicket(id);
    appendEvent(t, "spec", { agent });
    if (needsHuman) {
      const question = section(spec.text, "Needs human").trim().replace(/^yes[,:.\s]*/i, "");
      park(t, question || "the spec needs the owner");
    }
  }
  console.log(JSON.stringify({ id, ok: problems.length === 0, needsHuman, architect: architectLevel(id, spec), problems }, null, 2));
  process.exit(problems.length ? 1 : 0);
}

// How much the architect reviews a spec: "full", "scope" (only: is there
// something that nobody asked for) or "none". The design of a planned feature
// was reviewed with its plan, and a defect or cleanup needs no design review.
function architectLevel(id, spec) {
  const mode = config().architect.specReview;
  if (mode === "never") return "none";
  if (mode === "always" || !spec) return "full";
  if (spec.type !== "feature") return "scope";
  const feature = getTicket(id).feature;
  return feature && existsSync(join(paths().features, `${feature}.md`)) ? "scope" : "full";
}

// The text under a "## name" heading, or undefined when there is none.
const section = (text, name) => text.match(new RegExp(`## ${name}\\n([\\s\\S]*?)(?=\\n## |$)`))?.[1];

// Each requirement id that a spec names (FR-n, NFR-n, UC-n) must be in the
// system specification that /factory:design writes.
function requirementProblems(ids) {
  if (!ids.length) return [];
  const path = config().systemSpec;
  if (!path) return ["the spec lists requirements, but factory/config.json has no 'systemSpec'"];
  const file = join(root(), path);
  if (!existsSync(file)) return [`the spec lists requirements, but ${path} does not exist`];
  const text = readFileSync(file, "utf8");
  return ids.flatMap((id) => {
    if (!/^(FR|NFR|UC)-\d+$/.test(id)) return [`requirement ${id} is not an id of the form FR-n, NFR-n or UC-n`];
    return new RegExp(`(^|[^A-Za-z0-9-])${id}(?![0-9])`, "m").test(text) ? [] : [`requirement ${id} is not in ${path}`];
  });
}

// Tickets can build at the same time when no file is on two 'files' lists and
// at most one of them changes protected (shared) files. A document can be on
// two lists: `merge` has a short way for a conflict that is only in documents.
function overlap(ids) {
  const parallel = [];
  const deferred = [];
  const taken = [];
  for (const id of ids) {
    const spec = readSpec(root(), id);
    if (!spec) {
      deferred.push({ id, reason: "no spec" });
      continue;
    }
    let reason = "";
    for (const other of taken) {
      const shared = spec.files.filter((f) => !isDocument(f, config())).filter((f) => matches(f, other.spec.files) || other.spec.files.some((o) => matches(o, [f])));
      if (shared.length) reason = `shares ${shared.join(", ")} with ${other.id}`;
      else if (spec.touches_protected && other.spec.touches_protected) reason = `${other.id} also changes protected files`;
      if (reason) break;
    }
    if (reason) deferred.push({ id, reason });
    else (parallel.push(id), taken.push({ id, spec }));
  }
  console.log(JSON.stringify({ parallel, deferred }, null, 2));
}

// ---------- run records ----------

function runPath(id) {
  return join(paths().runs, `${id}.json`);
}

function readRun(t) {
  const p = runPath(t.id);
  if (existsSync(p)) return JSON.parse(readFileSync(p, "utf8"));
  return { ticket: t.id, title: t.title, startedAt: now(), events: [] };
}

function appendEvent(t, stage, data = {}) {
  const record = readRun(t);
  record.events.push({ at: now(), stage, ...data });
  if (TERMINAL.includes(t.status) || t.status === "needs-human") {
    record.outcome = t.status;
    record.finishedAt = now();
  } else {
    delete record.outcome;
    delete record.finishedAt;
  }
  mkdirSync(paths().runs, { recursive: true });
  writeFileSync(runPath(t.id), `${JSON.stringify(record, null, 2)}\n`);
}

// ---------- git and GitHub helpers ----------

function dirtyOutsideFactory() {
  const lines = git(["status", "--porcelain"]).out.split("\n").filter(Boolean);
  return lines.map((l) => l.slice(3)).filter((p) => !p.startsWith("factory/"));
}

function commitLedger(message) {
  git(["add", "factory"]);
  if (git(["diff", "--cached", "--quiet", "--", "factory"], true).ok) return false;
  git(["commit", "-m", message, "--no-verify", "--", "factory"]);
  return true;
}

function repoSlug() {
  const url = git(["remote", "get-url", "origin"], true).out.trim();
  const m = url.match(/([^/:]+)\/([^/]+?)(?:\.git)?\/?$/);
  if (!m) fail(`cannot read owner/repository from the origin address '${url}'`);
  return `${m[1]}/${m[2]}`;
}

// GitHub REST. Three ways, and the first one that is available is used:
//   1. the `gh` tool (always present in Claude Code cloud sessions);
//   2. a token in GH_TOKEN or GITHUB_TOKEN;
//   3. the login that git itself uses for github.com (its credential helper).
// So a computer that can `git push` over HTTPS needs nothing more installed.
let accessCache;
function githubAccess() {
  if (accessCache) return accessCache;
  const tool = process.env.FACTORY_GH ?? "gh";
  if (!process.env.FACTORY_NO_GH && run(tool, ["--version"], process.cwd()).ok) return (accessCache = { how: "the gh tool", tool });
  let token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "";
  let how = "a token from GH_TOKEN / GITHUB_TOKEN";
  if (!token) {
    const r = spawnSync("git", ["credential", "fill"], {
      cwd: root(),
      input: "protocol=https\nhost=github.com\n\n",
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    token = (r.stdout ?? "").match(/^password=(.+)$/m)?.[1] ?? "";
    how = "the login that git uses for github.com";
  }
  return (accessCache = token ? { how, token } : { how: "none" });
}

const NO_ACCESS =
  "no way to reach the GitHub API. Do one of these: (1) install the GitHub tool from https://cli.github.com (the installer file, not a package manager) and run `gh auth login`; " +
  "(2) create a token at https://github.com/settings/tokens with the 'repo' scope and set it as GH_TOKEN; " +
  "(3) if git pushes over HTTPS, push one time so that git stores the login.";

function gh(method, path, fields = {}) {
  const access = githubAccess();
  let r;
  if (access.tool) {
    const args = ["api", "-X", method, path];
    for (const [k, v] of Object.entries(fields)) args.push("-f", `${k}=${v}`);
    r = run(access.tool, args, root());
  } else if (!access.token) {
    r = { ok: false, out: NO_ACCESS };
  } else {
    const base = process.env.FACTORY_API ?? "https://api.github.com";
    const hasFields = Object.keys(fields).length > 0;
    const query = method === "GET" && hasFields ? `?${new URLSearchParams(fields)}` : "";
    // The request goes to curl on stdin, so the token is never on a command line.
    const request = [
      `url = "${base}/${path}${query}"`,
      `request = "${method}"`,
      `header = "Authorization: Bearer ${access.token}"`,
      'header = "Accept: application/vnd.github+json"',
      'header = "User-Agent: factory-plugin"',
    ];
    if (method !== "GET" && hasFields) request.push('header = "Content-Type: application/json"', `data = ${JSON.stringify(JSON.stringify(fields))}`);
    const c = spawnSync("curl", ["-sS", "-w", "\n%{http_code}", "-K", "-"], { input: request.join("\n"), encoding: "utf8" });
    const text = `${c.stdout ?? ""}`;
    const cut = text.lastIndexOf("\n");
    const status = Number(text.slice(cut + 1));
    r = { ok: c.status === 0 && status >= 200 && status < 300, out: c.status === 0 ? text.slice(0, cut) : `curl failed: ${c.stderr ?? ""}` };
  }
  let json;
  try {
    json = JSON.parse(r.out);
  } catch {
    json = undefined;
  }
  return { ...r, json };
}

function fetchDefault() {
  const branch = config().defaultBranch;
  // The explicit target makes this work in a single-branch clone (cloud sessions).
  const r = git(["fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], true);
  if (!r.ok) fail(`cannot fetch '${branch}' from origin:\n${r.out}`);
  return `origin/${branch}`;
}

// Brings the latest default branch into the checkout the line runs in.
function syncLine() {
  const ref = fetchDefault();
  const r = git(["merge", "--no-edit", ref], true);
  if (!r.ok) git(["merge", "--abort"], true);
  return { ok: r.ok, detail: r.out.split("\n").slice(-3).join("\n") };
}

function worktreeOf(branch) {
  const blocks = git(["worktree", "list", "--porcelain"]).out.split("\n\n");
  for (const b of blocks) {
    if (b.split("\n").includes(`branch refs/heads/${branch}`)) return b.match(/^worktree (.+)$/m)?.[1];
  }
  return undefined;
}

// A new worktree has no installed dependencies (.venv, node_modules): they are
// not in git. The gate runs the setup command once per worktree, so a build is
// never lost because a builder did not install them.
function runSetup(worktree, cfg) {
  const command = cfg.commands.setup;
  if (!command || command === "true") return { ok: true, detail: "no setup command" };
  const marker = join(worktree, ".factory", "setup-done");
  if (existsSync(marker)) return { ok: true, detail: "already set up" };
  const r = shell(command, worktree);
  if (!r.ok) return { ok: false, detail: `'${command}' failed:\n${r.out.split("\n").slice(-15).join("\n")}` };
  mkdirSync(dirname(marker), { recursive: true });
  writeFileSync(marker, `${now()}\n`);
  return { ok: true, detail: "set up" };
}

// The test files a change touches: those it changed or added, and those that
// name a file it changed: its name without the extension, as a word (an import
// of bom_build, or a path like ./slots.mjs), but the full name of a text or
// data file: the word "read" is in most tests, read.md is not. Naming more is
// safe; the full suite before the merge catches what this misses.
function touchedTests(mainRoot, worktree, cfg) {
  const { changes } = builderChanges(mainRoot, worktree);
  const isTestFile = (p) => matches(p, cfg.testPaths) && /(^test_.*|[._]test|\.spec)\.[A-Za-z0-9]+$/.test(p.split("/").pop());
  const changed = [...changes.keys()].filter((p) => !matches(p, cfg.ignore) && existsSync(join(worktree, p)));
  const stems = [...new Set(changed.filter((p) => !matches(p, cfg.testPaths)).map((p) => p.split("/").pop().replace(/\.(?!(md|txt|json|ya?ml|toml|csv)$)[^.]*$/, "")))]
    .filter((stem) => stem.length > 1)
    .map((stem) => new RegExp(`(^|[^A-Za-z0-9_])${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_]|$)`, "m"));
  const all = new Set([...gitIn(worktree, ["ls-files"]).out.split("\n"), ...changed].filter((p) => p && isTestFile(p) && existsSync(join(worktree, p))));
  return [...all].filter((p) => changed.includes(p) || stems.some((re) => re.test(readFileSync(join(worktree, p), "utf8")))).sort();
}

const quote = (p) => `'${p.replace(/'/g, "'\\''")}'`;

// The fast check: commands.check, with {tests} replaced by the test files the
// change touches. It runs when the builder ends, at the gate and in code review. mainRoot
// is the line's checkout: the change is measured from where the worktree left it.
// 'again' runs it also when it passed on the same code.
function runCheck(cwd, cfg, mainRoot = root(), again = false) {
  let command = cfg.commands.check;
  if (command.includes("{tests}")) {
    const tests = touchedTests(mainRoot, cwd, cfg);
    if (!tests.length) return { ok: true, detail: "no test file touches this change: the full suite runs before the merge" };
    command = command.replace("{tests}", tests.map(quote).join(" "));
  }
  return again ? runTests("check", command, cwd, cfg) : runOnce(command, cwd, cfg);
}

// A folder that all worktrees of the repository share. It is not in git.
function sharedDir(cwd) {
  const dir = join(resolve(cwd, gitIn(cwd, ["rev-parse", "--git-common-dir"]).out.trim()), "factory");
  mkdirSync(dir, { recursive: true });
  return dir;
}

// The id of the code in a worktree as it is now, committed or not: git's hash
// of all its files, made in a copy of the index. Ignored files do not count.
function codeId(worktree) {
  const index = join(sharedDir(worktree), `index-${process.pid}`);
  const own = resolve(worktree, gitIn(worktree, ["rev-parse", "--git-path", "index"]).out.trim());
  if (existsSync(own)) copyFileSync(own, index);
  const env = { GIT_INDEX_FILE: index };
  // .factory/ holds the line's own notes. Not every project ignores it.
  const steps = [["add", "-A"], ["rm", "-r", "-q", "--cached", "--ignore-unmatch", ".factory"], ["write-tree"]];
  let r;
  for (const step of steps) if (!(r = run("git", step, worktree, env)).ok) break;
  rmSync(index, { force: true });
  // git can print a warning (line ends) next to the hash.
  return (r.ok && r.out.match(/^[0-9a-f]{40,64}$/m)?.[0]) || "";
}

// Stations check the same code one after the other. A command that passed on
// exactly this code gives its saved result. A failure is never saved, and the
// check before the merge never comes here.
function runOnce(command, cwd, cfg) {
  const code = codeId(cwd);
  if (!code) return runTests("check", command, cwd, cfg);
  const rules = [command, cfg.commands.setup, cfg.maxSkippedTests, cfg.skippedPattern];
  const saved = join(sharedDir(cwd), `passed-${createHash("sha256").update(JSON.stringify([code, ...rules])).digest("hex")}`);
  if (existsSync(saved)) return { ok: true, detail: `${readFileSync(saved, "utf8")}\n(not run again: it passed on the same code)` };
  const r = runTests("check", command, cwd, cfg);
  if (r.ok) writeFileSync(saved, r.detail);
  return r;
}

// One test run at a time on this computer, over all projects: runs that each use
// all processors make each other many times slower. `testQueue` names the
// commands that wait; one that uses one processor does not need to. A merge
// looks for its turn more often, because other merges wait for it. A test that
// starts this script runs inside the turn of its own test run.
function runTests(which, command, cwd, cfg) {
  if (command === "true" || !cfg.testQueue.includes(which) || process.env.FACTORY_IN_TEST_QUEUE) return runCommand(command, cwd, cfg);
  const turn = join(process.env.FACTORY_HOME ?? join(homedir(), ".factory"), "testing");
  takeTurn(turn, "test queue", cwd, turns.has(mergeTurn()) ? 200 : 2000);
  const r = runCommand(command, cwd, cfg);
  endTurn(turn);
  return r;
}

// Runs a test command and fails it when tests were skipped: a suite that
// skips its tests (no database, missing key) proves nothing.
function runCommand(command, cwd, cfg) {
  const r = shell(command, cwd, { FACTORY_IN_TEST_QUEUE: "1" });
  const tail = r.out.split("\n").slice(-15).join("\n");
  if (!r.ok) return { ok: false, detail: `'${command}' failed:\n${tail}` };
  let skipped = 0;
  for (const m of r.out.matchAll(new RegExp(cfg.skippedPattern, "gi"))) skipped += Number(m[1]) || 0;
  if (skipped > cfg.maxSkippedTests)
    return { ok: false, detail: `${skipped} tests were skipped (limit ${cfg.maxSkippedTests}). Make them run:\n${tail}` };
  return { ok: true, detail: tail.split("\n").slice(-2).join("\n") };
}

// ---------- commands: the ledger ----------

function preflight() {
  const cfg = config();
  const problems = [];
  const branch = git(["branch", "--show-current"]).out;
  if (!branch) problems.push("the checkout is not on a branch (detached HEAD)");
  const dirty = dirtyOutsideFactory();
  if (dirty.length) problems.push(`uncommitted changes outside factory/: ${dirty.join(", ")}`);
  const ignore = existsSync(join(root(), ".gitignore")) ? readFileSync(join(root(), ".gitignore"), "utf8") : "";
  if (!ignore.includes(".claude/worktrees")) problems.push("add .claude/worktrees/ to .gitignore");
  const slug = repoSlug();
  const api = gh("GET", `repos/${slug}`);
  if (!api.ok) problems.push(`GitHub does not answer for ${slug} (through ${githubAccess().how}): ${api.json?.message ?? api.out.split("\n")[0]}`);
  if (!problems.length) {
    commitLedger("factory: ledger before run");
    const sync = syncLine();
    if (!sync.ok) problems.push(`cannot bring in the latest '${cfg.defaultBranch}': ${sync.detail}`);
  }
  if (!problems.length) {
    const pre = shell(cfg.commands.preflight, root());
    if (!pre.ok) problems.push(`'${cfg.commands.preflight}' failed: ${pre.out.split("\n").slice(-5).join(" | ")}`);
  }
  if (problems.length) {
    console.log(JSON.stringify({ ok: false, problems }, null, 2));
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, branch, repository: slug, maxParallel: cfg.maxParallel, maxRounds: cfg.maxRounds, autoMerge: cfg.merge.auto, ci: cfg.merge.ci }));
}

// What this machine has and what is missing, with the exact correction.
// /factory:init runs it first. It changes nothing.
function doctor() {
  const problems = [];
  const access = githubAccess();
  const slug = repoSlug();
  const api = access.how === "none" ? { ok: false } : gh("GET", `repos/${slug}`);
  if (access.how === "none") problems.push(`GitHub API: ${NO_ACCESS}`);
  else if (!api.ok) problems.push(`GitHub API: ${slug} does not answer through ${access.how}: ${api.json?.message ?? api.out.split("\n")[0]}`);
  const push = spawnSync("git", ["push", "--dry-run", "origin", "HEAD:refs/heads/factory/doctor-check"], { cwd: root(), encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  if (push.status !== 0) problems.push(`git cannot push to origin: ${`${push.stderr ?? ""}`.trim().split("\n").slice(-1)[0]}`);
  if (!access.tool && !run("curl", ["--version"], root()).ok) problems.push("curl is not installed (needed when the gh tool is not there)");
  const remoteHead = git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], true);
  console.log(JSON.stringify({
    ok: problems.length === 0,
    node: process.version,
    repository: slug,
    defaultBranch: remoteHead.ok ? remoteHead.out.replace("origin/", "") : "unknown: ask the owner",
    githubThrough: access.how,
    canPush: push.status === 0,
    problems,
  }, null, 2));
  process.exit(problems.length ? 1 : 0);
}

function board() {
  const tickets = allTickets();
  for (const status of STATUSES) {
    const group = tickets.filter((t) => t.status === status);
    if (!group.length) continue;
    console.log(`\n${status.toUpperCase()} (${group.length})`);
    for (const t of group) console.log(`  ${t.id}  ${t.feature ? `[${t.feature}] ` : ""}${t.title}`);
  }
  const records = allTickets(paths().later);
  const open = records.filter((r) => r.status === "later");
  const closed = records.filter((r) => r.status !== "later");
  if (open.length) console.log(`\nLATER (${open.length})\n${open.map((r) => `  ${r.id}  ${r.title}`).join("\n")}`);
  if (closed.length) console.log(`\nLATER, CLOSED (${closed.length})\n${closed.map((r) => `  ${r.id} -> ${r.status}  ${r.title}`).join("\n")}`);
  console.log("");
}

// `which` is a number of tickets, or a feature id: then only that feature's tickets.
function next(which) {
  notARecord(which);
  const feature = FEATURE_ID.test(which ?? "") ? which : "";
  const n = feature ? config().maxParallel : Number(which ?? config().maxParallel);
  const tickets = allTickets();
  const merged = new Set(tickets.filter((t) => t.status === "merged").map((t) => t.id));
  const ready = tickets
    .filter((t) => !feature || t.feature === feature)
    .filter((t) => (t.status === "ready" || t.status === "specced") && t.depends_on.every((d) => merged.has(d)))
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
    .slice(0, n)
    .map(({ id, title, type, priority, status }) => ({ id, title, type, priority, status }));
  console.log(JSON.stringify(ready, null, 2));
}

// ---------- features ----------

const FEATURE_ID = /^F-\d+$/;

function featurePlan(id) {
  if (!FEATURE_ID.test(id ?? "")) fail(`a feature id has the form F-n, not '${id}'`);
  const file = join(paths().features, `${id}.md`);
  if (!existsSync(file)) fail(`no feature plan factory/features/${id}.md: write it with /factory:design ${id}`);
  return { file, title: readFileSync(file, "utf8").match(/^title:\s*(.*)$/m)?.[1].trim() ?? "" };
}

// A feature is done when it has tickets and every one of them merged. Its
// last ticket holds the feature tests, so they passed too.
function feature(id) {
  const { title } = featurePlan(id);
  const tickets = allTickets().filter((t) => t.feature === id).map(({ id: tid, title: tt, status }) => ({ id: tid, title: tt, status }));
  const done = tickets.length > 0 && tickets.every((t) => t.status === "merged");
  console.log(JSON.stringify({ id, title, done, tickets }, null, 2));
}

function show(id) {
  if (isRecord(id)) return console.log(readFileSync(getRecord(id).file, "utf8"));
  const t = getTicket(id);
  console.log(readFileSync(t.file, "utf8"));
  const spec = join(paths().specs, `${id}.md`);
  if (existsSync(spec)) console.log(`\n----- spec -----\n${readFileSync(spec, "utf8")}`);
  if (existsSync(runPath(id))) console.log(`\n----- run -----\n${readFileSync(runPath(id), "utf8")}`);
}

// Sends a ticket to the owner, without printing: the caller prints its JSON.
function park(t, note) {
  const from = t.status;
  t.status = "needs-human";
  writeTicket(t);
  appendEvent(t, "needs-human", { from, to: "needs-human", note });
}

// Which checkout runs the line for a ticket. The builder's hook reads it: a
// session can run the line in a worktree of its own, and the hook is not told.
const lineFile = (cwd, id) => join(sharedDir(cwd), `line-${id}`);

function setStatus(id, status, note) {
  if (isRecord(id) && status === "rejected") {
    const r = getRecord(id);
    if (r.status !== "later") fail(`${id} is closed: ${r.status}`);
    closeRecord(r, "rejected", `Rejected${note ? `: ${note}` : ""}`);
    return console.log(`${id}: later -> rejected`);
  }
  if (!STATUSES.includes(status)) fail(`status must be one of ${STATUSES.join(", ")}`);
  const t = getTicket(id);
  const from = t.status;
  t.status = status;
  writeTicket(t);
  if (status === "building") writeFileSync(lineFile(root(), id), root());
  appendEvent(t, status === "needs-human" ? "needs-human" : "status", { from, to: status, ...(note ? { note } : {}) });
  console.log(`${id}: ${from} -> ${status}`);
}

function add(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      title: { type: "string" },
      body: { type: "string" },
      "body-file": { type: "string" },
      source: { type: "string", default: "manual" },
      type: { type: "string", default: "feature" },
      priority: { type: "string", default: "3" },
      depends: { type: "string", default: "" },
      feature: { type: "string", default: "" },
      from: { type: "string" },
    },
  });
  const record = values.from ? getRecord(values.from) : undefined;
  if (record && record.status !== "later") fail(`${record.id} is closed: ${record.status}`);
  values.title ??= record?.title;
  if (!values.title) fail("add needs --title");
  if (values.feature) featurePlan(values.feature);
  const given = values["body-file"] ? readFileSync(values["body-file"], "utf8") : (values.body ?? "");
  const body = record ? `${given.trim() || values.title}\n\n## Recorded as ${record.id}\n\n${record.title}\n\n${record.body}`.trim() : given;
  // A ticket that an agent files on its own must show the problem, and must
  // not repeat an open ticket: the owner did not read it first.
  if (values.source === "agent") {
    const missing = ["Steps", "Actual", "Expected"].filter((k) => !new RegExp(`^${k}:[ \\t]*\\S`, "im").test(body));
    if (missing.length)
      fail(`an agent's ticket needs the evidence in --body, one line each: Steps: <what was done> / Actual: <what happened> / Expected: <what should happen>. Missing: ${missing.join(", ")}`);
    const norm = (t) => t.trim().replace(/\s+/g, " ").toLowerCase();
    const same = allTickets().find((t) => !TERMINAL.includes(t.status) && norm(t.title) === norm(values.title));
    if (same) fail(`${same.id} is open with the same title: add to that ticket, do not file a second one`);
  }
  const ids = allTickets().map((t) => Number(t.id.replace("T-", ""))).filter(Number.isFinite);
  const id = nextId("T", ids);
  // A test can show a defect. Whether a change is wanted only the owner can
  // say, so an agent's change waits for the owner's yes.
  const waits = values.source === "agent" && values.type !== "defect";
  mkdirSync(paths().tickets, { recursive: true });
  const ticket = {
    id,
    title: values.title.replace(/\n/g, " "),
    status: waits ? "needs-human" : "ready",
    type: values.type,
    priority: Number(values.priority),
    depends_on: values.depends.split(",").map((s) => s.trim()).filter(Boolean),
    source: values.source,
    feature: values.feature,
    body: `## Request\n\n${body.trim() || values.title}`,
    file: join(paths().tickets, `${id}.md`),
  };
  writeTicket(ticket);
  if (record) closeRecord(record, id, `Became ${id}`);
  if (waits) appendEvent(ticket, "needs-human", { from: "new", to: "needs-human", note: "filed by an agent and not a defect: build it only on the owner's yes" });
  console.log(id);
}

// Records a problem that the owner may or may not want to fix one day.
function later(argv) {
  const { values } = parseArgs({ args: argv, options: { title: { type: "string" }, body: { type: "string", default: "" } } });
  if (!values.title) fail("later needs --title");
  const dir = paths().later;
  const id = nextId("L", allTickets(dir).map((r) => Number(r.id.replace("L-", ""))).filter(Number.isFinite));
  mkdirSync(dir, { recursive: true });
  writeTicket({
    id,
    title: values.title.replace(/\n/g, " "),
    status: "later",
    type: "record",
    priority: 5,
    depends_on: [],
    source: "owner",
    body: `${values.body.trim()}\n\nRecorded (${now().slice(0, 10)})`.trim(),
    file: join(dir, `${id}.md`),
  });
  console.log(id);
}

const nextId = (prefix, numbers) => `${prefix}-${String(Math.max(0, ...numbers) + 1).padStart(3, "0")}`;

function log(id, stage, json) {
  let data = {};
  if (json) {
    try {
      data = JSON.parse(json);
    } catch {
      data = { note: json };
    }
  }
  appendEvent(getTicket(id), stage, data);
  console.log(`${id}: logged ${stage}`);
}

// Decisions live in the ledger, numbered by this script, so two sessions
// cannot give the same number to two decisions.
function decide(text, ticket) {
  if (!text) fail("usage: factory decide <text>");
  const file = join(paths().factory, "decisions.md");
  const old = existsSync(file) ? readFileSync(file, "utf8") : "# Decisions\n\nA decision is binding until a later decision replaces it.\n";
  const numbers = [...old.matchAll(/^- D-(\d+)/gm)].map((m) => Number(m[1]));
  const id = nextId("D", numbers);
  writeFileSync(file, `${old.trimEnd()}\n- ${id} (${now().slice(0, 10)}${ticket ? `, ${ticket}` : ""}): ${text.replace(/\n/g, " ")}\n`);
  return id;
}

// The owner answers a ticket that stopped with a question before any build.
function answer(id, text) {
  if (!id || !text) fail("usage: factory answer <id> <text>");
  const t = getTicket(id);
  if (t.status !== "needs-human") fail(`${id} is '${t.status}', not needs-human`);
  const decision = decide(text, id);
  t.body = `${t.body}\n\n## Owner decision (${decision})\n\n${text}`;
  t.status = "ready";
  writeTicket(t);
  appendEvent(t, "status", { from: "needs-human", to: "ready", note: `owner answered (${decision})` });
  console.log(`${id}: needs-human -> ready, recorded as ${decision}`);
}

// The architect reviews the whole system every few merged tickets.
function reviewDue() {
  const file = join(paths().factory, "last-system-review.json");
  const last = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { commit: "", merged: 0 };
  const merged = allTickets().filter((t) => t.status === "merged").length;
  const every = config().architect.systemReviewEvery;
  console.log(JSON.stringify({ due: every > 0 && merged - last.merged >= every, mergedSince: merged - last.merged, every, lastReviewCommit: last.commit }));
}

function reviewDone() {
  const merged = allTickets().filter((t) => t.status === "merged").length;
  writeFileSync(join(paths().factory, "last-system-review.json"), `${JSON.stringify({ at: now(), commit: git(["rev-parse", "HEAD"]).out.trim(), merged })}\n`);
  console.log("recorded");
}

// ---------- commands: the gate ----------

// What the builder changed: {path: [added lines, deleted lines]}, committed or
// not. The base is where the builder's branch left the line's checkout, so the
// ledger commits and other tickets' merges never count as the builder's work.
function builderChanges(mainRoot, worktree) {
  const lineHead = gitIn(mainRoot, ["rev-parse", "HEAD"]).out.trim();
  const base = gitIn(worktree, ["merge-base", "HEAD", lineHead]).out.trim();
  const changes = new Map();
  for (const row of gitIn(worktree, ["diff", "--numstat", "--no-renames", base]).out.split("\n").filter(Boolean)) {
    const [a, d, path] = row.split("\t");
    changes.set(path, a === "-" ? [0, 0] : [Number(a), Number(d)]);
  }
  for (const path of gitIn(worktree, ["ls-files", "--others", "--exclude-standard"]).out.split("\n").filter(Boolean)) {
    let lines = 0;
    try {
      lines = readFileSync(join(worktree, path), "utf8").split("\n").length;
    } catch {
      lines = 0;
    }
    changes.set(path, [lines, 0]);
  }
  for (const path of [...changes.keys()]) if (path.startsWith(".factory/")) changes.delete(path);
  return { base, changes };
}

function gateChecks(mainRoot, worktree, id, withCheck) {
  const cfg = loadConfig(mainRoot);
  const spec = readSpec(mainRoot, id);
  const checks = [];
  const addCheck = (check, pass, detail) => checks.push({ check, pass, detail });
  if (!spec) return { pass: false, base: "", checks: [{ check: "spec", pass: false, detail: `no spec for ${id}` }] };

  const { base, changes } = builderChanges(mainRoot, worktree);
  const all = [...changes.keys()].filter((p) => !matches(p, cfg.ignore));
  const isTest = (p) => matches(p, cfg.testPaths);
  const code = all.filter((p) => !isTest(p) && !matches(p, cfg.flowDocs));

  const dirty = gitIn(worktree, ["status", "--porcelain", "--", ".", ":!.factory"]).out;
  addCheck("committed", !dirty, dirty ? "uncommitted changes: commit the work" : "all work is committed");

  const outside = code.filter((p) => !matches(p, spec.files)).sort();
  addCheck("scope", !outside.length, outside.length ? `changed but not in the spec 'files' list: ${outside.join(", ")}` : "all changed files are in the spec");

  // A file that this ticket creates is not yet shared, so it is not a hit.
  const existed = (p) => gitIn(worktree, ["cat-file", "-e", `${base}:${p}`], true).ok;
  const hit = code.filter((p) => matches(p, cfg.protected) && existed(p)).sort();
  addCheck("protected", spec.touches_protected || !hit.length, !hit.length ? "no protected file changed" : `${spec.touches_protected ? "allowed by the spec" : "protected files changed"}: ${hit.join(", ")}`);

  const net = code.filter((p) => !p.endsWith(".md")).reduce((sum, p) => sum + changes.get(p)[0] - changes.get(p)[1], 0);
  // A few lines over the budget are noted, not failed: a whole new round for
  // one line costs more than the line.
  const over = spec.line_budget === undefined ? 0 : net - spec.line_budget;
  const allowed = spec.line_budget === undefined ? 0 : Math.ceil(Math.max(spec.line_budget, 0) * 0.05);
  addCheck("line_budget", spec.line_budget !== undefined && over <= allowed, spec.line_budget === undefined ? "line_budget is missing in the spec"
    : `net code lines ${net >= 0 ? "+" : ""}${net}, budget ${spec.line_budget}${over > 0 && over <= allowed ? ` (${over} over the budget, within 5%)` : ""}`);

  const testLines = all.filter(isTest).reduce((sum, p) => sum + changes.get(p)[0], 0);
  addCheck("tests_added", testLines > 0 || spec.no_test_needed, `${testLines} test lines added`);

  if (withCheck) {
    const setup = runSetup(worktree, cfg);
    addCheck("setup", setup.ok, setup.detail);
    const r = setup.ok ? runCheck(worktree, cfg, mainRoot) : { ok: false, detail: "not run: the setup failed" };
    addCheck("check", r.ok, r.detail);
  }
  return { pass: checks.every((c) => c.pass), base, checks };
}

// The fast check for an agent: setup once, then commands.check with {tests}
// filled in, as the gate runs it.
function check(worktree) {
  if (!worktree) fail("usage: factory check <worktree>");
  const wt = resolve(worktree);
  const cfg = config();
  const setup = runSetup(wt, cfg);
  const r = setup.ok ? runCheck(wt, cfg, root()) : setup;
  console.log(JSON.stringify({ ok: r.ok, detail: r.detail }, null, 2));
  process.exit(r.ok ? 0 : 1);
}

function gate(id, worktree, argv) {
  if (!id || !worktree) fail("usage: factory gate <id> <worktree> [--no-check]");
  const result = gateChecks(root(), resolve(worktree), id, !argv.includes("--no-check"));
  appendEvent(getTicket(id), "gate", { pass: result.pass, failed: result.checks.filter((c) => !c.pass).map((c) => c.check) });
  console.log(JSON.stringify({ id, ...result }, null, 2));
  process.exit(result.pass ? 0 : 1);
}

// Lines added and removed by each step of a ticket, from its commits. The
// stations' commit messages tell the steps apart: "<id>: simplify" and
// "<id>: code-review fixes"; any other commit is a build. A build after
// another step starts a new round. Merge commits are not a step's work.
function lines(id, worktree) {
  if (!id || !worktree) fail("usage: factory lines <id> <worktree>");
  const wt = resolve(worktree);
  const cfg = config();
  const { base } = builderChanges(root(), wt);
  const log = gitIn(wt, ["log", "--reverse", "--no-merges", "--no-renames", "--format=%x01%s", "--numstat", `${base}..HEAD`]).out;
  const count = () => ({ code: { added: 0, removed: 0 }, tests: { added: 0, removed: 0 } });
  const steps = [];
  const total = count();
  let round = 0;
  for (const commit of log.split("\x01").slice(1)) {
    const [subject, ...rows] = commit.split("\n");
    const step = /: simplify\s*$/.test(subject) ? "simplify" : /: code-review fixes\s*$/.test(subject) ? "code-review" : "build";
    if (!round || (step === "build" && steps.at(-1)?.step !== "build")) round += 1;
    let entry = steps.at(-1);
    if (!entry || entry.step !== step || entry.round !== round) steps.push((entry = { step, round, ...count() }));
    for (const row of rows.filter(Boolean)) {
      const [added, removed, path] = row.split("\t");
      if (added === "-" || path.startsWith("factory/") || path.startsWith(".factory/") || matches(path, cfg.ignore)) continue;
      const kind = matches(path, cfg.testPaths) ? "tests" : "code";
      for (const sum of [entry, total]) {
        sum[kind].added += Number(added);
        sum[kind].removed += Number(removed);
      }
    }
  }
  appendEvent(getTicket(id), "lines", { steps, total });
  console.log(JSON.stringify({ id, steps, total }, null, 2));
}

// Tokens used by each step. The run logs the id of each agent it starts
// ("agent" in the event). Claude Code keeps each agent's messages in
// <config>/projects/<project>/<session>/subagents/agent-<id>.jsonl, and the
// helpers an agent starts in the same folder, with parentAgentId in their
// .meta.json. An agent whose file is not found is listed in 'missing'.
function tokens(id) {
  if (!id) fail("usage: factory tokens <id>");
  const t = getTicket(id);
  const events = readRun(t).events.filter((e) => typeof e.agent === "string" && e.agent);
  const projects = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
  const list = (dir) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  };
  const folders = new Map();
  for (const project of list(projects))
    for (const session of list(join(projects, project))) {
      const dir = join(projects, project, session, "subagents");
      for (const name of list(dir)) {
        const m = name.match(/^agent-(.+)\.jsonl$/);
        if (m) folders.set(m[1], dir);
      }
    }
  const children = new Map();
  const childrenIn = (dir) => {
    if (children.has(dir)) return children.get(dir);
    const map = new Map();
    for (const name of list(dir).filter((n) => n.endsWith(".meta.json"))) {
      let parent = "";
      try {
        parent = JSON.parse(readFileSync(join(dir, name), "utf8")).parentAgentId ?? "";
      } catch {
        parent = "";
      }
      if (parent) map.set(parent, [...(map.get(parent) ?? []), name.slice("agent-".length, -".meta.json".length)]);
    }
    children.set(dir, map);
    return map;
  };
  const usageOf = (aid, dir) => {
    const byMessage = new Map();
    let n = 0;
    for (const line of readFileSync(join(dir, `agent-${aid}.jsonl`), "utf8").split("\n")) {
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      if (e.type === "assistant" && e.message?.usage) byMessage.set(e.message.id ?? `line-${n++}`, e.message.usage);
    }
    return [...byMessage.values()];
  };
  const zero = () => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });
  const add = (sum, u) => {
    sum.input += u.input_tokens ?? 0;
    sum.cacheWrite += u.cache_creation_input_tokens ?? 0;
    sum.cacheRead += u.cache_read_input_tokens ?? 0;
    sum.output += u.output_tokens ?? 0;
  };
  const steps = [];
  const total = { agents: 0, ...zero() };
  const missing = [];
  const seen = new Set();
  for (const e of events) {
    if (seen.has(e.agent)) continue;
    seen.add(e.agent);
    const dir = folders.get(e.agent);
    if (!dir) {
      missing.push(e.agent);
      continue;
    }
    const round = e.round ?? null;
    let entry = steps.find((s) => s.step === e.stage && s.round === round);
    if (!entry) steps.push((entry = { step: e.stage, round, agents: 0, ...zero() }));
    for (let todo = [e.agent]; todo.length; ) {
      const aid = todo.shift();
      if (!folders.has(aid)) continue;
      entry.agents += 1;
      total.agents += 1;
      for (const u of usageOf(aid, folders.get(aid))) {
        add(entry, u);
        add(total, u);
      }
      todo.push(...(childrenIn(dir).get(aid) ?? []));
    }
  }
  appendEvent(t, "tokens", { steps, total, missing });
  console.log(JSON.stringify({ id, steps, total, missing }, null, 2));
}

// The factory's own settings and the texts that steer agents: a plan cannot
// approve a change to them in advance.
const FACTORY_SETTINGS = [".claude/", ".github/", "factory/config.json", "**/CLAUDE.md", "**/AGENTS.md"];

// The sensitive files that the owner approved with the plan of this ticket's
// feature: 'sensitive_files: [a, b]' in factory/features/<F-n>.md. Exact paths only.
function approvedInPlan(t) {
  const file = join(paths().features, `${t.feature}.md`);
  if (!t.feature || !existsSync(file)) return [];
  const front = readFileSync(file, "utf8").replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
  const list = front.match(/^sensitive_files:\s*\[(.*)\]/m)?.[1] ?? "";
  return list.split(",").map((p) => p.trim().replace(/^["'`]|["'`]$/g, "")).filter((p) => p && !matches(p, FACTORY_SETTINGS));
}

// 'reasons' send the change to the owner. 'notes' do not: the approver and the
// report get them. With --park, a change with a reason is recorded and parked here.
function escalationCheck(id, branch, parkIt) {
  if (!id || !branch) fail("usage: factory escalation-check <id> <branch> [--park]");
  const cfg = config();
  const t = getTicket(id);
  const spec = readSpec(root(), id);
  const approved = approvedInPlan(t);
  const base = git(["merge-base", "HEAD", branch]).out.trim();
  const files = git(["diff", "--name-status", "--no-renames", base, branch]).out.split("\n").filter(Boolean);
  // Tests do not count: a well-tested change is not a riskier change.
  const lines = git(["diff", "--numstat", "--no-renames", base, branch]).out.split("\n").filter(Boolean)
    .map((row) => row.split("\t")).filter(([, , path]) => !matches(path, cfg.testPaths))
    .reduce((sum, [a, d]) => sum + (Number(a) || 0) + (Number(d) || 0), 0);
  const reasons = [];
  const notes = [];
  if (!cfg.merge.auto) reasons.push("this project merges only with the owner's approval (merge.auto is false)");
  for (const row of files) {
    const [kind, path] = row.split("\t");
    if (kind.startsWith("D") && !(spec && matches(path, spec.files))) reasons.push(`deletes ${path}, which the spec does not list`);
    const sensitive = [];
    if (matches(path, cfg.alwaysEscalate)) sensitive.push(`touches ${path}, which always goes to the owner`);
    if (cfg.escalateProtected && !kind.startsWith("A") && matches(path, cfg.protected)) sensitive.push(`changes the shared file ${path}`);
    if (sensitive.length && !kind.startsWith("D") && approved.includes(path)) notes.push(`changes ${path}, approved in the plan of ${t.feature}`);
    else reasons.push(...sensitive);
    if (cfg.systemSpec && path === cfg.systemSpec) notes.push(`changes the system specification ${path}: each changed line needs a source`);
    if (cfg.migrations && path.startsWith(cfg.migrations.path)) {
      if (!kind.startsWith("A")) reasons.push(`edits existing migration ${path}`);
      else {
        const word = git(["show", `${branch}:${path}`]).out.match(new RegExp(cfg.migrations.destructive, "i"))?.[0];
        if (word) reasons.push(`migration ${path} contains ${word.toUpperCase()}`);
      }
    }
  }
  if (lines > cfg.maxDiffLines) notes.push(`big change: ${lines} code lines (more than ${cfg.maxDiffLines}; tests are not counted)`);
  if (parkIt && reasons.length) {
    appendEvent(t, "approve", { decision: "ESCALATE", reason: reasons.join("; ") });
    park(t, reasons.join("; "));
  }
  console.log(JSON.stringify({ id, branch, files: files.length, diffLines: lines, mustEscalate: reasons.length > 0, reasons, notes }, null, 2));
}

// ---------- commands: the merge queue ----------

function waitForCi(slug, sha, cfg) {
  const deadline = Date.now() + cfg.merge.ciTimeoutMinutes * 60_000;
  const noRunsDeadline = Date.now() + 3 * 60_000;
  const wait = Number(process.env.FACTORY_POLL_MS ?? 20_000);
  for (;;) {
    const r = gh("GET", `repos/${slug}/commits/${sha}/check-runs`);
    const runs = r.json?.check_runs ?? [];
    if (runs.length && runs.every((c) => c.status === "completed")) {
      const bad = runs.filter((c) => !["success", "neutral", "skipped"].includes(c.conclusion ?? ""));
      return bad.length
        ? { ok: false, detail: `CI failed: ${bad.map((c) => `${c.name} (${c.conclusion})`).join(", ")}` }
        : { ok: true, detail: `CI passed: ${runs.map((c) => c.name).join(", ")}` };
    }
    if (!runs.length && Date.now() > noRunsDeadline) return { ok: false, detail: "no CI run started for this commit in 3 minutes (merge.ci is 'required')" };
    if (Date.now() > deadline) return { ok: false, detail: `CI did not finish in ${cfg.merge.ciTimeoutMinutes} minutes` };
    sleep(wait);
  }
}

// Opens (or finds) the pull request for a pushed branch, waits for CI when the
// project requires it (not for documents), and merges with a merge commit.
function pullRequestAndMerge(remoteBranch, sha, title, body, ci = true) {
  const cfg = config();
  const slug = repoSlug();
  const owner = slug.split("/")[0];
  let pr = gh("GET", `repos/${slug}/pulls`, { head: `${owner}:${remoteBranch}`, state: "open" }).json?.[0]?.number;
  if (!pr) {
    const created = gh("POST", `repos/${slug}/pulls`, { title, head: remoteBranch, base: cfg.defaultBranch, body });
    pr = created.json?.number;
    if (!pr) return { result: "blocked", detail: `cannot open the pull request: ${created.out.split("\n").slice(0, 3).join(" ")}` };
  }
  if (ci && cfg.merge.ci === "required") {
    const done = waitForCi(slug, sha, cfg);
    if (!done.ok) return { result: done.detail.startsWith("CI failed") ? "checks-failed" : "blocked", detail: done.detail, pr };
  }
  let last = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    const merged = gh("PUT", `repos/${slug}/pulls/${pr}/merge`, { merge_method: "merge", sha });
    if (merged.ok && merged.json?.merged) return { result: "merged", detail: `pull request #${pr}`, pr };
    last = merged.json?.message ?? merged.out.split("\n")[0];
    if (/conflict/i.test(last)) return { result: "conflict", detail: last, pr };
    sleep(Number(process.env.FACTORY_POLL_MS ?? 5_000));
  }
  return { result: "blocked", detail: `GitHub refused the merge of pull request #${pr}: ${last}`, pr };
}

function finishMerge(t, outcome, branch, exitCode) {
  appendEvent(t, "merge", { result: outcome.result, branch, detail: outcome.detail, ...(outcome.pr ? { pr: outcome.pr } : {}), ...(outcome.files ? { files: outcome.files, tree: outcome.tree, head: outcome.head } : {}) });
  commitLedger(`factory: ${t.id} ${outcome.result}`);
  console.log(JSON.stringify({ id: t.id, ...outcome }));
  process.exit(exitCode);
}

// The files of a merge that stopped, when each one is a document that both
// sides changed. Otherwise an empty list: that conflict needs a new build.
function documentConflicts(worktree, cfg) {
  const stages = new Map();
  for (const row of gitIn(worktree, ["ls-files", "-u", "-z"]).out.split("\0").filter(Boolean)) {
    const [info, path] = row.split("\t");
    stages.set(path, (stages.get(path) ?? "") + info.split(" ")[2]);
  }
  const files = [...stages.keys()];
  return files.every((f) => isDocument(f, cfg) && /23$/.test(stages.get(f))) ? files : [];
}

// The second `factory merge` after a conflict only in documents. The agent
// joined the texts; this commits them, after it checks that nothing but those
// texts differs from the merge that git made. True when it is good.
function commitJoinedDocuments(worktree, last) {
  const merging = gitIn(worktree, ["rev-parse", "--quiet", "--verify", "MERGE_HEAD"], true).ok;
  if (merging) gitIn(worktree, ["add", "-u"]);
  const tree = merging ? gitIn(worktree, ["write-tree"]).out.trim() : "HEAD";
  const changed = gitIn(worktree, ["diff", "--name-only", "--no-renames", "-z", last.tree, tree]).out.split("\0").filter(Boolean);
  const marked = last.files.some((f) => !existsSync(join(worktree, f)) || /^(<{7}|>{7}) /m.test(readFileSync(join(worktree, f), "utf8")));
  if (marked || changed.some((f) => !last.files.includes(f))) {
    gitIn(worktree, ["reset", "--quiet", "--hard", last.head]);
    return false;
  }
  if (merging) gitIn(worktree, ["commit", "--quiet", "--no-edit"]);
  return true;
}

// Exit codes: 0 merged, 3 conflict with the default branch, 4 checks failed,
// 5 blocked (push, pull request or CI could not run; a person must look),
// 6 conflict only in documents: the merge waits in `worktree` for its `files`
// to be joined, then the same command goes on.
function merge(id, branch) {
  if (!id || !branch) fail("usage: factory merge <id> <branch>");
  const cfg = config();
  const t = getTicket(id);
  if (t.status !== "approved") fail(`${id} is '${t.status}'. Only an approved ticket can merge.`);
  commitLedger(`factory: ledger before merging ${id}`);
  const dirty = dirtyOutsideFactory();
  if (dirty.length) fail(`the line's checkout has uncommitted changes: ${dirty.join(", ")}`);

  waitToMerge(id);
  const own = join(root(), ".claude", "worktrees", `merge-${id}`);
  let worktree = worktreeOf(branch);
  const temporary = !worktree || resolve(worktree) === resolve(own);
  if (!worktree) {
    worktree = own;
    gitIn(root(), ["worktree", "add", "--force", worktree, branch]);
  }
  const cleanup = () => temporary && gitIn(root(), ["worktree", "remove", "--force", worktree], true);

  // The branch must hold the latest default branch, so the checks below (and
  // CI) run on the same code that the merge will produce.
  const ref = fetchDefault();
  const before = gitIn(worktree, ["rev-parse", "HEAD"]).out.trim();
  const last = readRun(t).events.filter((e) => e.stage === "merge").pop();
  if (last?.result === "docs-conflict" && last.branch === branch && !commitJoinedDocuments(worktree, last)) {
    cleanup();
    finishMerge(t, { result: "conflict", detail: `the joined documents still hold conflict marks, or more than ${last.files.join(", ")} was changed` }, branch, 3);
  }
  if (!gitIn(worktree, ["merge", "--no-edit", ref], true).ok) {
    const files = documentConflicts(worktree, cfg);
    if (files.length) {
      // The tree with the conflict marks in it: what the joined one is compared with.
      gitIn(worktree, ["add", "--", ...files]);
      const tree = gitIn(worktree, ["write-tree"]).out.trim();
      const head = gitIn(worktree, ["rev-parse", "HEAD"]).out.trim();
      // Another merge now would change the same lines again.
      keepTurn(mergeTurn(), id, 10);
      finishMerge(t, { result: "docs-conflict", detail: `conflict with the latest ${cfg.defaultBranch} only in documents`, files, worktree, tree, head }, branch, 6);
    }
    gitIn(worktree, ["merge", "--abort"], true);
    cleanup();
    finishMerge(t, { result: "conflict", detail: `merge conflict with the latest ${cfg.defaultBranch}` }, branch, 3);
  }
  const sha = gitIn(worktree, ["rev-parse", "HEAD"]).out.trim();
  // commands.full, the whole suite, runs once here, right before the merge.
  // Without it, the fast check runs again when the default branch moved.
  if (cfg.commands.full) {
    const setup = runSetup(worktree, cfg);
    const full = setup.ok ? runTests("full", cfg.commands.full, worktree, cfg) : setup;
    if (!full.ok) {
      cleanup();
      finishMerge(t, { result: "checks-failed", detail: `the full suite, with the latest ${cfg.defaultBranch}: ${full.detail}` }, branch, 4);
    }
  } else if (sha !== before || last?.result === "docs-conflict") {
    const check = runCheck(worktree, cfg, root(), true);
    if (!check.ok) {
      cleanup();
      finishMerge(t, { result: "checks-failed", detail: `after bringing in ${cfg.defaultBranch}: ${check.detail}` }, branch, 4);
    }
  }

  const remoteBranch = `${cfg.merge.branchPrefix}${id}`;
  const push = gitIn(worktree, ["push", "--force", "origin", `HEAD:refs/heads/${remoteBranch}`], true);
  cleanup();
  if (!push.ok) finishMerge(t, { result: "blocked", detail: `cannot push ${remoteBranch}: ${push.out.split("\n").slice(-3).join(" ")}` }, branch, 5);

  const outcome = pullRequestAndMerge(remoteBranch, sha, `${id}: ${t.title}`, `Built by the factory line from \`factory/specs/${id}.md\`.`);
  if (outcome.result !== "merged") finishMerge(t, outcome, branch, outcome.result === "conflict" ? 3 : outcome.result === "checks-failed" ? 4 : 5);

  gh("DELETE", `repos/${repoSlug()}/git/refs/heads/${remoteBranch}`);
  const sync = syncLine();
  t.status = "merged";
  writeTicket(t);
  finishMerge(t, { ...outcome, detail: sync.ok ? outcome.detail : `${outcome.detail}; but the line's checkout could not bring in the merge: ${sync.detail}` }, branch, 0);
}

// Sends the ledger commits (tickets, specs, run records) to the default
// branch through a pull request. It merges only when nothing outside
// factory/ differs, so product code can never arrive this way.
function close() {
  const cfg = config();
  waitToMerge("the ledger");
  commitLedger("factory: update ledger");
  const ahead = aheadOf(fetchDefault());
  if (!ahead.length) return console.log(JSON.stringify({ result: "nothing-to-send" }));
  const foreign = ahead.filter((p) => !p.startsWith("factory/"));
  const remoteBranch = pushCurrent(cfg);
  if (foreign.length) {
    console.log(JSON.stringify({ result: "pushed-not-merged", branch: remoteBranch, detail: `the branch also changes files outside factory/: ${foreign.slice(0, 10).join(", ")}` }));
    process.exit(5);
  }
  mergeCurrent(cfg, remoteBranch, "factory: ledger", "Tickets, specs and run records from the factory line. No product code.");
}

// Merges the documents of the current branch: a design, a plan, project rules.
// It is called after the owner said yes, so it may change protected documents.
// Exit codes: 0 merged, 3 conflict, 5 other files are in it or GitHub refused.
function mergeDocs(title) {
  if (!title) fail("usage: factory merge-docs <title>");
  const cfg = config();
  const dirty = dirtyOutsideFactory();
  if (dirty.length) fail(`uncommitted changes: ${dirty.join(", ")}. Commit what belongs to this merge first.`);
  waitToMerge(title);
  commitLedger(title);
  const stop = (outcome, code) => {
    console.log(JSON.stringify(outcome));
    process.exit(code);
  };
  const ref = fetchDefault();
  const ahead = aheadOf(ref);
  if (!ahead.length) return stop({ result: "nothing-to-send" }, 0);
  const allowed = (p) => /^(factory|docs)\/|^[^/]+\.md$|(^|\/)(CLAUDE|AGENTS)\.md$/.test(p) || p === cfg.systemSpec || isDocument(p, cfg);
  const foreign = ahead.filter((p) => !allowed(p));
  if (foreign.length) stop({ result: "not-only-documents", detail: `nothing was sent; these are not documents: ${foreign.slice(0, 10).join(", ")}` }, 5);
  const joined = git(["merge", "--no-edit", ref], true);
  if (!joined.ok) {
    const files = git(["diff", "--name-only", "--diff-filter=U"]).out.split("\n").filter(Boolean);
    git(["merge", "--abort"], true);
    stop({ result: "conflict", files, detail: `conflict with the latest ${cfg.defaultBranch}: ${joined.out.split("\n").slice(-3).join(" ")}` }, 3);
  }
  mergeCurrent(cfg, pushCurrent(cfg), title, "Documents that the owner approved. No product code.");
}

const aheadOf = (ref) => git(["diff", "--name-only", "--no-renames", "-z", `${ref}...HEAD`]).out.split("\0").filter(Boolean);

function pushCurrent(cfg) {
  const current = git(["branch", "--show-current"]).out.trim();
  const remoteBranch = current && current !== cfg.defaultBranch ? current : `${cfg.merge.branchPrefix}ledger-${Date.now()}`;
  const push = git(["push", "origin", `HEAD:refs/heads/${remoteBranch}`], true);
  if (push.ok) return remoteBranch;
  console.log(JSON.stringify({ result: "blocked", detail: `cannot push ${remoteBranch}: ${push.out.split("\n").slice(-3).join(" ")}` }));
  process.exit(5);
}

// Only documents and ledger files come here, so there is no wait for CI.
function mergeCurrent(cfg, remoteBranch, title, body) {
  const outcome = pullRequestAndMerge(remoteBranch, git(["rev-parse", "HEAD"]).out.trim(), title, body, false);
  if (outcome.result === "merged") {
    if (remoteBranch.startsWith(`${cfg.merge.branchPrefix}ledger-`)) gh("DELETE", `repos/${repoSlug()}/git/refs/heads/${remoteBranch}`);
    syncLine();
  }
  console.log(JSON.stringify({ ...outcome, branch: remoteBranch }));
  process.exit(outcome.result === "merged" ? 0 : outcome.result === "conflict" ? 3 : 5);
}

// ---------- commands: the report ----------

function report(argv) {
  const dir = paths().runs;
  const records = existsSync(dir)
    ? readdirSync(dir).filter((f) => /^T-\d+\.json$/.test(f)).map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")))
    : [];
  const count = (r, test) => r.events.filter(test).length;
  const rows = records.map((r) => ({
    ticket: r.ticket,
    outcome: r.outcome ?? "in progress",
    builds: count(r, (e) => e.stage === "build"),
    gateFails: count(r, (e) => e.stage === "gate" && e.pass === false),
    gradeFails: r.events.filter((e) => e.stage === "grade" && e.verdict === "FAIL").map((e) => String(e.grader ?? "?")),
    mergeProblems: r.events.filter((e) => e.stage === "merge" && e.result !== "merged").map((e) => String(e.result)),
    escalation: [...r.events].reverse().find((e) => e.stage === "needs-human")?.note,
    minutes: r.finishedAt ? Math.round((Date.parse(r.finishedAt) - Date.parse(r.startedAt)) / 6000) / 10 : undefined,
  }));
  const done = rows.filter((r) => r.outcome !== "in progress");
  const merged = done.filter((r) => r.outcome === "merged");
  const tally = (items) => items.reduce((acc, k) => ((acc[k] = (acc[k] ?? 0) + 1), acc), {});
  const summary = {
    finished: done.length,
    merged: merged.length,
    mergedOnFirstBuild: merged.filter((r) => r.builds <= 1).length,
    sentToOwner: done.filter((r) => r.outcome === "needs-human").length,
    rejected: done.filter((r) => r.outcome === "rejected").length,
    gateFails: rows.reduce((s, r) => s + r.gateFails, 0),
    gradeFailsByGrader: tally(rows.flatMap((r) => r.gradeFails)),
    mergeProblems: tally(rows.flatMap((r) => r.mergeProblems)),
    escalationReasons: rows.filter((r) => r.outcome === "needs-human" && r.escalation).map((r) => `${r.ticket}: ${r.escalation}`),
  };
  if (argv.includes("--json")) return console.log(JSON.stringify({ summary, tickets: rows }, null, 2));
  if (!rows.length) return console.log("no runs yet");
  console.table(rows.map((r) => ({ ticket: r.ticket, outcome: r.outcome, builds: r.builds, "gate fails": r.gateFails, "grade fails": r.gradeFails.join(" ") || "", minutes: r.minutes ?? "" })));
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "n/a");
  console.log(`finished: ${summary.finished}`);
  console.log(`merged: ${summary.merged} (${pct(summary.merged, summary.finished)})`);
  console.log(`merged on the first build: ${summary.mergedOnFirstBuild} (${pct(summary.mergedOnFirstBuild, summary.merged)})`);
  console.log(`sent to the owner: ${summary.sentToOwner}`);
  for (const line of summary.escalationReasons) console.log(`  ${line}`);
}

// ---------- hooks ----------

function readHookInput() {
  try {
    return JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return {};
  }
}

// PostToolUse on Write|Edit: runs the per-file checks in `editChecks` for the
// edited file. Exit code 2 sends the failure straight back to the agent.
function hookEdit() {
  const file = readHookInput().tool_input?.file_path ?? "";
  if (!file || !existsSync(file)) return;
  const top = run("git", ["rev-parse", "--show-toplevel"], dirname(file));
  if (!top.ok) return;
  const checkout = top.out.trim();
  const configDir = [checkout, process.env.CLAUDE_PROJECT_DIR ?? ""].find((d) => d && existsSync(join(d, "factory", "config.json")));
  if (!configDir) return;
  const rel = resolve(file).replace(/\\/g, "/").replace(`${checkout.replace(/\\/g, "/")}/`, "");
  for (const [pattern, command] of Object.entries(loadConfig(configDir).editChecks)) {
    if (!globToRegex(pattern.replace(/\*+/g, "**")).test(rel)) continue;
    const r = shell(command.replaceAll("{file}", quote(rel)), checkout);
    if (!r.ok) {
      console.error(`Check failed after editing ${rel} (${command}):\n${r.out.split("\n").slice(0, 30).join("\n")}`);
      process.exit(2);
    }
  }
}

// SubagentStop for the builder: the stop cord. A builder cannot report "done"
// while the gate fails. After MAX_BLOCKS attempts the hook lets it stop; the
// supervisor runs the gate again and sends the ticket to the owner.
function hookBuilderStop() {
  const MAX_BLOCKS = 3;
  const input = readHookInput();
  const message = input.last_assistant_message ?? "";
  const worktree = message.match(/^WORKTREE: (.+)$/m)?.[1]?.trim() || input.cwd || "";
  const id = message.match(/^TICKET: (\S+)/m)?.[1] ?? "";
  if (!worktree || !existsSync(worktree) || !run("git", ["rev-parse", "--git-dir"], worktree).ok) return;
  const isLine = (dir) => dir && existsSync(join(dir, "factory", "config.json"));
  const known = id && existsSync(lineFile(worktree, id)) ? readFileSync(lineFile(worktree, id), "utf8") : "";
  const mainRoot = isLine(known) ? known : process.env.CLAUDE_PROJECT_DIR;
  if (!isLine(mainRoot)) return;
  if (!id) return block("End with the required report. It must start with the line 'TICKET: <id>'.");
  // The builder cannot correct a checkout with no spec. The line's own gate runs after this.
  if (!readSpec(mainRoot, id)) return;
  if (/^NOTES: .*\bIMPOSSIBLE\b/m.test(message)) return;

  const counter = join(worktree, ".factory", "gate-blocks");
  const blocks = existsSync(counter) ? Number(readFileSync(counter, "utf8")) || 0 : 0;
  const result = gateChecks(mainRoot, worktree, id, true);
  mkdirSync(dirname(counter), { recursive: true });
  writeFileSync(join(worktree, ".factory", "last-gate.json"), JSON.stringify({ at: now(), ...result }, null, 1));
  if (result.pass || blocks >= MAX_BLOCKS) return rmSync(counter, { force: true });

  writeFileSync(counter, String(blocks + 1));
  const problems = result.checks.filter((c) => !c.pass).map((c) => `- ${c.check}: ${c.detail}`).join("\n");
  block(`Not done yet (gate attempt ${blocks + 1} of ${MAX_BLOCKS}).\n${problems}\nFix this, commit, then finish with the required report. If the spec cannot be met inside its limits, write 'NOTES: IMPOSSIBLE, <why>' in the report.`);

  function block(reason) {
    console.log(JSON.stringify({ decision: "block", reason }));
  }
}

// ---------- dispatch ----------

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case "doctor":
    doctor();
    break;
  case "preflight":
    preflight();
    break;
  case "board":
    board();
    break;
  case "next":
    next(rest[0]);
    break;
  case "feature":
    feature(rest[0]);
    break;
  case "show":
    show(rest[0]);
    break;
  case "set":
    setStatus(rest[0], rest[1], rest.slice(2).join(" ") || undefined);
    break;
  case "add":
    add(rest);
    break;
  case "later":
    later(rest);
    break;
  case "log":
    log(rest[0], rest[1], rest[2]);
    break;
  case "decide":
    console.log(decide(rest.join(" ")));
    break;
  case "answer":
    answer(rest[0], rest.slice(1).join(" "));
    break;
  case "review-due":
    reviewDue();
    break;
  case "review-done":
    reviewDone();
    break;
  case "spec-check":
    specCheck(rest[0], rest[1] === "--agent" ? rest[2] : undefined);
    break;
  case "overlap":
    overlap(rest);
    break;
  case "gate":
    gate(rest[0], rest[1], rest.slice(2));
    break;
  case "check":
    check(rest[0]);
    break;
  case "tokens":
    tokens(rest[0]);
    break;
  case "lines":
    lines(rest[0], rest[1]);
    break;
  case "escalation-check":
    escalationCheck(rest[0], rest[1], rest.includes("--park"));
    break;
  case "merge":
    merge(rest[0], rest[1]);
    break;
  case "merge-docs":
    mergeDocs(rest.join(" "));
    break;
  case "close":
    close();
    break;
  case "commit-ledger":
    console.log(commitLedger(rest.join(" ") || "factory: update ledger") ? "committed" : "nothing to commit");
    break;
  case "report":
    report(rest);
    break;
  case "hook":
    if (rest[0] === "edit") hookEdit();
    else if (rest[0] === "builder-stop") hookBuilderStop();
    break;
  default:
    console.log(readFileSync(new URL(import.meta.url), "utf8").split("\nimport ")[0]);
    process.exit(command ? 1 : 0);
}
