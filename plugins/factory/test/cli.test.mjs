// Tests for the factory CLI. Each test builds a small repository with a local
// bare "GitHub" and a fake `gh`, so nothing here needs the network.
//   node --test plugins/factory/test/
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "scripts", "cli.mjs");
const FAKE_GH = join(here, "fake-gh.mjs");
chmodSync(FAKE_GH, 0o755);

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function write(rootDir, path, content) {
  mkdirSync(dirname(join(rootDir, path)), { recursive: true });
  writeFileSync(join(rootDir, path), content);
}

// `sessionBranch` gives the shape of a cloud session: the line runs on its own
// branch, not on the default branch.
function sandbox(config = {}, sessionBranch = true) {
  const dir = mkdtempSync(join(tmpdir(), "factory-test-"));
  const bare = join(dir, "acme", "shop.git");
  mkdirSync(bare, { recursive: true });
  git(bare, "init", "--quiet", "--bare", "-b", "main");
  const work = join(dir, "work");
  git(dir, "clone", "--quiet", bare, "work");
  git(work, "config", "user.name", "test");
  git(work, "config", "user.email", "test@example.com");
  git(work, "checkout", "--quiet", "-b", "main");
  write(work, ".gitignore", ".claude/worktrees/\n.factory/\n");
  write(work, "src/app.txt", "one\ntwo\nthree\n");
  write(work, "src/shared.txt", "shared\n");
  write(work, "tests/test_app.txt", "test one\n");
  write(work, "factory/config.json", JSON.stringify({
    commands: { check: "test ! -f FAIL && (cat SKIPS 2>/dev/null || true)" },
    protected: ["src/shared.txt", "src/new_shared.txt"],
    ...config,
  }));
  git(work, "add", "-A");
  git(work, "commit", "--quiet", "-m", "start");
  git(work, "push", "--quiet", "-u", "origin", "main");
  if (sessionBranch) git(work, "checkout", "--quiet", "-b", "session");
  return { dir, work, bare, env: { ...process.env, FACTORY_GH: FAKE_GH, FAKE_GH_DIR: dir, FAKE_REMOTE: bare, FACTORY_POLL_MS: "10", FACTORY_HOME: join(dir, "home"), FACTORY_IN_TEST_QUEUE: "" } };
}

function cli(sb, args, extra = {}) {
  const r = spawnSync(process.execPath, ["--no-warnings", CLI, ...args], { cwd: extra.cwd ?? sb.work, env: { ...sb.env, ...extra.env }, input: extra.input, encoding: "utf8" });
  let json;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    json = undefined;
  }
  return { code: r.status, out: `${r.stdout}${r.stderr}`, json };
}

function ticketWithSpec(sb, title, front) {
  const id = cli(sb, ["add", "--title", title]).out.trim();
  write(sb.work, `factory/specs/${id}.md`, `---\nid: ${id}\n${front}\n---\n\n# ${id}: ${title}\n\n## Acceptance criteria\n1. It works (source: ticket) (check: unit test)\n\n## Needs human\nno\n`);
  cli(sb, ["set", id, "specced"]);
  cli(sb, ["commit-ledger", `specs for ${id}`]);
  return id;
}

function build(sb, id, files, commit = true) {
  const branch = `wt-${id}`;
  const worktree = join(sb.work, ".claude", "worktrees", branch);
  git(sb.work, "worktree", "add", "--quiet", "-b", branch, worktree);
  for (const [path, content] of Object.entries(files)) write(worktree, path, content);
  if (commit) {
    git(worktree, "add", "-A");
    git(worktree, "commit", "--quiet", "-m", `${id}: build`);
  }
  return { branch, worktree };
}

const SPEC = "type: feature\nfiles:\n  - src/app.txt\ntouches_protected: no\nno_test_needed: no\nline_budget: 5";
const checksOf = (json) => Object.fromEntries(json.checks.map((c) => [c.check, c.pass]));

test("gate passes a build that stays inside its spec", () => {
  const sb = sandbox();
  const id = ticketWithSpec(sb, "Add a line", SPEC);
  const { worktree } = build(sb, id, { "src/app.txt": "one\ntwo\nthree\nfour\n", "tests/test_app.txt": "test one\ntest four\n" });
  const r = cli(sb, ["gate", id, worktree]);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.json.pass, true);
});

test("gate ignores ledger commits and other merged work on the line", () => {
  const sb = sandbox();
  const id = ticketWithSpec(sb, "Add a line", SPEC);
  const { worktree } = build(sb, id, { "src/app.txt": "one\ntwo\nthree\nfour\n", "tests/test_app.txt": "test one\ntest four\n" });
  // The line moves on after the builder started: another ticket and a doc.
  ticketWithSpec(sb, "Other ticket", SPEC);
  write(sb.work, "docs/notes.md", "notes\n");
  git(sb.work, "add", "-A");
  git(sb.work, "commit", "--quiet", "-m", "docs");
  assert.equal(cli(sb, ["gate", id, worktree]).json.checks.find((c) => c.check === "scope").pass, true);
});

test("gate runs the setup command once in a new worktree, and a failed setup fails the gate", () => {
  const sb = sandbox({ commands: { setup: "mkdir -p .factory && echo run >> .factory/setup-runs", check: "test -f .factory/setup-runs" } });
  const id = ticketWithSpec(sb, "Add a line", SPEC);
  const { worktree } = build(sb, id, { "src/app.txt": "one\ntwo\nthree\nfour\n", "tests/test_app.txt": "test one\ntest four\n" });
  assert.equal(cli(sb, ["gate", id, worktree]).code, 0);
  assert.equal(cli(sb, ["gate", id, worktree]).code, 0);
  assert.equal(readFileSync(join(worktree, ".factory", "setup-runs"), "utf8"), "run\n");

  const bad = sandbox({ commands: { setup: "exit 7", check: "true" } });
  const id2 = ticketWithSpec(bad, "Add a line", SPEC);
  const built = build(bad, id2, { "src/app.txt": "one\ntwo\nthree\nfour\n", "tests/test_app.txt": "test one\ntest four\n" });
  const r = cli(bad, ["gate", id2, built.worktree]);
  assert.equal(r.code, 1);
  assert.equal(checksOf(r.json).setup, false);
});

test("tokens sums each logged agent and the helpers it started, per step", () => {
  const sb = sandbox();
  const id = ticketWithSpec(sb, "Add a line", SPEC);
  const claude = join(sb.dir, "claude");
  const agents = join(claude, "projects", "-repo", "session-1", "subagents");
  mkdirSync(agents, { recursive: true });
  const usage = (input, write, read, output) => ({ input_tokens: input, cache_creation_input_tokens: write, cache_read_input_tokens: read, output_tokens: output });
  const agent = (aid, parent, messages) => {
    writeFileSync(join(agents, `agent-${aid}.meta.json`), JSON.stringify(parent ? { parentAgentId: parent } : {}));
    writeFileSync(join(agents, `agent-${aid}.jsonl`), messages.map(([mid, u]) => JSON.stringify({ type: "assistant", message: { id: mid, usage: u } })).join("\n") + "\n");
  };
  agent("abuild", "", [["m1", usage(10, 100, 1000, 5)], ["m1", usage(10, 100, 1000, 5)], ["m2", usage(1, 0, 2000, 20)]]);
  agent("areview", "", [["m3", usage(2, 50, 500, 10)]]);
  agent("ahelper", "areview", [["m4", usage(3, 30, 300, 7)]]);
  cli(sb, ["log", id, "build", JSON.stringify({ round: 1, agent: "abuild" })]);
  cli(sb, ["log", id, "code-review", JSON.stringify({ round: 1, agent: "areview" })]);
  cli(sb, ["log", id, "grade", JSON.stringify({ round: 1, agent: "agone" })]);
  const r = cli(sb, ["tokens", id], { env: { CLAUDE_CONFIG_DIR: claude } });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.json.steps, [
    { step: "build", round: 1, agents: 1, input: 11, cacheWrite: 100, cacheRead: 3000, output: 25 },
    { step: "code-review", round: 1, agents: 2, input: 5, cacheWrite: 80, cacheRead: 800, output: 17 },
  ]);
  assert.deepEqual(r.json.total, { agents: 3, input: 16, cacheWrite: 180, cacheRead: 3800, output: 42 });
  assert.deepEqual(r.json.missing, ["agone"]);
});

test("lines counts added and removed lines for each step and round", () => {
  const sb = sandbox();
  const id = ticketWithSpec(sb, "Add lines", SPEC);
  const { worktree } = build(sb, id, { "src/app.txt": "one\ntwo\nthree\nfour\nfive\n", "tests/test_app.txt": "test one\ntest four\n" });
  const step = (files, message) => {
    for (const [path, content] of Object.entries(files)) write(worktree, path, content);
    git(worktree, "add", "-A");
    git(worktree, "commit", "--quiet", "-m", message);
  };
  step({ "src/app.txt": "one\ntwo\nthree\nfour\n" }, `${id}: simplify`);
  step({ "src/app.txt": "one\ntwo\nthree\nFOUR\n" }, `${id}: code-review fixes`);
  step({ "src/app.txt": "one\ntwo\nthree\nFOUR\nsix\n", "tests/test_app.txt": "test one\ntest four\ntest six\n" }, `${id}: Add lines`);
  const r = cli(sb, ["lines", id, worktree]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.json.steps, [
    { step: "build", round: 1, code: { added: 2, removed: 0 }, tests: { added: 1, removed: 0 } },
    { step: "simplify", round: 1, code: { added: 0, removed: 1 }, tests: { added: 0, removed: 0 } },
    { step: "code-review", round: 1, code: { added: 1, removed: 1 }, tests: { added: 0, removed: 0 } },
    { step: "build", round: 2, code: { added: 1, removed: 0 }, tests: { added: 1, removed: 0 } },
  ]);
  assert.deepEqual(r.json.total, { code: { added: 4, removed: 2 }, tests: { added: 2, removed: 0 } });
  const run = JSON.parse(readFileSync(join(sb.work, "factory", "runs", `${id}.json`), "utf8"));
  assert.equal(run.events.at(-1).stage, "lines");
});

test("gate fails on scope, budget, missing tests and uncommitted work", () => {
  const sb = sandbox();
  const id = ticketWithSpec(sb, "Add a line", SPEC);
  const { worktree } = build(sb, id, { "src/app.txt": "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n", "src/other.txt": "x\n", "factory/config.json": "{}" });
  write(worktree, "src/loose.txt", "not committed\n");
  const r = cli(sb, ["gate", id, worktree, "--no-check"]);
  assert.equal(r.code, 1);
  assert.deepEqual(checksOf(r.json), { committed: false, scope: false, protected: true, line_budget: false, tests_added: false });
  assert.match(r.json.checks.find((c) => c.check === "scope").detail, /factory\/config\.json.*src\/other\.txt/);
});

test("gate: a protected file fails when changed, but not when this ticket creates it", () => {
  const sb = sandbox();
  const front = "type: feature\nfiles:\n  - src/shared.txt\n  - src/new_shared.txt\ntouches_protected: no\nno_test_needed: yes\nline_budget: 9";
  const a = ticketWithSpec(sb, "Create shared", front);
  const created = build(sb, a, { "src/new_shared.txt": "new\n" });
  assert.equal(checksOf(cli(sb, ["gate", a, created.worktree, "--no-check"]).json).protected, true);
  const b = ticketWithSpec(sb, "Change shared", front);
  const changed = build(sb, b, { "src/shared.txt": "changed\n" });
  assert.equal(checksOf(cli(sb, ["gate", b, changed.worktree, "--no-check"]).json).protected, false);
});

test("gate fails when the check command skips tests", () => {
  const sb = sandbox();
  const id = ticketWithSpec(sb, "Add a line", "type: feature\nfiles:\n  - src/app.txt\n  - SKIPS\nno_test_needed: yes\nline_budget: 9");
  const { worktree } = build(sb, id, { SKIPS: "58 passed, 115 skipped in 2.1s\n" });
  const check = cli(sb, ["gate", id, worktree]).json.checks.find((c) => c.check === "check");
  assert.equal(check.pass, false);
  assert.match(check.detail, /115 tests were skipped/);
});

test("spec-check finds an incomplete spec", () => {
  const sb = sandbox();
  const id = cli(sb, ["add", "--title", "Thin"]).out.trim();
  write(sb.work, `factory/specs/${id}.md`, `---\nid: ${id}\nfiles:\n  - src/shared.txt\n---\n\n## Acceptance criteria\n1. Works\n\n## Needs human\nyes, a decision\n`);
  const r = cli(sb, ["spec-check", id]);
  assert.equal(r.code, 1);
  assert.equal(r.json.needsHuman, true);
  assert.equal(r.json.problems.length, 4, r.out); // budget, criterion without a check, without a source, protected not declared
});

test("spec-check wants a source for each criterion, and refuses a section of the agent's own rules", () => {
  const sb = sandbox();
  const id = cli(sb, ["add", "--title", "Two screens"]).out.trim();
  const spec = (criteria, more = "") => write(sb.work, `factory/specs/${id}.md`,
    `---\nid: ${id}\nfiles:\n  - src/app.txt\nline_budget: 5\n---\n\n## Acceptance criteria\n${criteria}\n${more}\n## Needs human\nno\n`);
  const problems = () => cli(sb, ["spec-check", id]).json.problems;
  spec("1. The list shows it (source: ticket) (check: unit test)\n2. An email shows as unknown (check: unit test)");
  assert.match(problems().join(), /^1 criteria do not say who asked for them/);
  spec("1. The text is new (source: conflict, D-087 over docs/design/a.html) (check: unit test)");
  assert.deepEqual(problems(), []);
  spec("1. An email shows as unknown (source: ) (check: unit test)");
  assert.equal(problems().length, 1);
  spec("1. The list shows it (source: ticket) (check: unit test)", "\n## Choices\n- An email shows as unknown.\n");
  assert.match(problems().join(), /remove the 'Choices' section/);
});

test("spec-check says how much the architect reviews: full, scope or none", () => {
  const spec = (sb, id, type) => write(sb.work, `factory/specs/${id}.md`,
    `---\nid: ${id}\ntype: ${type}\nfiles:\n  - src/app.txt\nline_budget: 5\n---\n\n## Acceptance criteria\n1. Works (source: ticket) (check: unit test)\n\n## Needs human\nno\n`);
  const levels = (specReview) => {
    const sb = sandbox({ architect: { specReview } });
    write(sb.work, "factory/features/F-1.md", "---\nid: F-1\ntitle: Meeting invites\n---\n");
    const planned = cli(sb, ["add", "--title", "a", "--feature", "F-1"]).out.trim();
    const loose = cli(sb, ["add", "--title", "b"]).out.trim();
    return [[planned, "feature"], [loose, "feature"], [loose, "defect"]].map(([id, type]) => {
      spec(sb, id, type);
      return cli(sb, ["spec-check", id]).json.architect;
    });
  };
  assert.deepEqual(levels("features"), ["scope", "full", "scope"]);
  assert.deepEqual(levels("always"), ["full", "full", "full"]);
  assert.deepEqual(levels("never"), ["none", "none", "none"]);
});

test("overlap defers a ticket that shares a file or a second ticket on protected files", () => {
  const sb = sandbox();
  const a = ticketWithSpec(sb, "A", "files:\n  - src/app.txt\ntouches_protected: yes\nline_budget: 5");
  const b = ticketWithSpec(sb, "B", "files:\n  - src/app.txt\nline_budget: 5");
  const c = ticketWithSpec(sb, "C", "files:\n  - src/c.txt\nline_budget: 5");
  const d = ticketWithSpec(sb, "D", "files:\n  - src/d/**\ntouches_protected: yes\nline_budget: 5");
  const r = cli(sb, ["overlap", a, b, c, d]).json;
  assert.deepEqual(r.parallel, [a, c]);
  assert.deepEqual(r.deferred.map((x) => x.id), [b, d]);
});

test("escalation-check: protected paths, unlisted deletes, and merge.auto", () => {
  const sb = sandbox({ alwaysEscalate: [".github/"], maxDiffLines: 3 });
  const id = ticketWithSpec(sb, "Risky", SPEC);
  const { branch } = build(sb, id, { ".github/workflows/ci.yml": "a\nb\nc\nd\n" });
  git(join(sb.work, ".claude", "worktrees", branch), "rm", "--quiet", "src/shared.txt");
  git(join(sb.work, ".claude", "worktrees", branch), "commit", "--quiet", "-m", "delete");
  const r = cli(sb, ["escalation-check", id, branch]).json;
  assert.equal(r.mustEscalate, true);
  assert.equal(r.reasons.length, 3, JSON.stringify(r.reasons)); // CI path, unlisted delete, shared file

  const quiet = sandbox({ merge: { auto: false } });
  const id2 = ticketWithSpec(quiet, "Small", SPEC);
  const small = build(quiet, id2, { "src/app.txt": "one\ntwo\nthree\nfour\n" });
  assert.match(cli(quiet, ["escalation-check", id2, small.branch]).json.reasons[0], /owner's approval/);
});

test("escalation-check: a big change is a note, not a stop; test lines do not count", () => {
  const sb = sandbox({ maxDiffLines: 3 });
  const id = ticketWithSpec(sb, "Tested", SPEC);
  const { branch } = build(sb, id, { "src/app.txt": "one\ntwo\nthree\nfour\n", "tests/test_app.txt": "1\n2\n3\n4\n5\n6\n7\n8\n" });
  const r = cli(sb, ["escalation-check", id, branch]).json;
  assert.equal(r.mustEscalate, false, JSON.stringify(r.reasons));
  assert.equal(r.diffLines, 1);
  assert.deepEqual(r.notes, []);

  const id2 = ticketWithSpec(sb, "Big", SPEC);
  const big = build(sb, id2, { "src/app.txt": "1\n2\n3\n4\n5\n6\n" });
  const b = cli(sb, ["escalation-check", id2, big.branch, "--park"]).json;
  assert.equal(b.mustEscalate, false, JSON.stringify(b.reasons));
  assert.match(b.notes.join(), /big change: 9 code lines \(more than 3; tests are not counted\)/);
});

test("gate lets the code go over line_budget by 5% at most, rounded up", () => {
  const sb = sandbox();
  const front = "type: feature\nfiles:\n  - src/app.txt\nno_test_needed: yes\nline_budget: 20";
  const lines = (n) => `${Array.from({ length: 3 + n }, (_, i) => `l${i}`).join("\n")}\n`;
  const near = ticketWithSpec(sb, "Near", front);
  const ok = cli(sb, ["gate", near, build(sb, near, { "src/app.txt": lines(21) }).worktree, "--no-check"]).json;
  const budget = ok.checks.find((c) => c.check === "line_budget");
  assert.equal(budget.pass, true, budget.detail);
  assert.match(budget.detail, /1 over the budget, within 5%/);
  const far = ticketWithSpec(sb, "Far", front);
  const bad = cli(sb, ["gate", far, build(sb, far, { "src/app.txt": lines(22) }).worktree, "--no-check"]).json;
  assert.equal(bad.checks.find((c) => c.check === "line_budget").pass, false);
});

function approvedBuild(sb, files) {
  const id = ticketWithSpec(sb, "Add a line", SPEC);
  const built = build(sb, id, files);
  cli(sb, ["set", id, "approved"]);
  return { id, ...built };
}

test("merge: push, pull request, merge, and the line receives the result", () => {
  const sb = sandbox();
  const { id, branch } = approvedBuild(sb, { "src/app.txt": "one\ntwo\nthree\nfour\n" });
  const r = cli(sb, ["merge", id, branch]);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.json.result, "merged");
  assert.match(git(sb.bare, "show", "main:src/app.txt"), /four/);
  assert.match(readFileSync(join(sb.work, "src/app.txt"), "utf8"), /four/);
  assert.match(readFileSync(join(sb.work, `factory/tickets/${id}.md`), "utf8"), /status: merged/);
  assert.equal(git(sb.work, "status", "--porcelain"), "");
  assert.equal(JSON.parse(readFileSync(join(sb.work, `factory/runs/${id}.json`), "utf8")).outcome, "merged");
});

test("merge refuses a ticket that is not approved", () => {
  const sb = sandbox();
  const id = ticketWithSpec(sb, "Add a line", SPEC);
  const { branch } = build(sb, id, { "src/app.txt": "x\n" });
  assert.equal(cli(sb, ["merge", id, branch]).code, 1);
  assert.doesNotMatch(git(sb.bare, "branch", "--list"), /factory/);
});

function moveMain(sb, files) {
  const other = join(sb.dir, `other-${Date.now()}`);
  git(sb.dir, "clone", "--quiet", sb.bare, other);
  git(other, "config", "user.name", "other");
  git(other, "config", "user.email", "other@example.com");
  for (const [path, content] of Object.entries(files)) write(other, path, content);
  git(other, "add", "-A");
  git(other, "commit", "--quiet", "-m", "someone else");
  git(other, "push", "--quiet", "origin", "main");
}

test("merge: two tickets in a row, the second one receives the first", () => {
  const sb = sandbox();
  const a = approvedBuild(sb, { "src/a.txt": "a\n" });
  const b = approvedBuild(sb, { "src/b.txt": "b\n" });
  assert.equal(cli(sb, ["merge", a.id, a.branch]).code, 0);
  const r = cli(sb, ["merge", b.id, b.branch]);
  assert.equal(r.code, 0, r.out);
  assert.equal(git(sb.bare, "show", "main:src/a.txt"), "a");
  assert.equal(git(sb.bare, "show", "main:src/b.txt"), "b");
});

test("merge: a conflict with the default branch gives exit code 3 and merges nothing", () => {
  const sb = sandbox();
  const { id, branch } = approvedBuild(sb, { "src/app.txt": "mine\n" });
  moveMain(sb, { "src/app.txt": "theirs\n" });
  const r = cli(sb, ["merge", id, branch]);
  assert.equal(r.code, 3, r.out);
  assert.equal(git(sb.bare, "show", "main:src/app.txt"), "theirs");
  assert.match(readFileSync(join(sb.work, `factory/tickets/${id}.md`), "utf8"), /status: approved/);
});

test("merge: checks run again when the default branch moved, and a failure gives exit code 4", () => {
  const sb = sandbox();
  const { id, branch } = approvedBuild(sb, { "src/app.txt": "one\ntwo\nthree\nfour\n" });
  moveMain(sb, { FAIL: "the two changes do not work together\n" });
  const r = cli(sb, ["merge", id, branch]);
  assert.equal(r.code, 4, r.out);
  assert.doesNotMatch(git(sb.bare, "show", "main:src/app.txt"), /four/);
});

test("check with {tests} runs only the test files that the change touches", () => {
  const sb = sandbox({ commands: { check: "mkdir -p .factory && echo {tests} > .factory/ran" } });
  write(sb.work, "tests/test_uses_app.txt", "reads app.txt\n");
  write(sb.work, "tests/test_other.txt", "reads shared.txt\n");
  write(sb.work, "tests/fixtures/app.data", "app\n");
  git(sb.work, "add", "-A");
  git(sb.work, "commit", "--quiet", "-m", "more tests");
  const id = ticketWithSpec(sb, "Add a line", SPEC);
  const { worktree } = build(sb, id, { "src/app.txt": "one\ntwo\nthree\nfour\n", "tests/test_app.txt": "test one\ntest four\n" });
  const r = cli(sb, ["gate", id, worktree]);
  assert.equal(r.code, 0, r.out);
  assert.equal(readFileSync(join(worktree, ".factory", "ran"), "utf8"), "tests/test_app.txt tests/test_uses_app.txt\n");
});

test("merge runs commands.full once before the merge, even when the default branch did not move", () => {
  const failing = sandbox({ commands: { check: "true", full: "exit 1" } });
  const a = approvedBuild(failing, { "src/app.txt": "one\ntwo\nthree\nfour\n" });
  const r = cli(failing, ["merge", a.id, a.branch]);
  assert.equal(r.code, 4, r.out);
  assert.match(r.out, /exit 1/);
  assert.doesNotMatch(git(failing.bare, "show", "main:src/app.txt"), /four/);

  const passing = sandbox({ commands: { check: "exit 1", full: "true" } });
  const b = approvedBuild(passing, { "src/app.txt": "one\ntwo\nthree\nfour\n" });
  assert.equal(cli(passing, ["merge", b.id, b.branch]).code, 0);
});

test("merge with required CI: failing CI is exit 4, no CI is exit 5, green CI merges", () => {
  const ci = (runs) => ({ env: { FAKE_CI: JSON.stringify(runs) } });
  let sb = sandbox({ merge: { ci: "required", ciTimeoutMinutes: 0.001 } });
  let t = approvedBuild(sb, { "src/app.txt": "one\ntwo\nthree\nfour\n" });
  assert.equal(cli(sb, ["merge", t.id, t.branch], ci([{ name: "tests", status: "completed", conclusion: "failure" }])).code, 4);
  assert.equal(cli(sb, ["merge", t.id, t.branch], ci([{ name: "tests", status: "in_progress", conclusion: null }])).code, 5);
  const ok = cli(sb, ["merge", t.id, t.branch], ci([{ name: "tests", status: "completed", conclusion: "success" }]));
  assert.equal(ok.code, 0, ok.out);
  assert.equal(JSON.parse(readFileSync(join(sb.dir, "gh-state.json"), "utf8")).pulls.length, 1, "one pull request is used again, not three");
});

test("close sends the ledger to the default branch, from a session branch and from main", () => {
  for (const sessionBranch of [true, false]) {
    const sb = sandbox({}, sessionBranch);
    const id = ticketWithSpec(sb, "Waiting", SPEC);
    cli(sb, ["set", id, "needs-human", "the owner must decide"]);
    const r = cli(sb, ["close"]);
    assert.equal(r.code, 0, r.out);
    assert.match(git(sb.bare, "show", `main:factory/tickets/${id}.md`), /needs-human/);
    assert.equal(cli(sb, ["close"]).json.result, "nothing-to-send");
  }
});

test("close does not merge when the branch holds product code", () => {
  const sb = sandbox();
  write(sb.work, "src/app.txt", "edited by hand\n");
  git(sb.work, "commit", "--quiet", "-am", "hand edit");
  ticketWithSpec(sb, "Waiting", SPEC);
  const r = cli(sb, ["close"]);
  assert.equal(r.code, 5);
  assert.equal(r.json.result, "pushed-not-merged");
  assert.equal(git(sb.bare, "show", "main:src/app.txt"), "one\ntwo\nthree");
});

test("merge-docs merges approved documents without the gh tool, and does not wait for CI", async () => {
  for (const sessionBranch of [true, false]) {
    const sb = sandbox({ systemSpec: "System-Spec.md", protected: ["System-Spec.md"], merge: { ci: "required", ciTimeoutMinutes: 0.001 } }, sessionBranch);
    const documents = ["System-Spec.md", "docs/decisions.md", "docs/spec/screen.html", "CLAUDE.md", "factory/decisions.md"];
    for (const path of documents) write(sb.work, path, "approved\n");
    git(sb.work, "add", "-A");
    git(sb.work, "commit", "--quiet", "-m", "design");
    moveMain(sb, { "src/late.txt": "late\n" });
    await withFakeApi(sb, async (extra) => {
      const r = cli(sb, ["merge-docs", "design: bank proposals"], extra);
      assert.equal(r.code, 0, r.out);
      assert.equal(r.json.result, "merged");
      for (const path of documents) assert.equal(git(sb.bare, "show", `main:${path}`), "approved");
      assert.equal(JSON.parse(readFileSync(join(sb.dir, "gh-state.json"), "utf8")).pulls[0].title, "design: bank proposals");
      assert.equal(cli(sb, ["merge-docs", "again"], extra).json.result, "nothing-to-send");
    });
  }
});

test("merge-docs refuses product code, a skill and uncommitted work, and pushes nothing", () => {
  for (const path of ["src/app.txt", "skills/daily/SKILL.md", ".claude/settings.json"]) {
    const sb = sandbox();
    write(sb.work, "docs/plan.md", "plan\n");
    write(sb.work, path, "changed\n");
    const dirty = cli(sb, ["merge-docs", "plan"]);
    assert.equal(dirty.code, 1);
    assert.match(dirty.out, /uncommitted/);
    git(sb.work, "add", "-A");
    git(sb.work, "commit", "--quiet", "-m", "mixed");
    const r = cli(sb, ["merge-docs", "plan"]);
    assert.equal(r.code, 5, r.out);
    assert.equal(r.json.result, "not-only-documents");
    assert.ok(r.json.detail.includes(path));
    assert.equal(git(sb.bare, "branch", "--list", "session"), "");
  }
});

test("merge-docs names the documents that conflict, and merges after they are joined", () => {
  const sb = sandbox();
  write(sb.work, "docs/plan.md", "ours\n");
  git(sb.work, "add", "-A");
  git(sb.work, "commit", "--quiet", "-m", "plan");
  moveMain(sb, { "docs/plan.md": "theirs\n" });
  const r = cli(sb, ["merge-docs", "plan"]);
  assert.equal(r.code, 3, r.out);
  assert.deepEqual(r.json.files, ["docs/plan.md"]);
  assert.equal(git(sb.work, "status", "--porcelain"), "", "the checkout is left clean");
  spawnSync("git", ["merge", "--quiet", "origin/main"], { cwd: sb.work });
  write(sb.work, "docs/plan.md", "theirs\nours\n");
  git(sb.work, "commit", "--quiet", "-am", "join");
  assert.equal(cli(sb, ["merge-docs", "plan"]).code, 0);
  assert.equal(git(sb.bare, "show", "main:docs/plan.md"), "theirs\nours");
});

test("preflight brings in the default branch and reports problems", () => {
  const sb = sandbox();
  moveMain(sb, { "src/late.txt": "late\n" });
  const ok = cli(sb, ["preflight"]);
  assert.equal(ok.code, 0, ok.out);
  assert.ok(existsSync(join(sb.work, "src/late.txt")));
  write(sb.work, "src/app.txt", "dirty\n");
  assert.match(cli(sb, ["preflight"]).json.problems[0], /uncommitted/);
});

test("builder stop hook blocks a failing gate, then lets go after three attempts", () => {
  const sb = sandbox();
  const id = ticketWithSpec(sb, "Add a line", SPEC);
  const { worktree } = build(sb, id, { "src/app.txt": "one\ntwo\nthree\nfour\n" }); // no test added
  const input = JSON.stringify({ last_assistant_message: `TICKET: ${id}\nWORKTREE: ${worktree}\nBRANCH: wt-${id}`, cwd: worktree });
  const hook = () => cli(sb, ["hook", "builder-stop"], { input, env: { CLAUDE_PROJECT_DIR: sb.work } });
  for (let i = 1; i <= 3; i++) {
    const r = hook();
    assert.equal(r.json.decision, "block", r.out);
    assert.match(r.json.reason, new RegExp(`attempt ${i} of 3[\\s\\S]*tests_added`));
  }
  assert.equal(hook().out.trim(), "");
  write(worktree, "tests/test_app.txt", "test one\ntest four\n");
  git(worktree, "commit", "--quiet", "-am", "test");
  assert.equal(hook().out.trim(), "");
});

test("edit hook runs the check for the edited file type only", () => {
  const sb = sandbox({ editChecks: { "*.txt": "! grep -q BAD {file}" } });
  write(sb.work, "src/app.txt", "BAD\n");
  write(sb.work, "src/app.py", "BAD\n");
  const hook = (file) => cli(sb, ["hook", "edit"], { input: JSON.stringify({ tool_input: { file_path: join(sb.work, file) } }) });
  assert.equal(hook("src/app.txt").code, 2);
  assert.equal(hook("src/app.py").code, 0);
});

test("report counts builds, grade fails and escalations", () => {
  const sb = sandbox();
  const id = ticketWithSpec(sb, "Add a line", SPEC);
  cli(sb, ["log", id, "build", '{"round":1}']);
  cli(sb, ["log", id, "grade", '{"grader":"robustness","verdict":"FAIL"}']);
  cli(sb, ["log", id, "build", '{"round":2}']);
  cli(sb, ["set", id, "needs-human", "failed grading twice"]);
  const r = cli(sb, ["report", "--json"]).json;
  assert.equal(r.tickets[0].builds, 2);
  assert.deepEqual(r.summary.gradeFailsByGrader, { robustness: 1 });
  assert.deepEqual(r.summary.escalationReasons, [`${id}: failed grading twice`]);
});

test("answer puts a stopped ticket back in the queue and numbers the decision", () => {
  const sb = sandbox();
  const id = cli(sb, ["add", "--title", "Unclear"]).out.trim();
  cli(sb, ["set", id, "needs-human", "which currency?"]);
  cli(sb, ["decide", "an earlier decision"]);
  assert.match(cli(sb, ["answer", id, "Use shekels"]).out, /D-002/);
  assert.match(readFileSync(join(sb.work, `factory/tickets/${id}.md`), "utf8"), /status: ready[\s\S]*Owner decision \(D-002\)[\s\S]*Use shekels/);
  assert.equal(cli(sb, ["next"]).json[0].id, id);
});

test("review-due counts merged tickets since the last system review", () => {
  const sb = sandbox({ architect: { systemReviewEvery: 1 } });
  assert.equal(cli(sb, ["review-due"]).json.due, false);
  const t = approvedBuild(sb, { "src/app.txt": "one\ntwo\nthree\nfour\n" });
  cli(sb, ["merge", t.id, t.branch]);
  assert.equal(cli(sb, ["review-due"]).json.due, true);
  cli(sb, ["review-done"]);
  assert.equal(cli(sb, ["review-due"]).json.due, false);
});

test("preflight works in a single-branch clone that does not track the default branch", () => {
  const sb = sandbox();
  git(sb.work, "push", "--quiet", "origin", "session");
  const clone = join(sb.dir, "cloud");
  git(sb.dir, "clone", "--quiet", "--depth", "1", "--single-branch", "--branch", "session", `file://${sb.bare}`, clone);
  moveMain(sb, { "src/late.txt": "late\n" });
  const r = cli(sb, ["preflight"], { cwd: clone });
  assert.equal(r.code, 0, r.out);
});

test("escalation-check sends a change to a shared (protected) file to the owner", () => {
  const sb = sandbox();
  const id = ticketWithSpec(sb, "Change shared", "files:\n  - src/shared.txt\ntouches_protected: yes\nno_test_needed: yes\nline_budget: 5");
  const { branch } = build(sb, id, { "src/shared.txt": "changed\n", "src/new_shared.txt": "new\n" });
  assert.deepEqual(cli(sb, ["escalation-check", id, branch]).json.reasons, ["changes the shared file src/shared.txt"]);
});

// ---------- the system specification (/factory:design) ----------

const SYSTEM_SPEC = "# System\n\n## Requirements\n- **FR-1** Users can log in.\n- **NFR-2** A page loads in 1 s.\n- **UC-3** The owner files a ticket.\n- **FR-10** Search.\n";

test("spec-check: each requirement id in a spec must exist in the system spec", () => {
  const sb = sandbox({ systemSpec: "docs/system-spec.md" });
  write(sb.work, "docs/system-spec.md", SYSTEM_SPEC);
  const good = ticketWithSpec(sb, "Known ids", `${SPEC}\nrequirements:\n  - FR-1\n  - NFR-2\n  - UC-3`);
  assert.equal(cli(sb, ["spec-check", good]).code, 0, cli(sb, ["spec-check", good]).out);
  const none = ticketWithSpec(sb, "No ids", SPEC);
  assert.equal(cli(sb, ["spec-check", none]).code, 0);
  const bad = ticketWithSpec(sb, "Unknown ids", `${SPEC}\nrequirements:\n  - FR-1\n  - FR-7\n  - XX-1`);
  const r = cli(sb, ["spec-check", bad]);
  assert.equal(r.code, 1);
  assert.deepEqual(r.json.problems, [
    "requirement FR-7 is not in docs/system-spec.md",
    "requirement XX-1 is not an id of the form FR-n, NFR-n or UC-n",
  ]);
});

test("spec-check: requirements need a system spec in the config and on disk", () => {
  const noKey = sandbox();
  const a = ticketWithSpec(noKey, "No key", `${SPEC}\nrequirements:\n  - FR-1`);
  assert.deepEqual(cli(noKey, ["spec-check", a]).json.problems, ["the spec lists requirements, but factory/config.json has no 'systemSpec'"]);
  const noFile = sandbox({ systemSpec: "docs/system-spec.md" });
  const b = ticketWithSpec(noFile, "No file", `${SPEC}\nrequirements:\n  - FR-1`);
  assert.deepEqual(cli(noFile, ["spec-check", b]).json.problems, ["the spec lists requirements, but docs/system-spec.md does not exist"]);
});

test("add --feature needs the feature plan, and the ticket records its feature", () => {
  const sb = sandbox();
  const r = cli(sb, ["add", "--title", "invite", "--feature", "F-1"]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /factory\/features\/F-1\.md/);
  assert.match(cli(sb, ["add", "--title", "x", "--feature", "one"]).out, /F-n/);
  write(sb.work, "factory/features/F-1.md", "---\nid: F-1\ntitle: Meeting invites\n---\n\n## Feature tests\n- FT-1: one invite\n");
  const id = cli(sb, ["add", "--title", "invite", "--feature", "F-1"]).out.trim();
  assert.match(readFileSync(join(sb.work, "factory", "tickets", `${id}.md`), "utf8"), /^feature: F-1$/m);
  const plain = cli(sb, ["add", "--title", "plain"]).out.trim();
  assert.doesNotMatch(readFileSync(join(sb.work, "factory", "tickets", `${plain}.md`), "utf8"), /^feature:/m);
});

test("next F-n gives only that feature's tickets, and feature F-n says when it is done", () => {
  const sb = sandbox();
  write(sb.work, "factory/features/F-1.md", "---\nid: F-1\ntitle: Meeting invites\n---\n");
  const a = cli(sb, ["add", "--title", "a", "--feature", "F-1"]).out.trim();
  const b = cli(sb, ["add", "--title", "b", "--feature", "F-1", "--depends", a]).out.trim();
  const other = cli(sb, ["add", "--title", "other", "--priority", "1"]).out.trim();
  assert.deepEqual(cli(sb, ["next", "F-1"]).json.map((t) => t.id), [a]);
  assert.deepEqual(cli(sb, ["next", "5"]).json.map((t) => t.id), [other, a]);
  let f = cli(sb, ["feature", "F-1"]).json;
  assert.equal(f.title, "Meeting invites");
  assert.equal(f.done, false);
  assert.deepEqual(f.tickets.map((t) => [t.id, t.status]), [[a, "ready"], [b, "ready"]]);
  cli(sb, ["set", a, "merged"]);
  assert.deepEqual(cli(sb, ["next", "F-1"]).json.map((t) => t.id), [b]);
  cli(sb, ["set", b, "rejected"]);
  assert.equal(cli(sb, ["feature", "F-1"]).json.done, false);
  cli(sb, ["set", b, "merged"]);
  assert.equal(cli(sb, ["feature", "F-1"]).json.done, true);
  assert.match(cli(sb, ["board"]).out, new RegExp(`${a}  \\[F-1\\] a`));
  assert.notEqual(cli(sb, ["feature", "F-9"]).code, 0);
});

test("escalation-check: a change to the system spec goes to the approver, not to the owner", () => {
  const change = "files:\n  - docs/system-spec.md\nno_test_needed: yes\nline_budget: 0";
  const sb = sandbox({ systemSpec: "docs/system-spec.md" });
  const id = ticketWithSpec(sb, "Change the system", change);
  const { branch } = build(sb, id, { "docs/system-spec.md": SYSTEM_SPEC });
  const r = cli(sb, ["escalation-check", id, branch]).json;
  assert.equal(r.mustEscalate, false, JSON.stringify(r.reasons));
  assert.match(r.notes.join(), /changes the system specification docs\/system-spec\.md: each changed line needs a source/);

  // A project that wants to see each change lists the file in alwaysEscalate.
  const strict = sandbox({ systemSpec: "docs/system-spec.md", alwaysEscalate: ["docs/system-spec.md"] });
  const id2 = ticketWithSpec(strict, "Change the system", change);
  const b = build(strict, id2, { "docs/system-spec.md": SYSTEM_SPEC });
  assert.equal(cli(strict, ["escalation-check", id2, b.branch]).json.mustEscalate, true);
});

test("escalation-check: a sensitive file that the feature's plan names does not stop its tickets", () => {
  const plan = (files) => `---\nid: F-1\ntitle: Pages\nrequirements: []\nsensitive_files: [${files}]\n---\n\n# F-1\n`;
  const sb = sandbox({ alwaysEscalate: [".github/", "src/page.txt", "db/", "CLAUDE.md"], migrations: { path: "db/", destructive: "\\bDROP\\b" } });
  write(sb.work, "factory/features/F-1.md", plan('src/page.txt, "src/shared.txt", .github/ci.yml, CLAUDE.md, db/1.sql, db/2.sql'));
  const front = "files:\n  - src/**\n  - .github/**\n  - db/**\n  - CLAUDE.md\ntouches_protected: yes\nline_budget: 50";
  const make = (title, files, feature) => {
    const id = ticketWithSpec(sb, title, front);
    if (feature) {
      const file = join(sb.work, `factory/tickets/${id}.md`);
      writeFileSync(file, readFileSync(file, "utf8").replace("source: manual", `source: manual\nfeature: ${feature}`));
      cli(sb, ["commit-ledger", "feature"]);
    }
    const { branch } = build(sb, id, files);
    return cli(sb, ["escalation-check", id, branch]).json;
  };
  const both = { "src/page.txt": "page\n", "src/shared.txt": "changed\n" };

  const named = make("Named in the plan", both, "F-1");
  assert.deepEqual(named.reasons, []);
  assert.match(named.notes.join(), /src\/page\.txt.*approved in the plan of F-1/);
  assert.match(named.notes.join(), /src\/shared\.txt.*approved in the plan of F-1/);

  assert.equal(make("No feature", both).reasons.length, 2);
  assert.equal(make("A feature with no plan", both, "F-2").reasons.length, 2);

  // The factory's own settings and a destructive migration stop, whatever the plan says.
  assert.equal(make("Settings", { ".github/ci.yml": "x\n", "CLAUDE.md": "x\n" }, "F-1").reasons.length, 2);
  assert.deepEqual(make("Adds a table", { "db/1.sql": "CREATE TABLE a;\n" }, "F-1").reasons, []);
  assert.deepEqual(make("Drops a table", { "db/2.sql": "DROP TABLE a;\n" }, "F-1").reasons, ["migration db/2.sql contains DROP"]);
});

// ---------- a computer without the gh tool ----------

const NO_LOGIN = { FACTORY_NO_GH: "1", GH_TOKEN: "", GITHUB_TOKEN: "", GIT_CONFIG_GLOBAL: join(here, "no-such-file"), GIT_CONFIG_NOSYSTEM: "1" };

async function withFakeApi(sb, body) {
  const server = spawn(process.execPath, [join(here, "fake-api.mjs")], { env: sb.env, stdio: ["ignore", "pipe", "inherit"] });
  try {
    const url = await new Promise((done) => server.stdout.once("data", (d) => done(`${d}`.trim())));
    await body({ env: { ...NO_LOGIN, GH_TOKEN: "test-token", FACTORY_API: url } });
  } finally {
    server.kill();
  }
}

test("without the gh tool, a token is enough: doctor is green and merge works", async () => {
  const sb = sandbox();
  await withFakeApi(sb, async (extra) => {
    const d = cli(sb, ["doctor"], extra);
    assert.equal(d.code, 0, d.out);
    assert.match(d.json.githubThrough, /token/);
    assert.equal(d.json.canPush, true);
    const { id, branch } = approvedBuild(sb, { "src/app.txt": "one\ntwo\nthree\nfour\n" });
    const r = cli(sb, ["merge", id, branch], extra);
    assert.equal(r.code, 0, r.out);
    assert.match(git(sb.bare, "show", "main:src/app.txt"), /four/);
  });
});

test("without the gh tool, a bad token is reported and nothing is merged", async () => {
  const sb = sandbox();
  await withFakeApi(sb, async (extra) => {
    const bad = { env: { ...extra.env, GH_TOKEN: "wrong" } };
    const d = cli(sb, ["doctor"], bad);
    assert.equal(d.code, 1);
    assert.match(d.json.problems.join(" "), /Bad credentials/);
    const { id, branch } = approvedBuild(sb, { "src/app.txt": "x\n" });
    assert.notEqual(cli(sb, ["merge", id, branch], bad).code, 0);
    assert.doesNotMatch(git(sb.bare, "show", "main:src/app.txt"), /x/);
  });
});

test("doctor with no gh tool, no token and no git login tells the owner what to do", () => {
  const sb = sandbox();
  const d = cli(sb, ["doctor"], { env: NO_LOGIN });
  assert.equal(d.code, 1);
  assert.equal(d.json.githubThrough, "none");
  assert.match(d.json.problems.join(" "), /cli\.github\.com.*GH_TOKEN/);
  assert.match(cli(sb, ["preflight"], { env: NO_LOGIN }).json.problems.join(" "), /GH_TOKEN/);
});

test("help lists every command, the last ones too", () => {
  const sb = sandbox();
  const r = cli(sb, []);
  assert.equal(r.code, 0);
  for (const command of ["doctor", "later", "merge-docs", "close", "commit-ledger", "report", "hook edit"]) assert.match(r.out, new RegExp(command));
  assert.doesNotMatch(r.out, /^import /m);
});

test("spec-check counts a spec with no criteria section as 0 criteria", () => {
  const sb = sandbox();
  cli(sb, ["add", "--title", "Thing"]);
  write(sb.work, "factory/specs/T-001.md", "---\nid: T-001\ntype: feature\nfiles: [src/app.txt]\nline_budget: 10\n---\n## Needs human\nno\n");
  const r = cli(sb, ["spec-check", "T-001"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /0 acceptance criteria/);
});

test("builder stop hook finds the touched tests when it runs inside the worktree", () => {
  const sb = sandbox({ commands: { check: "mkdir -p .factory && echo {tests} > .factory/ran" } });
  const id = ticketWithSpec(sb, "Add a line", SPEC);
  const { worktree } = build(sb, id, { "src/app.txt": "one\ntwo\nthree\nfour\n", "tests/test_app.txt": "test one\ntest four\n" });
  const input = JSON.stringify({ last_assistant_message: `TICKET: ${id}\nWORKTREE: ${worktree}\nBRANCH: wt-${id}`, cwd: worktree });
  const r = cli(sb, ["hook", "builder-stop"], { input, cwd: worktree, env: { CLAUDE_PROJECT_DIR: sb.work } });
  assert.equal(r.out.trim(), "");
  assert.equal(readFileSync(join(worktree, ".factory", "ran"), "utf8"), "tests/test_app.txt\n");
});

// The line can run in a session's own worktree. CLAUDE_PROJECT_DIR is then
// another checkout, on older code, with no spec for the ticket.
test("builder stop hook uses the checkout that runs the line, not CLAUDE_PROJECT_DIR", () => {
  const sb = sandbox();
  const other = join(sb.work, ".claude", "worktrees", "other");
  git(sb.work, "worktree", "add", "--quiet", "-b", "older", other, "main");
  write(sb.work, "src/earlier.txt", "merged after the other checkout was made\n");
  git(sb.work, "add", "-A");
  git(sb.work, "commit", "--quiet", "-m", "earlier ticket");
  const id = ticketWithSpec(sb, "Add a line", SPEC);
  const { worktree } = build(sb, id, { "src/app.txt": "one\ntwo\nthree\nfour\n" }); // no test added
  const input = JSON.stringify({ last_assistant_message: `TICKET: ${id}\nWORKTREE: ${worktree}\nBRANCH: wt-${id}`, cwd: worktree });
  const hook = () => cli(sb, ["hook", "builder-stop"], { input, cwd: worktree, env: { CLAUDE_PROJECT_DIR: other } });

  // Not known where the line runs: the builder cannot correct that, so it is not blocked.
  assert.equal(hook().out.trim(), "");

  cli(sb, ["set", id, "building"]);
  const r = hook();
  assert.equal(r.json?.decision, "block", r.out);
  assert.match(r.json.reason, /tests_added/);
  assert.doesNotMatch(r.json.reason, /no spec|scope/);

  write(worktree, "tests/test_app.txt", "test one\ntest four\n");
  git(worktree, "commit", "--quiet", "-am", "test");
  assert.equal(hook().out.trim(), "");
});

test("a check that passed is not run again on the same code; changed code, a failure and the merge run it", () => {
  const sb = sandbox({ commands: { check: "echo run >> \"$RUNS\"; echo 7 passed; ! grep -q BAD src/app.txt" } });
  const log = join(sb.dir, "runs");
  const env = { RUNS: log };
  const runs = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").length - 1 : 0);
  const id = ticketWithSpec(sb, "Add a line", SPEC);
  const { branch, worktree } = build(sb, id, { "src/app.txt": "one\ntwo\nthree\nfour\n", "tests/test_app.txt": "test one\ntest four\n" });
  cli(sb, ["set", id, "building"]);
  const input = JSON.stringify({ last_assistant_message: `TICKET: ${id}\nWORKTREE: ${worktree}\nBRANCH: ${branch}`, cwd: worktree });

  assert.equal(cli(sb, ["hook", "builder-stop"], { input, cwd: worktree, env }).out.trim(), "");
  assert.equal(runs(), 1);
  const g = cli(sb, ["gate", id, worktree], { env });
  assert.equal(g.code, 0, g.out);
  assert.equal(runs(), 1, "the gate repeats nothing");
  assert.match(g.json.checks.find((c) => c.check === "check").detail, /7 passed[\s\S]*not run again: it passed on the same code/);

  // Code review: a change that is not committed yet is other code. The commit of it is the same code.
  write(worktree, "src/app.txt", "one\ntwo\nthree\nFOUR\n");
  assert.equal(cli(sb, ["check", worktree], { env }).code, 0);
  assert.equal(runs(), 2);
  git(worktree, "commit", "--quiet", "-am", "code-review fixes");
  assert.equal(cli(sb, ["gate", id, worktree], { env }).code, 0);
  assert.equal(runs(), 2);

  // A new file counts too.
  write(worktree, "tests/test_new.txt", "new\n");
  cli(sb, ["check", worktree], { env });
  assert.equal(runs(), 3);

  // A failure is never saved.
  write(worktree, "src/app.txt", "BAD\n");
  assert.equal(cli(sb, ["check", worktree], { env }).code, 1);
  assert.equal(cli(sb, ["check", worktree], { env }).code, 1);
  assert.equal(runs(), 5);

  // Another command is another check.
  git(worktree, "checkout", "--quiet", "src/app.txt");
  write(sb.work, "factory/config.json", readFileSync(join(sb.work, "factory/config.json"), "utf8").replace("7 passed", "8 passed"));
  cli(sb, ["check", worktree], { env });
  assert.equal(runs(), 6);
});

test("merge always runs the full suite, also when the same command passed on the same code", () => {
  const command = "echo run >> \"$RUNS\"";
  const sb = sandbox({ commands: { check: command, full: command } });
  const log = join(sb.dir, "runs");
  const env = { RUNS: log };
  const id = ticketWithSpec(sb, "Add a line", SPEC);
  const { branch, worktree } = build(sb, id, { "src/app.txt": "one\ntwo\nthree\nfour\n", "tests/test_app.txt": "test one\ntest four\n" });
  assert.equal(cli(sb, ["gate", id, worktree], { env }).code, 0);
  cli(sb, ["set", id, "approved"]);
  const m = cli(sb, ["merge", id, branch], { env });
  assert.equal(m.code, 0, m.out);
  assert.equal(readFileSync(log, "utf8"), "run\nrun\n");
});

test("check runs setup and the fast check with {tests} filled in, for agents", () => {
  const sb = sandbox({ commands: { setup: "touch set-up", check: "mkdir -p .factory && echo {tests} > .factory/ran && test -f set-up" } });
  const id = ticketWithSpec(sb, "Add a line", SPEC);
  const { worktree } = build(sb, id, { "src/app.txt": "one\ntwo\nthree\nfour\n", "tests/test_app.txt": "test one\ntest four\n" });
  const ok = cli(sb, ["check", worktree]);
  assert.equal(ok.code, 0, ok.out);
  assert.equal(ok.json.ok, true);
  assert.equal(readFileSync(join(worktree, ".factory", "ran"), "utf8"), "tests/test_app.txt\n");
  const bad = sandbox({ commands: { check: "echo broken {tests}; exit 1" } });
  const id2 = ticketWithSpec(bad, "Add a line", SPEC);
  const b = build(bad, id2, { "src/app.txt": "one\ntwo\nthree\nfour\n", "tests/test_app.txt": "t\n" });
  const fail = cli(bad, ["check", b.worktree]);
  assert.equal(fail.code, 1, fail.out);
  assert.match(fail.json.detail, /broken tests\/test_app.txt/);
});

test("an agent's ticket needs steps, actual and expected, and no open ticket with the same title", () => {
  const sb = sandbox();
  const bare = cli(sb, ["add", "--source", "agent", "--type", "defect", "--title", "Cards show the same document twice", "--body", "looks wrong"]);
  assert.equal(bare.code, 1, bare.out);
  assert.match(bare.out, /Steps:.*Actual:.*Expected:/s);
  const body = "Steps: open project 12 in the dashboard\nActual: two links to plan_v3.pdf\nExpected: one link per file";
  const ok = cli(sb, ["add", "--source", "agent", "--type", "defect", "--title", "Cards show the same document twice", "--body", body]);
  assert.equal(ok.code, 0, ok.out);
  assert.equal(ok.out.trim(), "T-001");
  const again = cli(sb, ["add", "--source", "agent", "--type", "defect", "--title", "  cards show the SAME document twice ", "--body", body]);
  assert.equal(again.code, 1, again.out);
  assert.match(again.out, /T-001 is open with the same title/);
  assert.equal(cli(sb, ["add", "--title", "Owner can file without evidence"]).code, 0);
});

test("an agent's ticket that is not a defect waits for the owner; a defect goes to the queue", () => {
  const sb = sandbox();
  const body = "Steps: open project 12\nActual: label 'many versions (3)'\nExpected: no label, one link per file";
  const change = cli(sb, ["add", "--source", "agent", "--type", "feature", "--title", "Drop the many-versions label", "--body", body]).out.trim();
  const bug = cli(sb, ["add", "--source", "agent", "--type", "defect", "--title", "A link opens the wrong file", "--body", body]).out.trim();
  const mine = cli(sb, ["add", "--type", "feature", "--title", "Owner's own change"]).out.trim();
  const status = (id) => readFileSync(join(sb.work, "factory", "tickets", `${id}.md`), "utf8").match(/^status: (.+)$/m)[1];
  assert.equal(status(change), "needs-human");
  assert.equal(status(bug), "ready");
  assert.equal(status(mine), "ready");
  assert.match(cli(sb, ["show", change]).out, /filed by an agent/);
  assert.equal(cli(sb, ["answer", change, "yes, build it"]).code, 0);
  assert.equal(status(change), "ready");
});

test("spec-check --agent records the spec station and parks a spec that needs the owner", () => {
  const sb = sandbox();
  const id = cli(sb, ["add", "--title", "Needs a choice"]).out.trim();
  write(sb.work, `factory/specs/${id}.md`, `---\nid: ${id}\nfiles:\n  - src/app.txt\nline_budget: 5\n---\n\n## Acceptance criteria\n1. Works (source: ticket) (check: unit test)\n\n## Needs human\nyes, keep the old page or drop it?\n`);
  const r = cli(sb, ["spec-check", id, "--agent", "a123"]);
  assert.equal(r.json.needsHuman, true, r.out);
  const ticket = readFileSync(join(sb.work, `factory/tickets/${id}.md`), "utf8");
  assert.match(ticket, /status: needs-human/);
  const events = JSON.parse(readFileSync(join(sb.work, `factory/runs/${id}.json`), "utf8")).events;
  assert.deepEqual(events.find((e) => e.stage === "spec").agent, "a123");
  assert.match(events.find((e) => e.stage === "needs-human").note, /keep the old page or drop it\?/);

  const ok = ticketWithSpec(sb, "Plain", SPEC);
  cli(sb, ["set", ok, "ready"]);
  assert.equal(cli(sb, ["spec-check", ok, "--agent", "a456"]).code, 0);
  assert.match(readFileSync(join(sb.work, `factory/tickets/${ok}.md`), "utf8"), /status: ready/);
});

test("escalation-check --park records the escalation and parks the ticket; without it nothing changes", () => {
  const sb = sandbox({ alwaysEscalate: [".github/"] });
  const id = ticketWithSpec(sb, "Touches CI", SPEC);
  const { branch } = build(sb, id, { ".github/workflows/ci.yml": "a\n", "src/app.txt": "one\ntwo\nthree\nfour\n" });
  cli(sb, ["escalation-check", id, branch]);
  assert.match(readFileSync(join(sb.work, `factory/tickets/${id}.md`), "utf8"), /status: specced/);
  const r = cli(sb, ["escalation-check", id, branch, "--park"]);
  assert.equal(r.json.mustEscalate, true, r.out);
  assert.match(readFileSync(join(sb.work, `factory/tickets/${id}.md`), "utf8"), /status: needs-human/);
  const events = JSON.parse(readFileSync(join(sb.work, `factory/runs/${id}.json`), "utf8")).events;
  assert.equal(events.find((e) => e.stage === "approve").decision, "ESCALATE");
});

test("merge never records a rule of the spec as a decision, also from an old spec with Choices", () => {
  const sb = sandbox();
  const id = ticketWithSpec(sb, "With choices", SPEC);
  const spec = join(sb.work, `factory/specs/${id}.md`);
  writeFileSync(spec, `${readFileSync(spec, "utf8")}\n## Choices\n- An empty list shows a dash.\n`);
  cli(sb, ["commit-ledger", "choices"]);
  const { branch } = build(sb, id, { "src/app.txt": "one\ntwo\nthree\nfour\n" });
  cli(sb, ["set", id, "approved"]);
  assert.equal(cli(sb, ["merge", id, branch]).code, 0);
  const file = join(sb.work, "factory/decisions.md");
  assert.doesNotMatch(existsSync(file) ? readFileSync(file, "utf8") : "", /shows a dash/);
  assert.equal(git(sb.work, "status", "--porcelain"), "");
});

test("overlap: tickets that share only documents build together; protected documents and skill texts still defer", () => {
  const sb = sandbox({ flowDocs: ["guide/book.md"], alwaysEscalate: ["SETUP.md"], systemSpec: "docs/system-spec.md" });
  const make = (title, files) => ticketWithSpec(sb, title, `files:\n${files.map((f) => `  - ${f}`).join("\n")}\nline_budget: 5`);
  const shared = ["README.md", "docs/modules.md", "guide/book.md", "tests/TEST_PLAN.md"];
  const a = make("A", ["src/a.txt", ...shared, "SETUP.md"]);
  const b = make("B", ["src/b.txt", ...shared, "skills/x/SKILL.md", "docs/system-spec.md", "CLAUDE.md"]);
  assert.deepEqual(cli(sb, ["overlap", a, b]).json.parallel, [a, b]);
  for (const file of ["SETUP.md", "skills/x/SKILL.md", "docs/system-spec.md", "CLAUDE.md"]) {
    const c = make(`C ${file}`, ["src/c.txt", file]);
    const other = file === "SETUP.md" ? a : b;
    assert.deepEqual(cli(sb, ["overlap", other, c]).json.deferred.map((x) => x.id), [c], file);
  }
});

// A ticket whose only conflict with the default branch is in README.md. The
// default branch also changed code (src/theirs.txt), which merges by itself.
function docsConflict(config) {
  const sb = sandbox(config);
  const built = approvedBuild(sb, { "README.md": "mine\n", "src/app.txt": "one\ntwo\nthree\nfour\n" });
  moveMain(sb, { "README.md": "theirs\n", "src/theirs.txt": "theirs\n" });
  const r = cli(sb, ["merge", built.id, built.branch]);
  assert.equal(r.code, 6, r.out);
  assert.equal(r.json.result, "docs-conflict");
  assert.deepEqual(r.json.files, ["README.md"]);
  assert.match(readFileSync(join(r.json.worktree, "README.md"), "utf8"), /<<<<<<<[\s\S]*mine[\s\S]*theirs/);
  assert.match(readFileSync(join(sb.work, `factory/tickets/${built.id}.md`), "utf8"), /status: approved/);
  return { sb, ...built, tree: r.json.worktree };
}

test("merge: a conflict only in documents is exit code 6; after the texts are joined the second merge checks and merges", () => {
  const { sb, id, branch, tree } = docsConflict({ commands: { check: "exit 1", full: "echo run >> ../full-runs" } });
  assert.equal(existsSync(join(tree, "..", "full-runs")), false);
  write(tree, "README.md", "theirs\nmine\n");
  const r = cli(sb, ["merge", id, branch]);
  assert.equal(r.code, 0, r.out);
  assert.equal(git(sb.bare, "show", "main:README.md"), "theirs\nmine");
  assert.match(git(sb.bare, "show", "main:src/app.txt"), /four/);
  assert.equal(git(sb.bare, "show", "main:src/theirs.txt"), "theirs");
  assert.equal(readFileSync(join(tree, "..", "full-runs"), "utf8"), "run\n");
});

test("merge: joined documents still go through the check, and a failure is exit code 4", () => {
  const { sb, id, branch, tree } = docsConflict();
  write(tree, "README.md", "theirs\nmine\n");
  moveMain(sb, { FAIL: "the two changes do not work together\n" });
  assert.equal(cli(sb, ["merge", id, branch]).code, 4);
  assert.equal(git(sb.bare, "show", "main:README.md"), "theirs");
});

test("merge: after a documents conflict, changed code or conflict marks left in the text are exit code 3", () => {
  for (const spoil of [
    (tree) => write(tree, "README.md", readFileSync(join(tree, "README.md"), "utf8")),
    (tree) => (write(tree, "README.md", "theirs\nmine\n"), write(tree, "src/app.txt", "sneaked in\n")),
    (tree) => (write(tree, "README.md", "theirs\nmine\n"), write(tree, "src/app.txt", "sneaked in\n"), git(tree, "commit", "--quiet", "-a", "-m", "by the agent")),
  ]) {
    const { sb, id, branch, tree } = docsConflict();
    const head = git(tree, "rev-parse", "HEAD");
    spoil(tree);
    const r = cli(sb, ["merge", id, branch]);
    assert.equal(r.code, 3, r.out);
    assert.equal(git(sb.bare, "show", "main:README.md"), "theirs");
    assert.equal(git(tree, "rev-parse", "HEAD"), head);
    assert.equal(git(tree, "status", "--porcelain"), "");
  }
});

test("merge: a conflict in a document and in code, or a deleted document, is exit code 3", () => {
  const sb = sandbox();
  const both = approvedBuild(sb, { "README.md": "mine\n", "src/app.txt": "mine\n" });
  moveMain(sb, { "README.md": "theirs\n", "src/app.txt": "theirs\n" });
  assert.equal(cli(sb, ["merge", both.id, both.branch]).code, 3);

  const sb2 = sandbox();
  moveMain(sb2, { "README.md": "old\n" });
  git(sb2.work, "pull", "--quiet", "origin", "main");
  const gone = approvedBuild(sb2, { "README.md": "mine\n" });
  const other = join(sb2.dir, "deleter");
  git(sb2.dir, "clone", "--quiet", sb2.bare, other);
  git(other, "rm", "--quiet", "README.md");
  git(other, "-c", "user.name=o", "-c", "user.email=o@example.com", "commit", "--quiet", "-m", "delete");
  git(other, "push", "--quiet", "origin", "main");
  assert.equal(cli(sb2, ["merge", gone.id, gone.branch]).code, 3);
});

// ---------- records of the owner: later ----------

test("later records a problem that no run can take, and the board shows it", () => {
  const sb = sandbox();
  const id = cli(sb, ["later", "--title", "A meeting date has no hour", "--body", "sometimes, on the project page"]).out.trim();
  assert.equal(id, "L-001");
  assert.equal(cli(sb, ["later", "--title", "Print button"]).out.trim(), "L-002");
  assert.deepEqual(cli(sb, ["next", "9"]).json, []);
  assert.match(cli(sb, ["board"]).out, /LATER \(2\)\n  L-001  A meeting date has no hour\n  L-002  Print button/);
  assert.match(cli(sb, ["show", id]).out, /sometimes, on the project page/);
  for (const args of [["next", id], ["set", id, "ready"], ["set", id, "building"], ["answer", id, "yes"], ["spec-check", id], ["merge", id, "x"]]) {
    const r = cli(sb, args);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.out, /only a record.*factory:add L-001.*factory:bugfix L-001/, args.join(" "));
  }
  cli(sb, ["close"]);
  assert.match(git(sb.bare, "show", "main:factory/later/L-001.md"), /status: later/);
});

test("a record becomes a ticket one time, and the two name each other", () => {
  const sb = sandbox();
  cli(sb, ["later", "--title", "A meeting date has no hour", "--body", "sometimes, on the project page"]);
  cli(sb, ["later", "--title", "Print button"]);
  assert.equal(cli(sb, ["add", "--from", "L-001"]).out.trim(), "T-001");
  const ticket = cli(sb, ["show", "T-001"]).out;
  assert.match(ticket, /title: A meeting date has no hour\nstatus: ready/);
  assert.match(ticket, /## Request\n\nA meeting date has no hour\n\n## Recorded as L-001[\s\S]*sometimes, on the project page/);
  assert.match(cli(sb, ["add", "--from", "L-001"]).out, /L-001 is closed: T-001/);
  // After an analysis: a new title and body, and the owner's words stay.
  assert.equal(cli(sb, ["add", "--from", "L-002", "--title", "No way to print", "--body", "## Root cause\nno button"]).out.trim(), "T-002");
  assert.match(cli(sb, ["show", "T-002"]).out, /title: No way to print[\s\S]*## Root cause[\s\S]*L-002[\s\S]*Print button/);
  assert.match(cli(sb, ["add", "--from", "L-009"]).out, /unknown record L-009/);
  assert.match(cli(sb, ["board"]).out, /LATER, CLOSED \(2\)\n  L-001 -> T-001  A meeting date has no hour/);
  assert.equal(cli(sb, ["later", "--title", "Next"]).out.trim(), "L-003", "a closed record keeps its number");
});

test("a record can be rejected with a reason", () => {
  const sb = sandbox();
  cli(sb, ["later", "--title", "Print button"]);
  assert.equal(cli(sb, ["set", "L-001", "rejected", "nobody prints"]).code, 0);
  assert.match(cli(sb, ["show", "L-001"]).out, /status: rejected[\s\S]*nobody prints/);
  assert.match(cli(sb, ["board"]).out, /LATER, CLOSED \(1\)\n  L-001 -> rejected  Print button/);
  assert.match(cli(sb, ["add", "--from", "L-001"]).out, /L-001 is closed: rejected/);
});

test("check picks tests for a document by its full name, and for code by its name", () => {
  const sb = sandbox({ commands: { check: "mkdir -p .factory && echo {tests} > .factory/ran" } });
  write(sb.work, "tests/test_words.txt", "we read the design of the app\n");
  write(sb.work, "tests/test_prompt.txt", "opens prompts/read.md\n");
  write(sb.work, "tests/test_slots.txt", "import slots\n");
  git(sb.work, "add", "-A");
  git(sb.work, "commit", "--quiet", "-m", "tests");
  const id = ticketWithSpec(sb, "A prompt and a helper", SPEC);
  const { worktree } = build(sb, id, { "prompts/read.md": "Read it.\n", "docs/design.md": "x\n", "src/app.json": "{}\n", "src/slots.py": "x\n" });
  assert.equal(cli(sb, ["check", worktree]).code, 0);
  assert.equal(readFileSync(join(worktree, ".factory", "ran"), "utf8"), "tests/test_prompt.txt tests/test_slots.txt\n");
});

// Starts the CLI without waiting for it; the promise gives its exit code and output.
function start(sb, args, env = {}) {
  const child = spawn(process.execPath, ["--no-warnings", CLI, ...args], { cwd: sb.work, env: { ...sb.env, ...env } });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  return { child, done: new Promise((ok) => child.on("close", (code) => ok({ code, out }))) };
}
const until = async (ready) => {
  for (let i = 0; i < 400 && !ready(); i++) await new Promise((ok) => setTimeout(ok, 25));
  assert.ok(ready(), "did not happen in 10 seconds");
};
const lines = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : []);
const ONE = { "src/app.txt": "one\ntwo\nthree\nfour\n", "tests/test_app.txt": "test one\ntest four\n" };
const SLOW = "echo start >> \"$LOG\"; sleep 0.4; echo end >> \"$LOG\"";

test("the test runs of two projects on one computer go one after the other", async () => {
  const a = sandbox({ commands: { check: SLOW } });
  const b = sandbox({ commands: { check: SLOW } });
  const env = { LOG: join(a.dir, "log"), FACTORY_HOME: join(a.dir, "home") };
  const trees = [a, b, b].map((sb, i) => build(sb, `T-00${i + 1}`, { ...ONE, "src/n.txt": `${i}\n` }).worktree);
  const all = await Promise.all([a, b, b].map((sb, i) => start(sb, ["check", trees[i]], env).done));
  assert.deepEqual(all.map((r) => r.code), [0, 0, 0], JSON.stringify(all));
  assert.deepEqual(lines(env.LOG), ["start", "end", "start", "end", "start", "end"]);
  assert.match(all.map((r) => r.out).join(""), /waiting for the test queue/);
  assert.deepEqual(readdirSync(env.FACTORY_HOME), [], "nothing stays behind");
});

test("a run outside testQueue, a run started by a test, and a computer without a writable home do not wait", async () => {
  const sb = sandbox({ commands: { check: SLOW } });
  const env = { LOG: join(sb.dir, "log") };
  const holder = start(sb, ["check", build(sb, "T-001", ONE).worktree], { ...env, LOG: join(sb.dir, "other") });
  await until(() => lines(join(sb.dir, "other")).length === 1);
  const { worktree } = build(sb, "T-002", { ...ONE, "src/n.txt": "2\n" });
  assert.doesNotMatch(cli(sb, ["check", worktree], { env: { ...env, FACTORY_IN_TEST_QUEUE: "1" } }).out, /waiting/);
  await holder.done;

  write(sb.dir, "file", "not a folder");
  write(worktree, "src/n.txt", "3\n");
  assert.equal(cli(sb, ["check", worktree], { env: { ...env, FACTORY_HOME: join(sb.dir, "file") } }).code, 0);

  const free = sandbox({ testQueue: ["full"], commands: { check: "ls \"$FACTORY_HOME\" 2>/dev/null; true" } });
  const r = cli(free, ["check", build(free, "T-001", ONE).worktree]);
  assert.equal(r.json.ok, true, r.out);
  assert.equal(existsSync(join(free.dir, "home")), false);
});

test("a session that was killed does not block the test queue", async () => {
  const sb = sandbox({ commands: { check: SLOW } });
  const env = { LOG: join(sb.dir, "log") };
  const dead = start(sb, ["check", build(sb, "T-001", ONE).worktree], env);
  await until(() => lines(env.LOG).length === 1);
  dead.child.kill("SIGKILL");
  await until(() => dead.child.signalCode);
  const { worktree } = build(sb, "T-002", { ...ONE, "src/n.txt": "2\n" });
  // Several waiters find the dead one at the same time; still only one goes in.
  const log = { LOG: join(sb.dir, "log2") };
  const others = [worktree, build(sb, "T-003", { ...ONE, "src/n.txt": "3\n" }).worktree, build(sb, "T-004", { ...ONE, "src/n.txt": "4\n" }).worktree];
  const all = await Promise.all(others.map((w) => start(sb, ["check", w], log).done));
  assert.deepEqual(all.map((r) => r.code), [0, 0, 0], JSON.stringify(all));
  assert.deepEqual(lines(log.LOG), ["start", "end", "start", "end", "start", "end"]);
});

// Two sessions of one project: each has its own checkout, on its own branch.
function twoSessions(config) {
  const sb = sandbox(config);
  const ids = [1, 2].map((n) => ticketWithSpec(sb, `Ticket ${n}`, `type: feature\nfiles:\n  - src/new${n}.txt\nline_budget: 5`));
  ids.forEach((id) => cli(sb, ["set", id, "approved"]));
  const branches = ids.map((id, i) => build(sb, id, { [`src/new${i + 1}.txt`]: "x\n" }).branch);
  cli(sb, ["commit-ledger", "approved"]);
  const other = join(sb.dir, "session-2");
  git(sb.work, "worktree", "add", "--quiet", "-b", "session-2", other);
  return { sb, ids, branches, sessions: [sb, { ...sb, work: other }] };
}

test("two sessions of one project merge one after the other, and the second checks with the first in it", async () => {
  const { sb, ids, branches, sessions } = twoSessions({ testQueue: [], commands: { full: `ls src >> "$LOG"; ${SLOW}` } });
  const env = { LOG: join(sb.dir, "log") };
  const runs = sessions.map((s, i) => start(s, ["merge", ids[i], branches[i]], env).done);
  const all = await Promise.all(runs);
  assert.deepEqual(all.map((r) => r.code), [0, 0], JSON.stringify(all));
  assert.match(all.map((r) => r.out).join(""), /waiting for the merge queue/);
  const log = lines(env.LOG);
  assert.deepEqual(log.filter((l) => /start|end/.test(l)), ["start", "end", "start", "end"]);
  const second = log.slice(log.indexOf("end") + 1);
  assert.ok(second.includes("new1.txt") && second.includes("new2.txt"), log.join(" "));
});

test("a merge that waits for its documents keeps its turn; the same ticket goes on, another one waits", async () => {
  const { sb, id, branch, tree } = docsConflict();
  const next = ticketWithSpec(sb, "Next", SPEC);
  const b = build(sb, next, { "src/next.txt": "x\n" });
  cli(sb, ["set", next, "approved"]);
  cli(sb, ["commit-ledger", "next"]);
  const other = join(sb.dir, "session-2");
  git(sb.work, "worktree", "add", "--quiet", "-b", "session-2", other);
  let ended = false;
  const waiting = start({ ...sb, work: other }, ["merge", next, b.branch]);
  waiting.done.then(() => (ended = true));
  await new Promise((ok) => setTimeout(ok, 800));
  assert.equal(ended, false, "the turn belongs to the first ticket");
  write(tree, "README.md", "theirs\nmine\n");
  const r = cli(sb, ["merge", id, branch]);
  assert.equal(r.code, 0, r.out);
  const w = await waiting.done;
  assert.equal(w.code, 0, w.out);
  assert.match(w.out, new RegExp(`waiting for the merge queue: ${id}`));
});
