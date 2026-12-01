// Run: node --test system/tests/
// ACode's pure models: settings, run configurations, problems, breakpoints, search.
const test = require("node:test");
const assert = require("node:assert/strict");
const dir = "../desktop/apps/acode/ide/";
const SettingsModel = require(dir + "settings-model.js");
const RunConfigModel = require(dir + "runconfig-model.js");
const ProblemsStore = require(dir + "problems-store.js");
const BreakpointsModel = require(dir + "breakpoints-model.js");
const SearchModel = require(dir + "search-model.js");

// ---------------------------------------------------------------- settings
test("settings-defaults-and-clamps", () => {
  const d = SettingsModel.defaults();
  assert.deepEqual(SettingsModel.load(null), d);
  assert.equal(d.fontSize, 13);
  assert.equal(d.tabSize, 2);
  assert.equal(d.wordWrap, "off");
  assert.equal(d.minimap, true);
  assert.equal(d.keymap, "acode");
  assert.equal(SettingsModel.load('{"fontSize":99}').fontSize, 24);
  assert.equal(SettingsModel.load('{"fontSize":2}').fontSize, 10);
  assert.equal(SettingsModel.load('{"tabSize":"x"}').tabSize, 2);
  assert.equal(SettingsModel.load('{"keymap":"emacs"}').keymap, "acode");
  assert.equal(SettingsModel.load('{"accent":"red;"}').accent, d.accent);
  assert.deepEqual(SettingsModel.load("{"), d);
  assert.deepEqual(SettingsModel.load("[]"), d);
  const monaco = SettingsModel.toMonacoOptions(d);
  assert.equal(monaco.tabSize, 2);
  assert.equal(monaco.fontSize, 13);
  assert.deepEqual(monaco.minimap, { enabled: true });
});

// ---------------------------------------------------------------- run configurations
test("runconfig-load", () => {
  const files = { "index.html": "", "about.html": "" };
  assert.deepEqual(RunConfigModel.load(null, { "index.html": "" }), [{ name: "index.html", entry: "index.html", query: "" }]);
  assert.deepEqual(RunConfigModel.load('[{"name":"x","entry":"gone.html"}]', { "index.html": "" }), [{ name: "index.html", entry: "index.html", query: "" }]);
  assert.deepEqual(RunConfigModel.load("garbage", {}), []);
  const kept = RunConfigModel.load('[{"name":"About","entry":"about.html","query":"?a=1"}]', files);
  assert.deepEqual(kept, [{ name: "About", entry: "about.html", query: "?a=1" }]);
  assert.deepEqual(JSON.parse(RunConfigModel.serialize(kept)), kept);
});

// ---------------------------------------------------------------- problems
const p = (file, line, severity, message, col = 1) => ({ file, line, col, severity, message });
test("problems-store", () => {
  const store = ProblemsStore.create();
  let fired = 0;
  store.subscribe(() => fired++);
  store.set("check", [p("b.js", 3, "warning", "w")]);
  store.set("runtime", [p("a.js", 1, "error", "boom")]);
  assert.deepEqual(store.counts(), { errors: 1, warnings: 1, infos: 0 });
  store.set("monaco", [p("a.js", 1, "error", "boom"), p("a.js", 1, "warning", "same place"), p("a.js", 5, "error", "later")]);
  assert.equal(store.all().length, 4, "same file/line/col/message collapses");
  assert.deepEqual(store.all().map(x => `${x.file}:${x.line}:${x.severity}`), ["a.js:1:error", "a.js:1:warning", "a.js:5:error", "b.js:3:warning"]);
  assert.deepEqual(Object.keys(store.byFile()), ["a.js", "b.js"]);
  store.clear("runtime");
  store.clear("monaco");
  assert.deepEqual(store.counts(), { errors: 0, warnings: 1, infos: 0 });
  assert.equal(fired, 5);
  assert.equal(store.all()[0].source, "check");
});

test("problems-store-caps-a-flood", () => {
  // Review I5: a preview logging in a loop must not grow the list without end.
  const store = ProblemsStore.create();
  store.set("runtime", Array.from({ length: 5000 }, (_, i) => p("a.js", i + 1, "error", "boom " + i)));
  assert.equal(store.all().length, ProblemsStore.MAX_PER_SOURCE);
  assert.equal(ProblemsStore.MAX_PER_SOURCE, 500);
});

// ---------------------------------------------------------------- breakpoints
test("breakpoints", () => {
  let list = BreakpointsModel.toggle([], "app.js", 10);
  assert.deepEqual(list, [{ file: "app.js", line: 10, condition: "", enabled: true }]);
  assert.deepEqual(BreakpointsModel.toggle(list, "app.js", 10), []);
  list = BreakpointsModel.toggle(BreakpointsModel.toggle(list, "app.js", 3), "other.js", 10);
  list = BreakpointsModel.setCondition(list, "app.js", 3, "i > 2");
  assert.equal(list.find(b => b.line === 3).condition, "i > 2");
  const shifted = BreakpointsModel.shiftForEdit(list, "app.js", 5, 2);
  assert.deepEqual(shifted.filter(b => b.file === "app.js").map(b => b.line).sort((a, b) => a - b), [3, 12]);
  assert.equal(shifted.find(b => b.file === "other.js").line, 10);
  // Lines 6–9 deleted after line 5: a breakpoint inside moves to line 5, one below moves up.
  const cut = BreakpointsModel.shiftForEdit([{ file: "a.js", line: 7, condition: "", enabled: true }, { file: "a.js", line: 12, condition: "", enabled: true }], "a.js", 5, -4);
  assert.deepEqual(cut.map(b => b.line), [5, 8]);
  assert.deepEqual(BreakpointsModel.load("x"), []);
  assert.deepEqual(BreakpointsModel.load('[{"file":"a.js","line":"2"},{"file":"b.js","line":4}]'), [{ file: "b.js", line: 4, condition: "", enabled: true }]);
  assert.deepEqual(BreakpointsModel.load(BreakpointsModel.serialize(list)), list);
});

// ---------------------------------------------------------------- search
test("fuzzy", () => {
  assert.notEqual(SearchModel.fuzzyScore("apj", "app.js"), null);
  assert.equal(SearchModel.fuzzyScore("xyz", "app.js"), null);
  assert.notEqual(SearchModel.fuzzyScore("", "app.js"), null);
  const ranked = SearchModel.rank("idx", [{ label: "ide/x.js" }, { label: "index.html" }]);
  assert.equal(ranked[0].label, "index.html");
  assert.equal(SearchModel.rank("zzz", [{ label: "a" }]).length, 0);
});

test("find-in-files", () => {
  const files = { "a.js": "const foo = 1;\nconst food = 2;\nFOO();", "bin.dat": "foo\0foo", "big.txt": "foo".repeat(400000) };
  const word = SearchModel.findInFiles(files, { query: "foo", wholeWord: true });
  assert.deepEqual(word.map(r => `${r.file}:${r.line}:${r.col}`), ["a.js:1:7", "a.js:3:1"], "food is not the word foo; FOO is (case-insensitive)");
  const any = SearchModel.findInFiles(files, { query: "foo" });
  assert.equal(any.length, 3, "case-insensitive by default, binary and huge files skipped");
  assert.equal(SearchModel.findInFiles(files, { query: "foo", caseSensitive: true }).length, 2);
  assert.equal(SearchModel.findInFiles(files, { query: "fo+d", regex: true })[0].line, 2);
  assert.deepEqual(SearchModel.findInFiles(files, { query: "(", regex: true }), [], "a broken regex finds nothing");
  assert.equal(SearchModel.findInFiles(files, { query: "" }).length, 0);
  assert.equal(SearchModel.replacePreview("a1 b2", { query: "([a-z])(\\d)", regex: true }, "$2$1"), "1a 2b");
  assert.equal(SearchModel.replacePreview("Foo foo", { query: "foo" }, "x"), "x x");
  assert.equal(SearchModel.replacePreview("a.b", { query: "." }, "!"), "a!b");
});
