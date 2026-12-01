// Run: node --test system/tests/
// ACode's pipeline (desktop/apps/acode/pipeline.js) against a stand-in for the file API.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const createPipeline = require("../desktop/apps/acode/pipeline.js");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "acode-pipeline-test-"));
const real = virtualPath => path.join(home, ...virtualPath.replace(/^\/home\/?/, "").split("/").filter(Boolean));
const json = (status, body) => ({ ok: status < 400, status, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });

// The few /api/system/files routes the pipeline uses, on a temp folder.
async function fakeFetch(url, options = {}) {
  const u = new URL(url, "http://x");
  const body = options.body && typeof options.body === "string" ? JSON.parse(options.body) : null;
  try {
    switch (u.pathname) {
      case "/api/system/files": {
        const dir = real(u.searchParams.get("path"));
        if (!fs.existsSync(dir)) return json(404, { success: false, error: "Directory not found" });
        return json(200, { success: true, contents: fs.readdirSync(dir, { withFileTypes: true }).map(e => ({ name: e.name, type: e.isDirectory() ? "folder" : "file", bytes: e.isDirectory() ? -1 : fs.statSync(path.join(dir, e.name)).size, mtime: 1 })) });
      }
      case "/api/system/files/content":
        if (options.method === "POST") {
          const file = path.join(real(body.path), body.name);
          if (body.createOnly && fs.existsSync(file)) return json(409, { success: false, error: "exists" });
          fs.writeFileSync(file, body.content);
          return json(200, { success: true });
        }
        return json(200, { success: true, content: fs.readFileSync(path.join(real(u.searchParams.get("path")), u.searchParams.get("name")), "utf8") });
      case "/api/system/files/create-folder":
        fs.mkdirSync(path.join(real(body.path), body.name));
        return json(200, { success: true });
      case "/api/system/files/upload-raw":
        fs.writeFileSync(path.join(real(u.searchParams.get("path")), u.searchParams.get("name")), Buffer.from(options.body));
        return json(200, { success: true });
      default:
        return json(404, { success: false, error: `no route ${u.pathname}` });
    }
  } catch (error) {
    return json(500, { success: false, error: error.message });
  }
}

// Stands in for JSZip: remembers what went into the archive.
let zipped = null;
class FakeZip {
  constructor() { this.files = {}; zipped = this.files; }
  file(name, data) { this.files[name] = data; }
  async generateAsync() { return new Uint8Array([80, 75, 5, 6]); }
}

const P = createPipeline({ fetch: fakeFetch, JSZip: FakeZip });
const lf = text => text.replace(/\r\n/g, "\n");

test("app-template-is-UpPc", () => {
  const upPc = path.join(__dirname, "..", "desktop", "home", "ACode", "UpPc");
  const files = P.TEMPLATES.app.files("UpPc");
  assert.deepEqual(Object.keys(files).sort(), ["app.js", "index.html", "style.css"]);
  for (const name of Object.keys(files)) assert.equal(lf(files[name]).trimEnd(), lf(fs.readFileSync(path.join(upPc, name), "utf8")).trimEnd(), name);
});

test("create-and-load-with-spaces", async () => {
  const created = await P.createProject("My App");
  assert.equal(created.root, "/home/ACode/My App");
  assert.ok(fs.existsSync(path.join(home, "ACode", "My App", "app.js")));
  await assert.rejects(P.createProject("my app"), /already exists/);
  await assert.rejects(P.createProject("../x"), /can't be a project name/);
  const loaded = await P.loadProject("My App");
  assert.deepEqual(Object.keys(loaded.files).sort(), ["app.js", "index.html", "style.css"]);
  assert.deepEqual((await P.listProjects()).map(p => p.name), ["My App"]);
  await assert.rejects(P.loadProject("nope"), /no project named 'nope'/);
});

test("binary-content-is-not-text", async () => {
  // Review I6: an unknown extension with binary content stays out of the editor and the text zip.
  fs.writeFileSync(path.join(home, "ACode", "My App", "model.glb"), Buffer.from([0x67, 0x6c, 0x54, 0x46, 0, 0, 1, 2]));
  const loaded = await P.loadProject("My App");
  assert.ok(loaded.binary.includes("model.glb"));
  assert.ok(!("model.glb" in loaded.files));
  fs.rmSync(path.join(home, "ACode", "My App", "model.glb"));
});

test("check-finds-problems", async () => {
  const project = { name: "c", root: "/home/ACode/c", binary: ["img/logo.png"], folders: ["img"], files: {
    "index.html": "<!doctype html>\n<html>\n<body>\n<div>\n<img src=\"img/logo.png\">\n<script src=\"missing.js\"></script>\n</body>\n</html>\n",
    "app.js": "let a = 1;\nlet b = ;\nconsole.log(a);\n",
    "style.css": "body { background: url(bg.png); }\n"
  } };
  const problems = await P.check(project);
  const find = (file, severity) => problems.filter(p => p.file === file && p.severity === severity);
  assert.equal(find("index.html", "error").length, 1);
  assert.equal(find("index.html", "error")[0].line, 6);
  assert.match(find("index.html", "error")[0].message, /missing\.js/);
  assert.equal(find("index.html", "warning").length, 1);
  assert.equal(find("index.html", "warning")[0].line, 4);
  assert.equal(find("app.js", "error")[0].line, 2);
  assert.equal(find("style.css", "warning").length, 1);
});

test("check-ignores-script-content-and-modules", async () => {
  const project = { name: "m", root: "/home/ACode/m", binary: [], folders: [], files: {
    "index.html": "<html><body><script>if (a < b && c > d) { document.write('<div>'); }</script><p>one<p>two</body></html>",
    "mod.js": "import x from './x.js';\nexport default x;\n"
  } };
  assert.deepEqual(await P.check(project), []);
});

test("locate-and-names", () => {
  assert.deepEqual(P.locate({ file: "http://127.0.0.1:1/acode-preview/My%20App/app.js", line: 3, col: 2 }), { project: "My App", file: "app.js", line: 3, col: 2 });
  assert.equal(P.locate({ file: "http://127.0.0.1:1/acode-preview/UpPc/", line: 1, col: 1 }).file, "index.html");
  assert.equal(P.appId("My App!"), "my-app");
  assert.equal(P.appTitle({ name: "x", files: { "index.html": "<title> Hi </title>" } }), "Hi");
  assert.deepEqual(P.resourceLine("a\n<img src=\"nope.png\">", { message: 'Failed to load img "nope.png"' }), { line: 2, col: 11 });
});

test("build-skips-ide-state", async () => {
  const project = await P.loadProject("My App");
  await P.writeMeta(project, "run.json", "[]");
  const reloaded = await P.loadProject("My App");
  const result = await P.build(reloaded);
  assert.equal(result.ok, true);
  assert.equal(result.output, "/home/ACode/dist/My App.zip");
  assert.ok(!Object.keys(zipped).some(name => name.startsWith(".acode")));
  assert.ok(fs.existsSync(path.join(home, "ACode", "dist", "My App.zip")));
  assert.deepEqual(await P.listProjects().then(list => list.map(p => p.name)), ["My App"]);
});

test.after(() => fs.rmSync(home, { recursive: true, force: true }));
