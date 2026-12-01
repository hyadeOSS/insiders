// Git for ACode projects (/api/acode/git/*). It runs the system's git on one project folder
// in ~/ACode, never anywhere else:
//  - project names are checked, then resolved with server.js's resolveVirtualPath;
//  - git never looks above the project (GIT_CEILING_DIRECTORIES), so a project that is not
//    a repo is reported as such, even when ~/ACode sits inside another checkout;
//  - only the subcommands built by gitArgs() run, through execFile (no shell), with every
//    argument checked;
//  - the project's .git is writable through the file API, so nothing in it may run code on
//    this computer: hooks point to an empty folder, fsmonitor is off, sshCommand is plain
//    ssh, and the ext:: transport is refused.
// fetch, pull and push use this computer's git credentials: server.js keeps them to admins.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

// A fresh private folder (mkdtemp: unique name, only this OS user can write it), so nobody can
// put a hook there first.
const NO_HOOKS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hyadeos-acode-nohooks-"));
const SAFETY = ["-c", `core.hooksPath=${NO_HOOKS_DIR}`, "-c", "core.fsmonitor=false", "-c", "core.sshCommand=ssh", "-c", "protocol.ext.allow=never", "-c", "protocol.fd.allow=never"];
// The only settings a project's own .git/config may hold. Anything else (filter drivers,
// gpg.program, include.path, credential helpers, core.worktree, uploadpack...) can make git run
// a program or leave the project, and the file API can write .git/config: such a repo is refused.
const SAFE_REPO_CONFIG = [
  /^core\.(repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase|precomposeunicode|autocrlf|eol|safecrlf|quotepath)$/,
  /^user\.(name|email)$/,
  /^remote\.[^\n]+\.(url|pushurl|fetch)$/,
  /^branch\.[^\n]+\.(remote|merge|rebase)$/,
  /^init\.defaultbranch$/, /^pull\.(ff|rebase)$/, /^push\.(default|autosetupremote)$/
];
const NETWORK = new Set(["fetch", "pull", "push"]);
const LOG_FORMAT = "%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1e";

function fail(code, message, extra) {
  return Object.assign(new Error(message || code), { code }, extra || {});
}
const badArgs = message => fail("BAD_ARGS", message);

function validProjectName(name) {
  return typeof name === "string" && /^[^/\\\0]+$/.test(name) && name.trim() === name &&
    name !== "." && name !== ".." && name !== "dist";
}

// The real folder of ~/ACode/<name>, or null if the name is bad or the folder is missing.
function projectDir(resolve, name) {
  if (!validProjectName(name)) return null;
  const resolved = resolve(`/home/ACode/${name}`);
  if (!resolved || resolved.isReadOnly || !resolved.realPath) return null;
  try { if (!fs.statSync(resolved.realPath).isDirectory()) return null; } catch (e) { return null; }
  return resolved.realPath;
}

// A path inside the project, as git wants it (forward slashes, relative).
function checkFile(file) {
  if (typeof file !== "string" || !file || file.length > 1024 || file.includes("\0")) throw badArgs("bad file");
  const normal = path.posix.normalize(file.replace(/\\/g, "/"));
  if (normal.startsWith("/") || /^[a-z]:/i.test(normal) || normal === ".." || normal.startsWith("../") || normal === ".") throw badArgs("file outside the project");
  if (normal === ".git" || normal.startsWith(".git/")) throw badArgs("file inside .git");
  return normal;
}
function checkFiles(files) {
  if (!Array.isArray(files) || !files.length || files.length > 5000) throw badArgs("no files");
  return files.map(checkFile);
}
// The same rules as git check-ref-format --branch, for the names people actually type.
function checkBranch(name) {
  if (typeof name !== "string" || !name || name.length > 200) throw badArgs("bad branch");
  if (!/^[A-Za-z0-9._\/+-]+$/.test(name) || name.startsWith("-") || name.startsWith("/") || name.endsWith("/") ||
      name.endsWith(".") || name.endsWith(".lock") || name.includes("..") || name.includes("//") ||
      name.split("/").some(part => !part || part.startsWith("."))) throw badArgs("bad branch");
  return name;
}
function checkLine(value, max) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\r\n\0]/.test(value)) throw badArgs("bad value");
  return value.trim();
}

// The argument list for one operation, safety options first.
function gitArgs(sub, opts = {}) {
  let args;
  switch (sub) {
    case "status": args = ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"]; break;
    case "has-head": args = ["rev-parse", "--verify", "-q", "HEAD"]; break;
    case "show-head": args = ["show", `HEAD:${checkFile(opts.file)}`]; break;
    case "stage": args = ["add", "--", ...checkFiles(opts.files)]; break;
    case "unstage": args = ["restore", "--staged", "--", ...checkFiles(opts.files)]; break;
    case "unstage-initial": args = ["rm", "--cached", "-r", "-q", "--", ...checkFiles(opts.files)]; break;
    case "commit": {
      if (typeof opts.message !== "string" || !opts.message.trim() || opts.message.length > 20000 || opts.message.includes("\0")) throw badArgs("empty message");
      args = ["commit", "-m", opts.message];
      if (opts.amend === true) args.push("--amend");
      break;
    }
    case "branches": args = ["branch", "--all", "--format=%(HEAD)%09%(refname)"]; break;
    case "checkout": args = opts.track ? ["switch", "--track", checkBranch(opts.branch)] : ["switch", checkBranch(opts.branch)]; break;
    case "branch-create": args = opts.checkout === false ? ["branch", checkBranch(opts.name)] : ["switch", "-c", checkBranch(opts.name)]; break;
    case "log": {
      const skip = Number.isInteger(opts.skip) && opts.skip >= 0 ? opts.skip : 0;
      const limit = Number.isInteger(opts.limit) && opts.limit > 0 && opts.limit <= 200 ? opts.limit : 50;
      args = ["log", `--skip=${skip}`, `-n${limit}`, `--format=${LOG_FORMAT}`];
      break;
    }
    case "fetch": args = ["fetch", "--prune"]; break;
    case "pull": args = ["pull", "--ff-only"]; break;
    case "push": args = opts.setUpstream ? ["push", "-u", "origin", checkBranch(opts.branch)] : ["push"]; break;
    case "init": args = ["init", "-q", "-b", "main"]; break;
    case "config-name": args = ["config", "user.name", checkLine(opts.name, 200)]; break;
    case "config-email": {
      const email = checkLine(opts.email, 254);
      if (!/^[^\s@<>]+@[^\s@<>]+$/.test(email)) throw badArgs("bad email");
      args = ["config", "user.email", email];
      break;
    }
    case "config-identity": checkLine(opts.name, 200); return gitArgs("config-email", opts) && gitArgs("config-name", opts);
    default: throw badArgs(`unknown git operation '${sub}'`);
  }
  return [...SAFETY, ...args];
}

function run(dir, args, { timeout = 15000, allowFail = false } = {}) {

  const env = {
    ...process.env,
    GIT_CEILING_DIRECTORIES: path.dirname(dir),
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    LANG: "C", LC_ALL: "C"
  };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_CONFIG", "GIT_CONFIG_PARAMETERS", "GIT_EXEC_PATH"]) delete env[key];
  // safe.directory: the folder belongs to this hyadeOS user, whatever the OS thinks of its owner.
  const full = ["-c", `safe.directory=${dir.replace(/\\/g, "/")}`, ...args];
  return new Promise((resolve, reject) => {
    execFile("git", full, { cwd: dir, env, timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (!error) return resolve({ stdout, stderr, ok: true });
      if (error.code === "ENOENT") return reject(fail("GIT_MISSING", "git is not installed"));
      if (allowFail) return resolve({ stdout, stderr, ok: false });
      const output = `${stderr || ""}${stdout || ""}`.trim() || error.message;
      if (/Please tell me who you are|empty ident name|unable to auto-detect email/i.test(output)) return reject(fail("NO_AUTHOR", "no git author", { output }));
      reject(fail("GIT_FAILED", "git failed", { output }));
    });
  });
}

function parseStatus(raw) {
  const result = { branch: null, upstream: null, ahead: 0, behind: 0, files: [] };
  const parts = String(raw || "").split("\0");
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    if (!line) continue;
    if (line.startsWith("# branch.head ")) { const b = line.slice(14); result.branch = b === "(detached)" ? null : b; continue; }
    if (line.startsWith("# branch.upstream ")) { result.upstream = line.slice(18); continue; }
    if (line.startsWith("# branch.ab ")) { const m = line.match(/\+(\d+) -(\d+)/); if (m) { result.ahead = +m[1]; result.behind = +m[2]; } continue; }
    if (line.startsWith("#")) continue;
    const kind = line[0];
    if (kind === "?" || kind === "!") {
      result.files.push({ path: line.slice(2), index: kind, worktree: kind, staged: false, untracked: kind === "?", ignored: kind === "!" });
      continue;
    }
    const fields = line.split(" ");
    const xy = fields[1] || "..";
    if (kind === "1") {
      result.files.push({ path: fields.slice(8).join(" "), index: xy[0], worktree: xy[1], staged: xy[0] !== "." });
    } else if (kind === "2") {
      result.files.push({ path: fields.slice(9).join(" "), from: parts[++i], index: xy[0], worktree: xy[1], staged: xy[0] !== "." });
    } else if (kind === "u") {
      result.files.push({ path: fields.slice(10).join(" "), index: xy[0], worktree: xy[1], staged: false, conflict: true });
    }
  }
  return result;
}

function parseLog(raw) {
  return String(raw || "").split("\x1e").map(entry => entry.replace(/^\s+/, "")).filter(Boolean).map(entry => {
    const [hash, short, author, date, subject] = entry.split("\x1f");
    return { hash, short, author, date, subject: subject || "" };
  });
}

const isRepo = dir => fs.existsSync(path.join(dir, ".git"));

// Before every git call on a repo: .git is a real folder of this project, and its config holds
// nothing that runs programs (see SAFE_REPO_CONFIG).
async function checkRepo(dir) {
  const gitDir = path.join(dir, ".git");
  const stat = fs.lstatSync(gitDir);
  if (!stat.isDirectory()) throw fail("UNSAFE_CONFIG", ".git is not a folder of this project");
  for (const name of ["commondir", "config.worktree"]) {
    if (fs.existsSync(path.join(gitDir, name))) throw fail("UNSAFE_CONFIG", `.git/${name} is not allowed`);
  }
  const config = path.join(gitDir, "config");
  if (!fs.existsSync(config)) return;
  if (!fs.lstatSync(config).isFile()) throw fail("UNSAFE_CONFIG", ".git/config is not a file");
  // Read with --file, so only this file is parsed (an include in it is listed, not followed).
  const { stdout } = await run(dir, ["config", "--file", config, "--list", "-z", "--name-only"], { noCheck: true });
  const bad = stdout.split("\0").filter(Boolean).map(key => key.toLowerCase()).filter(key => !SAFE_REPO_CONFIG.some(re => re.test(key)));
  if (bad.length) throw fail("UNSAFE_CONFIG", `this repository's .git/config has settings ACode won't run git with: ${bad.slice(0, 5).join(", ")}`);
}

// One git operation on one project: what each /api/acode/git/<op> route does.
async function operate(resolve, op, body = {}) {
  const dir = projectDir(resolve, body.project);
  if (!dir) throw fail("BAD_PROJECT", "no such project");
  if (op === "init") {
    if (isRepo(dir)) return {};
    await run(dir, gitArgs("init"));
    return {};
  }
  if (!isRepo(dir)) {
    if (op === "status") return { repo: false };
    throw fail("NOT_A_REPO", "not a git repository");
  }
  await checkRepo(dir);
  const timeout = NETWORK.has(op) ? 60000 : 15000;
  switch (op) {
    case "status": {
      const { stdout } = await run(dir, gitArgs("status"));
      return { repo: true, status: parseStatus(stdout) };
    }
    case "diff": {
      const file = checkFile(body.file);
      const shown = await run(dir, gitArgs("show-head", { file }), { allowFail: true });
      // The working copy: a plain file of the project only (no symlink out of it), at most 2 MB.
      let work = null;
      try {
        const full = path.join(dir, file);
        const stat = fs.lstatSync(full);
        if (stat.isFile() && stat.size <= 2 * 1024 * 1024) work = fs.readFileSync(full, "utf8");
      } catch (e) {}
      return { head: shown.ok ? shown.stdout : null, work };
    }
    case "stage": await run(dir, gitArgs("stage", body)); return {};
    case "unstage": {
      const head = await run(dir, gitArgs("has-head"), { allowFail: true });
      await run(dir, gitArgs(head.ok ? "unstage" : "unstage-initial", body));
      return {};
    }
    case "commit": {
      await run(dir, gitArgs("commit", body));
      const { stdout } = await run(dir, gitArgs("has-head"));
      return { hash: stdout.trim() };
    }
    case "branches": {
      const { stdout } = await run(dir, gitArgs("branches"), { allowFail: true });
      const result = { current: null, local: [], remote: [] };
      for (const line of stdout.split("\n")) {
        const [head, ref] = line.split("\t");
        if (!ref) continue;
        if (ref.startsWith("refs/heads/")) {
          const name = ref.slice(11);
          result.local.push(name);
          if (head === "*") result.current = name;
        } else if (ref.startsWith("refs/remotes/") && !ref.endsWith("/HEAD")) {
          result.remote.push(ref.slice(13));
        }
      }
      if (!result.current) {
        const status = parseStatus((await run(dir, gitArgs("status"))).stdout);
        result.current = status.branch;
      }
      return result;
    }
    case "checkout": await run(dir, gitArgs("checkout", body)); return {};
    case "branch-create": await run(dir, gitArgs("branch-create", body)); return {};
    case "log": {
      const head = await run(dir, gitArgs("has-head"), { allowFail: true });
      if (!head.ok) return { entries: [] };
      const { stdout } = await run(dir, gitArgs("log", body));
      return { entries: parseLog(stdout) };
    }
    case "fetch":
    case "pull": {
      const { stdout, stderr } = await run(dir, gitArgs(op), { timeout });
      return { output: `${stderr}${stdout}`.trim() };
    }
    case "push": {
      const status = parseStatus((await run(dir, gitArgs("status"))).stdout);
      const opts = status.upstream ? {} : { setUpstream: true, branch: status.branch };
      const { stdout, stderr } = await run(dir, gitArgs("push", opts), { timeout });
      return { output: `${stderr}${stdout}`.trim() };
    }
    case "config-identity": {
      gitArgs("config-identity", body);
      await run(dir, gitArgs("config-name", body));
      await run(dir, gitArgs("config-email", body));
      return {};
    }
    default: throw badArgs(`unknown git operation '${op}'`);
  }
}

const OPERATIONS = ["status", "diff", "stage", "unstage", "commit", "branches", "checkout", "branch-create", "log", "fetch", "pull", "push", "init", "config-identity"];

function registerAcodeGitRoutes(app, { requireAuth, resolveVirtualPath }) {
  for (const op of OPERATIONS) {
    app.post(`/api/acode/git/${op}`, requireAuth, async (req, res) => {
      try {
        res.json({ success: true, ...(await operate(resolveVirtualPath, op, req.body || {})) });
      } catch (error) {
        const known = ["BAD_ARGS", "BAD_PROJECT", "NOT_A_REPO", "GIT_MISSING", "NO_AUTHOR", "GIT_FAILED", "UNSAFE_CONFIG"].includes(error.code);
        res.status(known ? (error.code === "GIT_FAILED" || error.code === "NO_AUTHOR" ? 409 : 400) : 500)
          .json({ success: false, code: known ? error.code : "GIT_FAILED", error: error.message, output: error.output || "" });
      }
    });
  }
}

module.exports = { NO_HOOKS_DIR, projectDir, gitArgs, parseStatus, parseLog, operate, registerAcodeGitRoutes, OPERATIONS };
