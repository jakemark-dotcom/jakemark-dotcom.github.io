/* Runs Python (Pyodide) off the main thread so the app never freezes. */
importScripts("pyodide.js", "course.js");

let py = null;
let bridge = null;

const post = (msg) => self.postMessage(msg);
const status = (text) => post({ type: "status", text });

async function init() {
  status("Starting Python…");
  py = await loadPyodide({
    indexURL: new URL("./", self.location).href,
    stdout: () => {},
    stderr: () => {},
  });
  status("Loading sqlite3…");
  await py.loadPackage("sqlite3", { messageCallback: () => {} });
  for (const [path, content] of Object.entries(self.COURSE.files)) {
    const full = "/course/" + path;
    py.FS.mkdirTree(full.slice(0, full.lastIndexOf("/")));
    py.FS.writeFile(full, content);
  }
  py.FS.mkdirTree("/tmp");
  py.runPython("import sys; sys.path.insert(0, '/course'); import appbridge");
  bridge = py.pyimport("appbridge");
  post({ type: "ready", python: py.runPython("import sys; sys.version.split()[0]"), pyodide: py.version });
}

async function ensurePackages(source) {
  // Loads pandas (and friends) the first time your code or the checks import them.
  if (/^\s*(import|from)\s+(pandas|numpy)\b/m.test(source)) {
    status("Loading pandas (first time takes a few seconds)…");
    await py.loadPackagesFromImports(source, { messageCallback: () => {} });
  }
}

const ready = init().catch((err) => {
  post({ type: "fatal", text: String(err && err.stack || err) });
  throw err;
});

self.onmessage = async (event) => {
  const { id, op, module, code, line, solution, flaky } = event.data;
  try {
    await ready;
    let result;
    if (op === "check") {
      const checks = self.COURSE.files[`${module}/checks.py`] || "";
      await ensurePackages(code + "\n" + checks);
      status("Running checks…");
      result = JSON.parse(bridge.run_checks(module, code, !!solution));
    } else if (op === "console") {
      await ensurePackages(code + "\n" + line);
      status("Running…");
      result = bridge.console(module, code, line);
    } else if (op === "resetConsole") {
      bridge.reset_console();
      result = null;
    } else if (op === "pipeline") {
      status(flaky ? "Running pipeline (with a flaky API - retries take a few seconds)…" : "Running pipeline…");
      result = bridge.run_pipeline(code, !!flaky);
    } else {
      throw new Error("unknown op " + op);
    }
    post({ type: "result", id, result });
  } catch (err) {
    post({ type: "error", id, text: String(err && err.message || err) });
  }
};
