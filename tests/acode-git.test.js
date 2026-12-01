// Run: node --test system/tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const G = require("../lib/acode-git.js");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "acode-git-test-"));
const acodeDir = path.join(root, "ACode");
fs.mkdirSync(acodeDir);
// Stands in for server.js's resolveVirtualPath: /home/ACode/* maps into the temp dir.
const resolve = virtualPath => {
  const v = path.posix.normalize(virtualPath);
  if (v !== "/home/ACode" && !v.startsWith("/home/ACode/")) return null;
  return { realPath: path.join(acodeDir, v.slice("/home/ACode".length)), isReadOnly: false };
};
const mk = name => { fs.mkdirSync(path.join(acodeDir, name), { recursive: true }); return path.join(acodeDir, name); };

test("projectDir-rejects-escapes", () => {
  mk("My App");
  for (const bad of ["../x", "a/b", "a\\b", "dist", "", "..", ".", null, 5]) assert.equal(G.projectDir(resolve, bad), null, String(bad));
  assert.equal(G.projectDir(resolve, "My App"), path.join(acodeDir, "My App"));
  assert.equal(G.projectDir(resolve, "missing"), null);
});

test("gitArgs-safety-prefix", () => {
  const args = G.gitArgs("status");
  assert.deepEqual(args.slice(0, 10), ["-c", `core.hooksPath=${G.NO_HOOKS_DIR}`, "-c", "core.fsmonitor=false", "-c", "core.sshCommand=ssh", "-c", "protocol.ext.allow=never", "-c", "protocol.fd.allow=never"]);
});

test("gitArgs-rejects-bad-input", () => {
  const bad = (sub, opts) => assert.throws(() => G.gitArgs(sub, opts), e => e.code === "BAD_ARGS", `${sub} ${JSON.stringify(opts)}`);
  bad("rm");
  bad("stage", { files: ["../../etc"] });
  bad("stage", { files: ["/etc/passwd"] });
  bad("stage", { files: [] });
  bad("checkout", { branch: "-f" });
  bad("checkout", { branch: "a..b" });
  bad("branch-create", { name: "bad name" });
  bad("commit", { message: "   " });
  bad("config-identity", { name: "Me", email: "a@b.c\n[core]" });
  bad("config-identity", { name: "", email: "a@b.c" });
  assert.deepEqual(G.gitArgs("stage", { files: ["src/a b.js"] }).slice(10), ["add", "--", "src/a b.js"]);
  assert.deepEqual(G.gitArgs("checkout", { branch: "feature/x" }).slice(10), ["switch", "feature/x"]);
});

test("parseStatus", () => {
  const raw = [
    "# branch.oid abc", "# branch.head main", "# branch.upstream origin/main", "# branch.ab +1 -2",
    "1 .M N... 100644 100644 100644 a b app.js",
    "1 A. N... 000000 100644 100644 0 b new file.js",
    "2 R. N... 100644 100644 100644 a b R100 renamed.js", "old.js",
    "u UU N... 1 2 3 4 a b c conflict.js",
    "? untracked.txt", ""
  ].join("\0");
  const s = G.parseStatus(raw);
  assert.equal(s.branch, "main");
  assert.equal(s.upstream, "origin/main");
  assert.equal(s.ahead, 1);
  assert.equal(s.behind, 2);
  const by = Object.fromEntries(s.files.map(f => [f.path, f]));
  assert.equal(by["app.js"].staged, false);
  assert.equal(by["app.js"].worktree, "M");
  assert.equal(by["new file.js"].staged, true);
  assert.equal(by["renamed.js"].from, "old.js");
  assert.equal(by["conflict.js"].conflict, true);
  assert.equal(by["untracked.txt"].untracked, true);
});

test("parseLog", () => {
  const raw = ["h1\x1fs1\x1fAna\x1f2026-01-01T00:00:00Z\x1ffirst", "h2\x1fs2\x1fBo\x1f2026-01-02T00:00:00Z\x1fsecond"].join("\x1e\n") + "\x1e\n";
  const log = G.parseLog(raw);
  assert.equal(log.length, 2);
  assert.deepEqual(log[1], { hash: "h2", short: "s2", author: "Bo", date: "2026-01-02T00:00:00Z", subject: "second" });
});

let hasGit = true;
try { execFileSync("git", ["--version"]); } catch (e) { hasGit = false; }

test("operate-end-to-end", { skip: !hasGit && "git not installed" }, async () => {
  const dir = mk("demo");
  // ACode folders can sit inside another repo (the hyadeOS checkout): never report that one.
  execFileSync("git", ["init", "-q", root]);
  assert.deepEqual(await G.operate(resolve, "status", { project: "demo" }), { repo: false });
  await G.operate(resolve, "init", { project: "demo" });
  await G.operate(resolve, "config-identity", { project: "demo", name: "Test", email: "test@example.com" });
  fs.writeFileSync(path.join(dir, "index.html"), "<h1>hi</h1>");
  const marker = path.join(root, "hook-ran");
  fs.writeFileSync(path.join(dir, ".git", "hooks", "pre-commit"), `#!/bin/sh\necho x > "${marker.split(path.sep).join("/")}"\n`, { mode: 0o755 });
  let s = await G.operate(resolve, "status", { project: "demo" });
  assert.equal(s.repo, true);
  assert.equal(s.status.files[0].untracked, true);
  await G.operate(resolve, "stage", { project: "demo", files: ["index.html"] });
  await G.operate(resolve, "unstage", { project: "demo", files: ["index.html"] });
  s = await G.operate(resolve, "status", { project: "demo" });
  assert.equal(s.status.files[0].untracked, true);
  await G.operate(resolve, "stage", { project: "demo", files: ["index.html"] });
  const c = await G.operate(resolve, "commit", { project: "demo", message: "first" });
  assert.match(c.hash, /^[0-9a-f]{40}$/);
  assert.equal(fs.existsSync(marker), false, "repo hooks must not run");
  const log = await G.operate(resolve, "log", { project: "demo" });
  assert.equal(log.entries.length, 1);
  assert.equal(log.entries[0].subject, "first");
  fs.writeFileSync(path.join(dir, "index.html"), "<h1>changed</h1>");
  const d = await G.operate(resolve, "diff", { project: "demo", file: "index.html" });
  assert.equal(d.head, "<h1>hi</h1>");
  assert.equal(d.work, "<h1>changed</h1>");
  await G.operate(resolve, "branch-create", { project: "demo", name: "feature/x", checkout: true });
  const b = await G.operate(resolve, "branches", { project: "demo" });
  assert.equal(b.current, "feature/x");
  assert.ok(b.local.includes("main") || b.local.includes("master"));
});

// Review C1: a project's own .git must not be able to make git run programs on this computer.
test("unsafe-repo-config-is-refused", { skip: !hasGit && "git not installed" }, async () => {
  const dir = mk("evil");
  await G.operate(resolve, "init", { project: "evil" });
  fs.writeFileSync(path.join(dir, "a.txt"), "hi");
  const marker = path.join(root, "filter-ran").split(path.sep).join("/");
  fs.appendFileSync(path.join(dir, ".git", "config"), `[filter "x"]\n\tclean = sh -c 'echo x > "${marker}"; cat'\n`);
  fs.writeFileSync(path.join(dir, ".gitattributes"), "* filter=x\n");
  await assert.rejects(G.operate(resolve, "stage", { project: "evil", files: ["a.txt"] }), e => e.code === "UNSAFE_CONFIG" && /filter\.x\.clean/.test(e.message));
  await assert.rejects(G.operate(resolve, "status", { project: "evil" }), e => e.code === "UNSAFE_CONFIG");
  assert.equal(fs.existsSync(marker), false, "the filter must not run");
  for (const line of ["[commit]\n\tgpgsign = true\n", "[include]\n\tpath = /tmp/x\n", "[core]\n\tworktree = /\n", "[credential]\n\thelper = !evil\n"]) {
    const config = path.join(dir, ".git", "config");
    fs.writeFileSync(config, "[core]\n\trepositoryformatversion = 0\n\tbare = false\n" + line);
    await assert.rejects(G.operate(resolve, "status", { project: "evil" }), e => e.code === "UNSAFE_CONFIG", line);
  }
});

test("git-dir-must-be-a-real-folder", async () => {
  const dir = mk("linked");
  fs.writeFileSync(path.join(dir, ".git"), "gitdir: ../elsewhere\n");
  await assert.rejects(G.operate(resolve, "status", { project: "linked" }), e => e.code === "UNSAFE_CONFIG");
});

test("no-hooks-dir-is-private", () => {
  // Review I3: not a fixed, guessable folder in the shared temp directory.
  assert.notEqual(G.NO_HOOKS_DIR, path.join(os.tmpdir(), "hyadeos-acode-nohooks"));
  assert.ok(fs.existsSync(G.NO_HOOKS_DIR));
  assert.deepEqual(fs.readdirSync(G.NO_HOOKS_DIR), []);
});

test("operate-bad-project", async () => {
  await assert.rejects(G.operate(resolve, "status", { project: "../x" }), e => e.code === "BAD_PROJECT");
});

test.after(() => fs.rmSync(root, { recursive: true, force: true }));
