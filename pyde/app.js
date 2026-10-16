/* Python for Data Engineering - offline iPad app */
(() => {
  "use strict";

  const APP_VERSION = "6134edc8a325";
  const ASSET_COUNT = 22;
  const COURSE = self.COURSE;
  const MODS = COURSE.modules;
  const byId = Object.fromEntries(MODS.map((m) => [m.id, m]));
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const el = (tag, attrs = {}, ...kids) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k === "html") node.innerHTML = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) node.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids) if (kid != null) node.append(kid);
    return node;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // ------------------------------------------------------------------ storage
  // localStorage can be unavailable (private mode, blocked) - fall back to memory so the app still works.
  const memory = {};
  const store = {
    get(key, fallback) {
      try {
        const raw = localStorage.getItem("pyde." + key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch { return key in memory ? memory[key] : fallback; }
    },
    set(key, value) {
      memory[key] = value;
      try { localStorage.setItem("pyde." + key, JSON.stringify(value)); } catch { /* memory only */ }
    },
    del(key) {
      delete memory[key];
      try { localStorage.removeItem("pyde." + key); } catch { /* ignore */ }
    },
  };
  const getCode = (id) => store.get("code." + id, null) ?? byId[id].starter;
  let progress = store.get("progress", {});

  // ------------------------------------------------------------------ toast
  let toastTimer = null;
  function toast(text, actionLabel, action, ms = 3500) {
    const t = $("#toast");
    t.replaceChildren(el("span", { text }));
    if (actionLabel) t.append(el("button", { text: actionLabel, onclick: () => { t.hidden = true; action(); } }));
    t.hidden = false;
    clearTimeout(toastTimer);
    if (ms) toastTimer = setTimeout(() => { t.hidden = true; }, ms);
  }

  // ------------------------------------------------------------------ Python worker
  let worker = null;
  let pyReady = false;
  let pyInfo = {};
  const pending = new Map();
  let nextId = 1;
  let queue = Promise.resolve();

  let pyFatal = null;

  // Python needs WebAssembly exception handling (Safari 15.2+, iPadOS 16.4+ for this app).
  const wasmOk = typeof WebAssembly === "object" && typeof WebAssembly.Tag === "function";

  function showFatal(detail) {
    pyFatal = detail;
    setPy("error", "Python couldn't start");
    const tooOld = !wasmOk || /WebAssembly|Tag is not|not a constructor/.test(detail);
    openModal("Python couldn't start", el("div", { class: "stack" },
      el("p", { text: tooOld
        ? "This device's browser is too old to run Python. Update your iPad (Settings → General → Software Update) to iPadOS 16.4 or newer, then open the app again."
        : "Something went wrong while starting Python. Close the app completely and open it again. If you're offline and this is the first launch, connect to the internet once so the app can finish downloading." }),
      el("p", { class: "muted", text: "Details: " + String(detail).split("\n")[0] })),
    [btn("Try again", "primary", () => { closeModal(); restartWorker("Python was restarted."); })]);
  }

  function setPy(state, text) {
    const pill = $("#pyStatus");
    pill.className = "pill " + state;
    $(".txt", pill).textContent = text;
  }

  function startWorker() {
    pyReady = false;
    pyFatal = null;
    if (!wasmOk) { setPy("error", "Python unavailable"); return; }
    setPy("loading", "Starting Python…");
    worker = new Worker("worker.js");
    worker.onmessage = (event) => {
      const msg = event.data;
      if (msg.type === "status") {
        setPy(pyReady ? "busy" : "loading", msg.text);
      } else if (msg.type === "ready") {
        pyReady = true;
        pyInfo = msg;
        setPy("ready", "Python " + msg.python);
      } else if (msg.type === "fatal") {
        console.error(msg.text);
        showFatal(msg.text);
      } else if (msg.type === "result" || msg.type === "error") {
        const job = pending.get(msg.id);
        if (!job) return;
        pending.delete(msg.id);
        clearTimeout(job.timer);
        setPy("ready", "Python " + (pyInfo.python || ""));
        if (msg.type === "result") job.resolve(msg.result);
        else job.reject(new Error(msg.text));
      }
    };
    worker.onerror = (event) => {
      const text = event.message || "the Python worker failed to load";
      console.error(text);
      for (const job of pending.values()) { clearTimeout(job.timer); job.reject(new Error(text)); }
      pending.clear();
      if (!pyReady) showFatal(text);
      else setPy("error", "Python error");
    };
  }

  function restartWorker(reason) {
    if (worker) worker.terminate();
    worker = null;
    for (const job of pending.values()) {
      clearTimeout(job.timer);
      job.reject(new Error(reason));
    }
    pending.clear();
    startWorker();
  }

  // Calls run one at a time; each has a time limit so an infinite loop can't freeze the app forever.
  function callPython(msg, timeoutMs = 120000) {
    const run = () => new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        restartWorker(`Stopped after ${timeoutMs / 1000} seconds. Is there an infinite loop? Python was restarted; your code is safe.`);
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      if (!worker) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error(pyFatal ? "Python couldn't start: " + String(pyFatal).split("\n")[0] : "Python isn't available on this device."));
        return;
      }
      worker.postMessage({ ...msg, id });
    });
    const result = queue.then(run, run);
    queue = result.catch(() => {});
    return result;
  }

  // ------------------------------------------------------------------ sidebar
  function chipFor(id) {
    const m = byId[id];
    const p = progress[id];
    const done = p && p.pass === m.checks;
    return el("span", { class: "chip" + (done ? " done" : ""), text: done ? "✓ " + m.checks : `${p ? p.pass : 0}/${m.checks}` });
  }

  function renderNav() {
    const nav = $("#nav");
    nav.replaceChildren(
      el("a", { href: "#/page/home", "data-route": "home" }, el("span", { class: "num", text: "★" }), el("span", { class: "name", text: "Start here" })),
      el("div", { class: "group", text: "Modules" }),
      ...MODS.map((m) => el("a", { href: `#/m/${m.id}/learn`, "data-route": m.id },
        el("span", { class: "num", text: m.num }), el("span", { class: "name", text: m.short }), chipFor(m.id))),
      el("div", { class: "group", text: "Reference" }),
      el("a", { href: "#/page/cheatsheet", "data-route": "cheatsheet" }, el("span", { class: "num", text: "⌘" }), el("span", { class: "name", text: "Cheat sheet" })),
      el("a", { href: "#/page/next", "data-route": "next" }, el("span", { class: "num", text: "→" }), el("span", { class: "name", text: "Next steps" })),
    );
    markNav();
  }

  function markNav() {
    for (const a of $$("#nav a")) a.classList.toggle("on", a.dataset.route === current.key);
  }

  const app = $("#app");
  const openMenu = () => { app.classList.add("menu-open"); $("#scrim").hidden = false; };
  const closeMenu = () => { app.classList.remove("menu-open"); $("#scrim").hidden = true; };
  $("#menuBtn").addEventListener("click", openMenu);
  // no slide animation while the iPad rotates or the window resizes
  let resizeTimer = null;
  window.addEventListener("resize", () => {
    app.classList.add("no-anim");
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => app.classList.remove("no-anim"), 300);
  });
  $("#scrim").addEventListener("click", closeMenu);

  // ------------------------------------------------------------------ routing
  const current = { key: "home", module: null, tab: null };

  function route() {
    const hash = location.hash || store.get("route", "#/page/home");
    if (!location.hash) window.history.replaceState(null, "", hash);
    let m;
    if ((m = hash.match(/^#\/m\/(\d\d_[a-z_]+)\/(learn|code)$/)) && byId[m[1]]) showModule(m[1], m[2]);
    else if ((m = hash.match(/^#\/page\/(home|cheatsheet|next)$/))) showPage(m[1]);
    else showPage("home");
    store.set("route", hash);
    closeMenu();
    $("#moreMenu").hidden = true;
  }
  window.addEventListener("hashchange", route);

  const PAGE_TITLES = { home: "Start here", cheatsheet: "Cheat sheet", next: "Next steps" };

  function showPage(name) {
    Object.assign(current, { key: name, module: null, tab: null });
    $("#title").textContent = PAGE_TITLES[name];
    $("#tabs").hidden = true;
    $("#view-code").hidden = true;
    const view = $("#view-page");
    view.hidden = false;
    view.replaceChildren(el("article", { class: "prose", html: COURSE.pages[name] }));
    enhanceProse(view);
    if (name === "home") renderInstallCard();
    view.scrollTop = 0;
    markNav();
  }

  function showModule(id, tab) {
    const m = byId[id];
    Object.assign(current, { key: id, module: id, tab });
    $("#title").textContent = `${m.num} · ${m.short}`;
    $("#tabs").hidden = false;
    for (const b of $$("#tabs button")) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
    markNav();
    if (tab === "learn") {
      $("#view-code").hidden = true;
      const view = $("#view-page");
      view.hidden = false;
      const p = progress[id];
      const pass = p ? p.pass : 0;
      const card = el("div", { class: "card mod-card" },
        el("div", { class: "meta", html: `<strong>Module ${m.num}</strong> · ${m.checks} exercises · your progress <strong>${pass}/${m.checks}</strong>` +
          `<div class="bar"><span style="width:${(100 * pass / m.checks).toFixed(0)}%"></span></div>` }),
        el("a", { class: "primary", href: `#/m/${id}/code`, style: "text-decoration:none", text: "Open the exercises →" }));
      const article = el("article", { class: "prose", html: m.lesson });
      article.insertBefore(card, article.children[1] || null);
      article.append(el("div", { class: "next-cta" },
        el("a", { class: "primary", href: `#/m/${id}/code`, style: "text-decoration:none", text: "Start the exercises →" })));
      view.replaceChildren(article);
      enhanceProse(view);
      view.scrollTop = 0;
    } else {
      $("#view-page").hidden = true;
      $("#view-code").hidden = false;
      showEditor(id);
    }
  }

  for (const b of $$("#tabs button")) {
    b.addEventListener("click", () => { if (current.module) location.hash = `#/m/${current.module}/${b.dataset.tab}`; });
  }

  // ------------------------------------------------------------------ lesson niceties
  function enhanceProse(root) {
    for (const code of $$("pre > code", root)) {
      const pre = code.parentElement;
      const text = code.textContent;
      if (code.classList.contains("language-python") && window.PyEditor) {
        try { code.innerHTML = PyEditor.highlightPython(text.replace(/\n$/, "")); } catch { /* plain is fine */ }
      }
      pre.append(el("button", {
        class: "copy-btn", type: "button", text: "Copy",
        onclick: async (e) => {
          try { await navigator.clipboard.writeText(text); e.target.textContent = "Copied"; } catch { e.target.textContent = "Select & copy"; }
          setTimeout(() => { e.target.textContent = "Copy"; }, 1500);
        },
      }));
    }
  }

  // ------------------------------------------------------------------ editors (one per module keeps undo history separate)
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  const editors = {};
  const saveTimers = {};

  function editorFor(id) {
    if (editors[id]) return editors[id];
    const holder = el("div", { class: "ed", hidden: true });
    $("#editorHost").append(holder);
    const editor = PyEditor.create(holder, {
      doc: getCode(id),
      dark: dark.matches,
      onChange: (text) => {
        clearTimeout(saveTimers[id]);
        saveTimers[id] = setTimeout(() => {
          store.set("code." + id, text);
          if (current.module === id) refreshJump();
        }, 400);
      },
    });
    editors[id] = { editor, holder };
    return editors[id];
  }
  dark.addEventListener?.("change", () => { for (const { editor } of Object.values(editors)) editor.setDark(dark.matches); });

  function flushSave(id) {
    if (editors[id]) {
      clearTimeout(saveTimers[id]);
      store.set("code." + id, editors[id].editor.getValue());
    }
  }

  function showEditor(id) {
    const m = byId[id];
    for (const [key, { holder }] of Object.entries(editors)) holder.hidden = key !== id;
    const { holder } = editorFor(id);
    holder.hidden = false;
    $("#pipelineBtn").hidden = id !== "11_capstone_etl";
    $("#flakyWrap").hidden = id !== "11_capstone_etl";
    refreshJump();
    renderResults(id);
    renderConsole(id);
    $("#consoleIn").placeholder = m.example ? `e.g. ${m.example}` : "type Python here";
  }

  function activeEditor() { return current.module && editors[current.module] ? editors[current.module].editor : null; }

  function refreshJump() {
    const sel = $("#jumpSel");
    const ed = activeEditor();
    if (!ed) return;
    const opts = [el("option", { value: "", text: "Jump to…" })];
    ed.getValue().split("\n").forEach((line, i) => {
      const m = line.match(/^(def|class)\s+(\w+)/);
      if (m) opts.push(el("option", { value: String(i + 1), text: m[2] }));
    });
    sel.replaceChildren(...opts);
  }
  $("#jumpSel").addEventListener("change", (e) => {
    const line = Number(e.target.value);
    if (line && activeEditor()) activeEditor().gotoLine(line);
    e.target.value = "";
  });

  // editing keys: act on pointerdown and keep the editor focused, so the on-screen keyboard stays up
  // (a tap also fires a click afterwards - only act on that click if no pointer press just handled it,
  //  which leaves the click for keyboard users)
  for (const b of $$(".keys button")) {
    let pressedAt = 0;
    const act = () => { const ed = activeEditor(); if (ed) ed[b.dataset.key](); };
    b.addEventListener("pointerdown", (e) => { e.preventDefault(); pressedAt = Date.now(); act(); });
    b.addEventListener("click", () => { if (Date.now() - pressedAt > 1000) act(); });
  }

  // ------------------------------------------------------------------ results
  const lastResults = {};
  let busyLabel = null;

  function renderResults(id) {
    const box = $("#results");
    const data = lastResults[id];
    if (busyLabel && current.module === id) {
      box.replaceChildren(el("p", { class: "hint", html: `<span class="spinner"></span>${esc(busyLabel)}` }));
      return;
    }
    if (!data) {
      box.replaceChildren(el("p", { class: "hint", html: "Tap <strong>▶ Check</strong> to test your code. Your work is saved automatically as you type." }));
      return;
    }
    if (data.failure) {
      box.replaceChildren(el("pre", { class: "load-error", text: data.failure }));
      return;
    }
    const nodes = [];
    if (data.error) {
      nodes.push(el("p", { class: "hint", text: "Your file has an error, so no checks could run:" }));
      nodes.push(el("pre", { class: "load-error", text: data.error }));
    } else {
      const total = data.results.length;
      const pass = data.results.filter((r) => r.status === "PASS").length;
      const next = data.results.find((r) => r.status === "FAIL" || r.status === "TODO");
      const done = pass === total;
      nodes.push(el("div", { class: "summary" + (done ? " done" : "") },
        el("span", { text: done ? `✓ All ${total} passing - module complete!` : `${pass}/${total} passing` }),
        el("div", { class: "bar", html: `<span style="width:${(100 * pass / total).toFixed(0)}%"></span>` }),
        next ? el("span", { class: "nextup", text: `Next up: ${next.title}` }) : null));
      for (const r of data.results) {
        const item = el("div", { class: "res " + r.status },
          el("div", { class: "row" }, el("span", { class: "badge", text: r.status }), el("span", { class: "t", text: r.title })));
        if ((r.status === "FAIL" || r.status === "SKIP") && r.detail) item.append(el("pre", { text: r.detail }));
        nodes.push(item);
      }
    }
    if (data.output && data.output.trim()) {
      nodes.push(el("details", { class: "out" }, el("summary", { text: "Printed output" }), el("pre", { text: data.output })));
    }
    box.replaceChildren(...nodes);
  }

  function setBusy(label) {
    busyLabel = label;
    $("#checkBtn").disabled = !!label;
    $("#pipelineBtn").disabled = !!label;
    $("#consoleRun").disabled = !!label;
    $("#stopBtn").hidden = !label;
    if (current.module) renderResults(current.module);
  }

  async function runCheck() {
    const id = current.module;
    if (!id || busyLabel) return;
    flushSave(id);
    showPanelTab("results");
    expandPanel();
    setBusy(pyReady ? "Running checks…" : "Waiting for Python to start…");
    try {
      const data = await callPython({ op: "check", module: id, code: editors[id].editor.getValue() });
      lastResults[id] = data;
      if (!data.error) {
        const pass = data.results.filter((r) => r.status === "PASS").length;
        const was = progress[id] ? progress[id].pass : 0;
        progress[id] = { pass, total: data.results.length, at: Date.now() };
        store.set("progress", progress);
        renderNav();
        if (pass === data.results.length && was !== pass) toast(`Module ${byId[id].num} complete. Nice work!`);
      }
    } catch (err) {
      lastResults[id] = { failure: err.message };
    } finally {
      setBusy(null);
      if (current.module === id) $("#results").scrollTop = 0;
    }
  }
  $("#checkBtn").addEventListener("click", runCheck);
  $("#stopBtn").addEventListener("click", () => restartWorker("Stopped. Python was restarted; your code is safe."));
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && current.tab === "code" && !modal.open) {
      e.preventDefault();
      e.stopPropagation();
      runCheck();
    }
  }, true);

  // ------------------------------------------------------------------ console
  const consoleLog = {};
  const cmdHistory = store.get("history", []);
  let historyPos = -1;

  function logLine(id, kind, text) {
    (consoleLog[id] ||= []).push({ kind, text });
    if (consoleLog[id].length > 400) consoleLog[id].splice(0, consoleLog[id].length - 400);
    if (current.module === id) appendLine({ kind, text });
  }

  function appendLine({ kind, text }) {
    const out = $("#consoleOut");
    out.append(el("div", { class: kind, text }));
    out.scrollTop = out.scrollHeight;
  }

  function renderConsole(id) {
    const out = $("#consoleOut");
    const m = byId[id];
    const intro = el("div", { class: "info" },
      el("span", { html: `This console runs <code>${esc(m.target)}</code> like <code>python -i ${esc(m.target)}</code>, so you can call your functions directly. Try: ` }));
    const examples = [m.example, m.helpName ? `help(${m.helpName})` : null].filter(Boolean);
    for (const ex of examples) {
      intro.append(el("button", { class: "chip-btn", type: "button", text: ex, onclick: () => { $("#consoleIn").value = ex; showPanelTab("console"); $("#consoleIn").focus(); } }));
    }
    out.replaceChildren(intro);
    for (const line of consoleLog[id] || []) appendLine(line);
  }

  async function runConsole() {
    const id = current.module;
    const input = $("#consoleIn");
    const line = input.value.replace(/\s+$/, "");
    if (!id || !line.trim() || busyLabel) return;
    input.value = "";
    autosize();
    if (cmdHistory[cmdHistory.length - 1] !== line) cmdHistory.push(line);
    if (cmdHistory.length > 100) cmdHistory.shift();
    store.set("history", cmdHistory);
    historyPos = -1;
    flushSave(id);
    logLine(id, "in", line);
    setBusy("Running…");
    try {
      const out = await callPython({ op: "console", module: id, code: editors[id].editor.getValue(), line }, 60000);
      if (out) logLine(id, /Traceback|Error:|Error\b/.test(out.split("\n").filter(Boolean).pop() || "") ? "err" : "out", out.replace(/\n$/, ""));
    } catch (err) {
      logLine(id, "err", err.message);
    } finally {
      setBusy(null);
    }
  }

  function autosize() {
    const t = $("#consoleIn");
    t.style.height = "auto";
    t.style.height = Math.min(t.scrollHeight + 2, 140) + "px";
  }
  $("#consoleIn").addEventListener("input", (e) => {
    const t = e.target;
    if (/[\u2018\u2019\u201c\u201d\u2014]/.test(t.value)) {
      const caret = t.selectionStart;
      const before = PyEditor.straighten(t.value.slice(0, caret));
      t.value = before + PyEditor.straighten(t.value.slice(caret));
      t.setSelectionRange(before.length, before.length);
    }
    autosize();
  });
  $("#consoleIn").addEventListener("keydown", (e) => {
    const t = e.target;
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); runConsole(); return; }
    if (e.key === "ArrowUp" && !t.value.slice(0, t.selectionStart).includes("\n") && cmdHistory.length) {
      e.preventDefault();
      historyPos = historyPos < 0 ? cmdHistory.length - 1 : Math.max(0, historyPos - 1);
      t.value = cmdHistory[historyPos]; autosize();
    } else if (e.key === "ArrowDown" && historyPos >= 0 && !t.value.slice(t.selectionEnd).includes("\n")) {
      e.preventDefault();
      historyPos += 1;
      t.value = historyPos < cmdHistory.length ? cmdHistory[historyPos] : "";
      if (historyPos >= cmdHistory.length) historyPos = -1;
      autosize();
    }
  });
  $("#consoleRun").addEventListener("click", runConsole);
  $("#clearConsole").addEventListener("click", async () => {
    const id = current.module;
    consoleLog[id] = [];
    renderConsole(id);
    try { await callPython({ op: "resetConsole" }); } catch { /* fresh worker anyway */ }
    toast("Console cleared and variables reset");
  });

  // ------------------------------------------------------------------ capstone pipeline
  $("#pipelineBtn").addEventListener("click", async () => {
    const id = current.module;
    if (busyLabel) return;
    flushSave(id);
    showPanelTab("console");
    expandPanel();
    const flaky = $("#flaky").checked;
    logLine(id, "info", flaky ? "Running your pipeline against a flaky API (retries add a few seconds)…" : "Running your pipeline…");
    setBusy("Running pipeline…");
    try {
      const out = await callPython({ op: "pipeline", code: editors[id].editor.getValue(), flaky }, 180000);
      logLine(id, /Traceback|aren't written yet/.test(out) ? "err" : "out", out.replace(/\n$/, ""));
      logLine(id, "info", "Explore the warehouse here: import sqlite3; c = sqlite3.connect('/tmp/warehouse.db')");
    } catch (err) {
      logLine(id, "err", err.message);
    } finally {
      setBusy(null);
    }
  });

  // ------------------------------------------------------------------ panel: tabs, splitter, collapse
  function showPanelTab(name) {
    for (const b of $$("[data-ptab]")) b.classList.toggle("on", b.dataset.ptab === name);
    $("#results").hidden = name !== "results";
    $("#console").hidden = name !== "console";
    $("#clearConsole").hidden = name !== "console";
    if (name === "console") { const out = $("#consoleOut"); out.scrollTop = out.scrollHeight; }
  }
  for (const b of $$("[data-ptab]")) b.addEventListener("click", () => { showPanelTab(b.dataset.ptab); expandPanel(); });

  const panel = $("#panel");
  let panelPx = store.get("panelPx", null);
  function applyPanel() {
    if (panelPx) panel.style.setProperty("--panel-h", panelPx + "px");
  }
  function expandPanel() {
    if (panel.classList.contains("collapsed")) togglePanel();
  }
  function togglePanel() {
    const collapsed = panel.classList.toggle("collapsed");
    panel.style.setProperty("--panel-h", collapsed ? "48px" : (panelPx && panelPx > 120 ? panelPx + "px" : "40%"));
    $("#panelToggle").textContent = collapsed ? "▴" : "▾";
    $("#panelToggle").setAttribute("aria-label", collapsed ? "Expand panel" : "Collapse panel");
  }
  $("#panelToggle").addEventListener("click", togglePanel);
  applyPanel();

  const splitter = $("#splitter");
  splitter.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    splitter.setPointerCapture(e.pointerId);
    const view = $("#view-code").getBoundingClientRect();
    const move = (ev) => {
      const h = Math.round(view.bottom - ev.clientY - splitter.offsetHeight / 2);
      panelPx = Math.max(48, Math.min(h, view.height - 140));
      panel.classList.toggle("collapsed", panelPx <= 60);
      panel.style.setProperty("--panel-h", panelPx + "px");
    };
    const up = () => {
      splitter.removeEventListener("pointermove", move);
      store.set("panelPx", panelPx);
    };
    splitter.addEventListener("pointermove", move);
    splitter.addEventListener("pointerup", up, { once: true });
    splitter.addEventListener("pointercancel", up, { once: true });
  });

  // ------------------------------------------------------------------ menus and modals
  $("#moreBtn").addEventListener("click", (e) => { e.stopPropagation(); $("#moreMenu").hidden = !$("#moreMenu").hidden; });
  document.addEventListener("click", (e) => { if (!e.target.closest("#moreMenu")) $("#moreMenu").hidden = true; });
  $("#moreMenu").addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    $("#moreMenu").hidden = true;
    if (act === "solution") askSolution();
    else if (act === "reset") askReset();
    else if (act === "lesson") location.hash = `#/m/${current.module}/learn`;
  });

  const modal = $("#modal");
  function openModal(title, body, buttons = []) {
    $("#modalTitle").textContent = title;
    $("#modalBody").replaceChildren(...[].concat(body));
    $("#modalFoot").replaceChildren(...buttons);
    if (!modal.open) modal.showModal();
  }
  const closeModal = () => modal.open && modal.close();
  const btn = (text, cls, onclick) => el("button", { type: "button", class: cls, text, onclick });

  function askSolution() {
    const m = byId[current.module];
    openModal("Peek at the solution?", el("p", { text: "You learn far more by struggling for 15 minutes first. If you've done that: look, understand, close it, then write your own version from memory." }), [
      btn("Keep trying", "ghost", closeModal),
      btn("Show solution", "primary", () => {
        const holder = el("div", { class: "sol" });
        openModal(`Solution · ${m.num} ${m.short}`, holder, [
          btn("Copy", "ghost", async () => { try { await navigator.clipboard.writeText(m.solution); toast("Copied"); } catch { toast("Copy isn't available here"); } }),
          btn("Close", "primary", closeModal),
        ]);
        PyEditor.create(holder, { doc: m.solution, dark: dark.matches, readOnly: true });
      }),
    ]);
  }

  function askReset() {
    const m = byId[current.module];
    openModal("Reset to the starter code?", el("p", { text: `This replaces everything in ${m.target} for module ${m.num} with the original exercises. It can't be undone (except with ↶ right afterwards).` }), [
      btn("Cancel", "ghost", closeModal),
      btn("Reset", "danger", () => {
        editors[m.id].editor.setValue(m.starter);
        flushSave(m.id);
        delete lastResults[m.id];
        renderResults(m.id);
        closeModal();
        toast("Starter code restored");
      }),
    ]);
  }

  // ------------------------------------------------------------------ settings, export / import
  function exportWork() {
    for (const id of Object.keys(editors)) flushSave(id);
    const code = {};
    for (const m of MODS) {
      const saved = store.get("code." + m.id, null);
      if (saved !== null && saved !== m.starter) code[m.id] = saved;
    }
    const data = { app: "pyde", format: 1, exported_at: new Date().toISOString(), code, progress };
    const name = `pyde-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    if (isIOS() && navigator.canShare) {
      const file = new File([blob], name, { type: "application/json" });
      if (navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title: "PyDE backup" })
          .then(() => toast("Backup saved"))
          .catch((err) => { if (err.name !== "AbortError") toast("Couldn't share: " + err.message); });
        return;
      }
    }
    const a = el("a", { href: URL.createObjectURL(blob), download: name });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    toast("Backup saved. Keep it somewhere safe, like iCloud Drive.");
  }

  $("#importFile").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data.app !== "pyde" || typeof data.code !== "object") throw new Error("not a PyDE backup file");
      for (const [id, text] of Object.entries(data.code)) {
        if (!byId[id] || typeof text !== "string") continue;
        store.set("code." + id, text);
        if (editors[id]) editors[id].editor.setValue(text);
      }
      progress = data.progress && typeof data.progress === "object" ? data.progress : progress;
      store.set("progress", progress);
      renderNav();
      closeModal();
      toast(`Restored ${Object.keys(data.code).length} module(s) from the backup`);
    } catch (err) {
      toast("Couldn't import: " + err.message, null, null, 6000);
    }
  });

  $("#settingsBtn").addEventListener("click", () => {
    closeMenu();
    const status = $("#offline .txt").textContent;
    openModal("Settings & backup", el("div", { class: "stack" },
      el("p", { text: "Your code and progress are stored only on this device. Export a backup now and then, especially before deleting the app." }),
      el("div", {}, btn("Export my work", "primary", exportWork), " ", btn("Import a backup", "ghost", () => $("#importFile").click())),
      el("hr"),
      el("p", { class: "muted", text: `Offline: ${status}` }),
      el("p", { class: "muted", text: `App version ${APP_VERSION} · Python ${pyInfo.python || "starting…"} · Pyodide ${pyInfo.pyodide || "…"}` }),
      el("div", {},
        btn("Check for app updates", "ghost", async () => {
          try {
            const reg = await navigator.serviceWorker?.getRegistration();
            if (!reg) throw new Error("offline mode isn't active");
            await reg.update();
            toast(reg.installing || reg.waiting ? "Downloading an update…" : "You have the latest version");
          } catch (err) { toast("Couldn't check: " + err.message); }
        }), " ",
        btn("Restart Python", "ghost", () => { restartWorker("Python was restarted."); closeModal(); })),
      el("hr"),
      el("div", {}, btn("Erase all my code and progress…", "danger", () => {
        openModal("Erase everything?", el("p", { text: "This deletes your code for every module and all progress on this device. Export a backup first if you might want it." }), [
          btn("Cancel", "ghost", closeModal),
          btn("Erase everything", "danger", () => {
            for (const m of MODS) {
              store.del("code." + m.id);
              if (editors[m.id]) editors[m.id].editor.setValue(m.starter);
              delete lastResults[m.id];
            }
            progress = {};
            store.set("progress", progress);
            renderNav();
            if (current.module) renderResults(current.module);
            closeModal();
            toast("Everything was reset");
          }),
        ]);
      })),
    ), [btn("Done", "primary", closeModal)]);
  });

  // ------------------------------------------------------------------ install / offline status
  const isStandalone = () => window.navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
  const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  let offlineState = { ok: false, text: "Checking offline status…" };

  function setOffline(state, text) {
    offlineState = { ok: state === "ok", text };
    const box = $("#offline");
    box.className = "offline " + state;
    $(".txt", box).textContent = text;
    if (current.key === "home") renderInstallCard();
  }

  async function pollOffline() {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) {
      setOffline("warn", "Offline mode needs an https:// address (see README.txt)");
      return;
    }
    try {
      const mine = "pyde-" + APP_VERSION;
      const names = await caches.keys();
      if (!names.includes(mine) && names.some((n) => n.startsWith("pyde-") && n !== mine) && navigator.serviceWorker.controller) {
        // a newer version took over while this page was open
        setOffline("ok", "Update ready: reopen the app");
        return;
      }
      const have = names.includes(mine) ? (await (await caches.open(mine)).keys()).length : 0;
      if (have >= ASSET_COUNT) {
        setOffline("ok", "Ready for offline ✓");
        navigator.storage?.persist?.().catch(() => {});   // ask the OS not to clear the app's storage
        return;
      }
      setOffline("", navigator.onLine === false ? "Offline: connect once to finish saving" : `Saving for offline… ${Math.round((100 * have) / ASSET_COUNT)}%`);
      // an interrupted first download leaves no service worker installing: start it again
      if (have === lastHave && ++stalls % 10 === 0) navigator.serviceWorker.register("sw.js").catch(() => {});
      if (have !== lastHave) stalls = 0;
      lastHave = have;
    } catch {
      setOffline("", "Saving for offline…");
    }
    setTimeout(pollOffline, 1500);
  }
  let lastHave = -1;
  let stalls = 0;

  function renderInstallCard() {
    const slot = $("#install-card");
    if (!slot) return;
    let html;
    if (isStandalone()) {
      html = offlineState.ok
        ? "<h3>✓ Installed and ready for offline use</h3><p>Everything, including Python itself, is stored on this device. You can use it in airplane mode.</p>"
        : `<h3>Installed: finishing the offline download</h3><p>${esc(offlineState.text)}. Keep the app open and online for a minute.</p>`;
    } else if (isIOS()) {
      html = "<h3>Install it on your iPad</h3><p>Tap the <strong>Share</strong> button → <strong>Add to Home Screen</strong> → <strong>Add</strong>. " +
        "Then open <strong>PyDE</strong> from your Home Screen <em>once while online</em> and wait until the menu says <strong>Ready for offline</strong>.</p>";
    } else {
      html = "<h3>Use it offline</h3><p>" + (offlineState.ok ? "This browser has saved the app for offline use. " : "") +
        "To install it as an app: in Chrome or Edge use the install icon in the address bar; in Safari on a Mac use File → Add to Dock. On an iPad, open this address in Safari and use Share → Add to Home Screen.</p>";
    }
    slot.className = "card install" + (isStandalone() && offlineState.ok ? " ok" : "");
    slot.innerHTML = html;
  }

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) { pollOffline(); return; }
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register("sw.js").then(() => pollOffline()).catch((err) => {
      console.error(err);
      setOffline("warn", "Offline mode couldn't start");
    });
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hadController) toast("A new version of the app is ready.", "Reload", () => location.reload(), 0);
    });
  }

  // ------------------------------------------------------------------ iPad on-screen keyboard
  if (isIOS() && window.visualViewport) {
    const vv = window.visualViewport;
    const fit = () => {
      if (vv.scale > 1.01) return;                       // the user pinch-zoomed: leave the layout alone
      const keyboardOpen = window.innerHeight - vv.height > 120;
      app.style.height = keyboardOpen ? `${Math.round(vv.height)}px` : "";
      if (keyboardOpen) {
        window.scrollTo(0, 0);
        const ed = activeEditor();
        if (ed && ed.hasFocus()) requestAnimationFrame(() => ed.revealCursor());
      }
    };
    vv.addEventListener("resize", fit);
  }

  // ------------------------------------------------------------------ boot
  window.addEventListener("pagehide", () => { for (const id of Object.keys(editors)) flushSave(id); });
  document.addEventListener("visibilitychange", () => { if (document.hidden) for (const id of Object.keys(editors)) flushSave(id); });

  renderNav();
  startWorker();
  route();
  registerServiceWorker();
  if (!wasmOk) showFatal("This browser doesn't support WebAssembly exception handling (WebAssembly.Tag)");
})();
