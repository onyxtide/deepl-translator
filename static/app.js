const $ = (id) => document.getElementById(id);

const sourceSelect = $("source-lang");
const targetSelect = $("target-lang");
const writeSelect = $("write-lang");
const inputText = $("input-text");
const outputText = $("output-text");
const runBtn = $("run-btn");
const runLabel = $("run-label");
const runSpinner = $("run-spinner");
const clearBtn = $("clear-btn");
const copyBtn = $("copy-btn");
const downloadBtn = $("download-btn");
const statusEl = $("status");
const statusText = $("status-text");
const charCount = $("char-count");
const detectedLang = $("detected-lang");
const outputLabel = $("output-label");
const outputMeta = $("output-meta");
const progressText = $("progress-text");
const progressFill = $("progress-fill");
const modeHint = $("mode-hint");
const loginOverlay = $("login-overlay");
const loginForm = $("login-form");
const loginPassword = $("login-password");
const loginError = $("login-error");

const MODES = {
  translate: {
    run: "Translate", running: "Translating…", output: "Translation",
    hint: "Between languages, with formality and context.",
    placeholder: "The translation appears here as each part is ready.",
    file: "translation.txt", done: "Translation complete.",
  },
  improve: {
    run: "Improve", running: "Improving…", output: "Improved text",
    hint: "Rewrites for clarity in a style or tone you choose.",
    placeholder: "The improved text appears here as each part is ready.",
    file: "improved.txt", done: "Text improved.",
  },
  correct: {
    run: "Correct", running: "Correcting…", output: "Corrected text",
    hint: "Fixes spelling and grammar, keeps your wording.",
    placeholder: "The corrected text appears here as each part is ready.",
    file: "corrected.txt", done: "Corrections applied.",
  },
  documents: {
    run: "Translate document", running: "Translating…", output: "Translated document",
    hint: "Whole files with formatting preserved — Word, PDF, slides and more.",
    placeholder: "", file: "", done: "Document translated.",
  },
};

// Mirrors DOCUMENT_EXTENSIONS in app.py (display/validation only).
const DOC_EXTS = new Set([
  ".docx", ".pptx", ".xlsx", ".xlsm", ".pdf", ".htm", ".html", ".txt",
  ".xlf", ".xliff", ".srt", ".vtt", ".idml", ".xml", ".json", ".yaml",
  ".yml", ".properties", ".strings", ".md", ".markdown", ".dita", ".mif",
  ".zip", ".odt", ".rtf", ".resx", ".jpeg", ".jpg", ".png",
]);
// Document-like formats bill a minimum of 50,000 characters per file.
const DOC_MIN_BILL_EXTS = new Set([
  ".docx", ".pptx", ".xlsx", ".xlsm", ".pdf", ".odt", ".rtf", ".zip",
  ".jpeg", ".jpg", ".png", ".idml", ".mif",
]);
const DOC_MAX_BYTES = 10 * 1024 * 1024;

const state = {
  mode: "translate",
  translateLangs: [],
  writeLangs: [],
  docLangs: [],
  glossaryLangs: [],
  byCode: {},
  writeByCode: {},
  docByCode: {},
  lastDetected: null,
  running: false,
  cancelled: false,
  controller: null,
  formality: "default",
  modelType: localStorage.getItem("modelType") || "quality_optimized",
  writingStyle: "default",
  tone: "default",
  glossaries: [],
  glossariesLoaded: false,
  glossaryId: localStorage.getItem("glossaryId") || "",
  instructionsOpen: localStorage.getItem("instructionsOpen") === "1",
  docFile: null,
  docJob: null,
  docDone: false,
  docDownloaded: false,
  docPolling: false,
};

let loginResolver = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------- login ---------- */

function showLogin() {
  loginOverlay.hidden = false;
  loginPassword.focus();
  if (loginResolver) return loginResolver;
  return new Promise((resolve) => { loginResolver = resolve; });
}

function requireLogin() {
  if (loginOverlay.hidden) return showLogin();
  if (loginResolver) return loginResolver;
  return new Promise((resolve) => { loginResolver = resolve; });
}

async function attemptLogin() {
  try {
    const resp = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: loginPassword.value }),
    });
    if (!resp.ok) { loginError.hidden = false; return; }
    loginError.hidden = true;
    loginPassword.value = "";
    loginOverlay.hidden = true;
    const resolve = loginResolver;
    loginResolver = null;
    if (resolve) resolve();
  } catch {
    loginError.hidden = false;
  }
}

/* ---------- status ---------- */

function showStatus(message, type = "info") {
  statusEl.hidden = false;
  statusEl.className = `status ${type}`;
  statusText.textContent = message;
}

function hideStatus() { statusEl.hidden = true; }

/* ---------- fetching ---------- */

async function fetchJSON(url, options) {
  let resp = await fetch(url, options);
  if (resp.status === 401) {
    await requireLogin();
    resp = await fetch(url, options);
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.detail || data.message || `Request failed (${resp.status})`);
  }
  return data;
}

const postJSON = (url, body) => fetchJSON(url, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/* ---------- languages & feature gating ---------- */

function fillSelect(select, langs, { autoLabel, selected }) {
  select.innerHTML = "";
  if (autoLabel) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = autoLabel;
    select.appendChild(opt);
  }
  for (const lang of langs) {
    const opt = document.createElement("option");
    opt.value = lang.lang;
    opt.textContent = lang.name;
    select.appendChild(opt);
  }
  if (selected && Array.from(select.options).some((o) => o.value === selected)) {
    select.value = selected;
  }
}

function currentMap() {
  return state.mode === "documents" ? state.docByCode : state.byCode;
}

function fillLangPair() {
  if (state.mode === "documents") {
    fillSelect(sourceSelect, state.docLangs.filter((l) => l.usable_as_source), {
      autoLabel: "Auto-detect",
      selected: localStorage.getItem("docSourceLang") || "",
    });
    fillSelect(targetSelect, state.docLangs.filter((l) => l.usable_as_target), {
      selected: localStorage.getItem("docTargetLang") || "es",
    });
  } else {
    fillSelect(sourceSelect, state.translateLangs.filter((l) => l.usable_as_source), {
      autoLabel: "Auto-detect",
      selected: localStorage.getItem("sourceLang") || "",
    });
    fillSelect(targetSelect, state.translateLangs.filter((l) => l.usable_as_target), {
      selected: localStorage.getItem("targetLang") || "es",
    });
  }
}

async function loadLanguages() {
  try {
    const data = await fetchJSON("/api/languages");
    state.translateLangs = data.translate || [];
    state.writeLangs = data.write || [];
    state.docLangs = data.document || [];
    state.glossaryLangs = data.glossary || [];
    state.byCode = Object.fromEntries(state.translateLangs.map((l) => [l.lang.toLowerCase(), l]));
    state.writeByCode = Object.fromEntries(state.writeLangs.map((l) => [l.lang.toLowerCase(), l]));
    state.docByCode = Object.fromEntries(state.docLangs.map((l) => [l.lang.toLowerCase(), l]));

    fillLangPair();
    fillSelect(writeSelect, state.writeLangs.filter((l) => l.usable_as_target !== false), {
      autoLabel: "Auto (detect from text)",
      selected: localStorage.getItem("writeLang") || "en-US",
    });
    updateFeatureGating();
    rebuildGlossaryPicker();
  } catch (err) {
    showStatus(`Could not load languages: ${err.message}`, "error");
  }
}

function langName(code, map) {
  if (!code) return null;
  const entry = map[code.toLowerCase()];
  return entry ? entry.name : code;
}

function updateFeatureGating() {
  // Formality: only when the active target language supports it.
  const target = currentMap()[targetSelect.value.toLowerCase()];
  const formalityOk =
    (state.mode === "translate" || state.mode === "documents") &&
    !!target?.features?.formality;
  $("formality-seg").hidden = !formalityOk;
  if (!formalityOk) setFormality("default");

  // Write style/tone: per-language support; auto-detect uses prefer_ fallbacks.
  const writeLang = state.writeByCode[writeSelect.value.toLowerCase()];
  const auto = !writeSelect.value;
  const styleOk = auto || !!writeLang?.features?.writing_style;
  const toneOk = auto || !!writeLang?.features?.tone;
  document.querySelectorAll("#style-seg button").forEach((b) => { b.disabled = !styleOk; });
  document.querySelectorAll("#tone-seg button").forEach((b) => { b.disabled = !toneOk; });
  if (!styleOk) setWritingStyle("default");
  if (!toneOk) setTone("default");
}

/* ---------- usage ---------- */

async function loadUsage() {
  try {
    const data = await fetchJSON("/api/usage");
    $("quota").hidden = false;
    const count = data.character_count || 0;
    const limit = data.character_limit || 1000000;
    const pct = limit > 0 ? Math.min(100, (count / limit) * 100) : 0;
    $("quota-label").textContent =
      `${count.toLocaleString()} / ${limit.toLocaleString()} characters`;
    const fill = $("quota-fill");
    fill.style.width = `${pct}%`;
    fill.classList.toggle("warn", pct > 80);
  } catch {
    $("quota").hidden = true;
  }
}

/* ---------- segmented controls ---------- */

function segActivate(segId, attr, value) {
  document.querySelectorAll(`#${segId} button`).forEach((b) => {
    b.classList.toggle("active", b.dataset[attr] === value);
  });
}

function setFormality(value) {
  state.formality = value;
  segActivate("formality-seg", "formality", value);
}

function setModel(value) {
  state.modelType = value;
  localStorage.setItem("modelType", value);
  segActivate("quality-seg", "model", value);
}

function setWritingStyle(value) {
  state.writingStyle = value;
  segActivate("style-seg", "style", value);
  if (value !== "default") setTone("default"); // style and tone are mutually exclusive
}

function setTone(value) {
  state.tone = value;
  segActivate("tone-seg", "tone", value);
  if (value !== "default") setWritingStyleSilent("default");
}

function setWritingStyleSilent(value) {
  state.writingStyle = value;
  segActivate("style-seg", "style", value);
}

/* ---------- modes ---------- */

function setMode(mode) {
  const wasDocs = state.mode === "documents";
  state.mode = mode;
  document.querySelectorAll(".mode").forEach((b) => {
    const active = b.dataset.mode === mode;
    b.classList.toggle("active", active);
    b.setAttribute("aria-pressed", String(active));
  });
  const m = MODES[mode];
  modeHint.textContent = m.hint;
  outputLabel.textContent = m.output;
  outputText.placeholder = m.placeholder;
  runLabel.textContent = m.run;

  const isTranslate = mode === "translate";
  const isDocs = mode === "documents";
  $("lang-pair").hidden = !(isTranslate || isDocs);
  $("lang-single").hidden = isTranslate || isDocs;
  $("quality-seg").hidden = !isTranslate;
  $("translate-options").hidden = !isTranslate;
  $("custom-row").hidden = !(isTranslate || isDocs);
  $("instruct-row").hidden = !(isTranslate || isDocs) || !state.instructionsOpen;
  $("write-options").hidden = mode !== "improve";
  $("correct-note").hidden = mode !== "correct";
  $("desk").hidden = isDocs;
  $("doc-workspace").hidden = !isDocs;

  if (isDocs) {
    fillLangPair();
    state.cancelled = false;
    if (state.docJob && !state.docDone && !state.docPolling) {
      $("doc-status").hidden = false;
      $("doc-resume").hidden = false;
    }
  } else if (wasDocs && state.docPolling) {
    state.cancelled = true; // pause polling; the job keeps running at DeepL
  }

  resetOutput();
  updateFeatureGating();
  rebuildGlossaryPicker();
}

function resetOutput() {
  outputText.value = "";
  outputMeta.textContent = "";
  detectedLang.hidden = true;
  progressText.hidden = true;
  progressFill.style.width = "0%";
  copyBtn.disabled = true;
  downloadBtn.disabled = true;
}

/* ---------- running ---------- */

function setRunning(on) {
  state.running = on;
  runBtn.disabled = on;
  runSpinner.hidden = !on;
  runLabel.textContent = on ? MODES[state.mode].running : MODES[state.mode].run;
  if (!on) { progressText.hidden = true; }
}

function setProgress(done, total) {
  progressFill.style.width = `${(done / total) * 100}%`;
  progressText.hidden = false;
  progressText.textContent = `${done} / ${total} · Esc to stop`;
}

function buildRequest() {
  const body = { text: inputText.value.trim(), mode: state.mode };
  if (state.mode === "translate") {
    body.target_lang = targetSelect.value;
    if (sourceSelect.value) body.source_lang = sourceSelect.value;
    body.formality = state.formality;
    body.model_type = state.modelType;
    const context = $("context-input").value.trim();
    if (context) body.context = context;
    if (state.glossaryId) body.glossary_id = state.glossaryId;
    const lines = instructionLines();
    if (lines.length) body.custom_instructions = lines;
  } else {
    if (writeSelect.value) body.target_lang = writeSelect.value;
    if (state.mode === "improve") {
      body.writing_style = state.writingStyle;
      body.tone = state.tone;
    }
  }
  return body;
}

async function streamRun(body, isRetry = false) {
  state.controller = new AbortController();
  let resp;
  try {
    resp = await fetch("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: state.controller.signal,
    });
  } catch (err) {
    if (err.name === "AbortError") return { aborted: true };
    throw err;
  }
  if (resp.status === 401 && !isRetry) {
    await requireLogin();
    return streamRun(body, true);
  }
  if (!resp.ok) {
    const data = await resp.json().catch(() => ({}));
    throw new Error(data.detail || `Request failed (${resp.status})`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const pieces = [];
  let summary = null;
  let serverError = null;

  const handleEvent = (ev) => {
    if (ev.event === "chunk") {
      pieces.push(ev.text);
      outputText.value = pieces.join("\n");
      outputText.scrollTop = outputText.scrollHeight;
      setProgress(ev.index + 1, ev.total);
    } else if (ev.event === "done") {
      summary = ev;
    } else if (ev.event === "error") {
      serverError = ev.detail;
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep;
      while ((sep = buffer.indexOf("\n\n")) >= 0) {
        const line = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        if (line.startsWith("data: ")) handleEvent(JSON.parse(line.slice(6)));
      }
      if (serverError) break;
    }
  } catch (err) {
    if (err.name === "AbortError") return { aborted: true, partial: pieces.length > 0 };
    throw err;
  }

  if (serverError) throw new Error(serverError);
  if (!summary) throw new Error("Connection ended before the result was complete. Partial output kept.");
  return { aborted: false, summary };
}

function finalize(summary) {
  const detected = summary.detected_source_language;
  state.lastDetected = detected ? detected.toLowerCase() : null;
  if (detected) {
    const map = state.mode === "translate" ? state.byCode : state.writeByCode;
    const name = langName(detected, map) || detected;
    detectedLang.hidden = false;
    detectedLang.textContent = `Detected: ${name}`;
  } else {
    detectedLang.hidden = true;
  }

  outputMeta.textContent = "";
  const metaPart = (text) => {
    const span = document.createElement("span");
    span.textContent = text;
    outputMeta.appendChild(span);
  };
  if (state.mode === "translate") {
    if (summary.billed_characters != null) {
      metaPart(`${summary.billed_characters.toLocaleString()} characters billed`);
    }
    if (summary.model_type_used) {
      metaPart(summary.model_type_used === "quality_optimized" ? "quality model" : "fast model");
    }
  } else if (summary.target_language) {
    metaPart(langName(summary.target_language, state.writeByCode) || summary.target_language);
  }

  progressFill.style.width = "100%";
  const hasOutput = outputText.value.length > 0;
  copyBtn.disabled = !hasOutput;
  downloadBtn.disabled = !hasOutput;
  showStatus(MODES[state.mode].done, "success");
}

async function run() {
  if (state.running) return;
  if (state.mode === "documents") return runDocument();
  const text = inputText.value.trim();
  if (!text) {
    showStatus("Paste text or upload a file first.", "error");
    return;
  }
  if (state.mode === "translate" && !targetSelect.value) {
    showStatus("Pick a target language.", "error");
    return;
  }
  if (!instructionsValid()) return;

  const body = buildRequest();
  state.cancelled = false;
  setRunning(true);
  hideStatus();
  resetOutput();

  try {
    const result = await streamRun(body);
    if (result.aborted) {
      showStatus(
        result.partial ? "Stopped — partial result kept." : "Stopped.",
        "info"
      );
      if (result.partial) { copyBtn.disabled = false; downloadBtn.disabled = false; }
    } else {
      finalize(result.summary);
    }
  } catch (err) {
    showStatus(err.message, "error");
    if (outputText.value) { copyBtn.disabled = false; downloadBtn.disabled = false; }
  } finally {
    setRunning(false);
    loadUsage();
  }
}

function stopRun() {
  if (!state.running) return;
  state.cancelled = true;
  if (state.mode === "documents") return; // polling loop notices the flag
  if (state.controller) state.controller.abort();
}

/* ---------- instructions & presets ---------- */

function instructionLines() {
  return $("instructions-input").value
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

function updateInstructCount() {
  const lines = instructionLines();
  const over = lines.filter((l) => l.length > 300).length;
  const el = $("instruct-count");
  el.textContent = `${lines.length}/10 instructions${over ? ` · ${over} too long` : ""}`;
  el.classList.toggle("warn", over > 0 || lines.length > 10);
}

function instructionsValid() {
  const lines = instructionLines();
  if (lines.length > 10) {
    showStatus("At most 10 instructions are allowed.", "error");
    return false;
  }
  if (lines.some((l) => l.length > 300)) {
    showStatus("Each instruction is limited to 300 characters.", "error");
    return false;
  }
  return true;
}

function setInstructionsOpen(open) {
  state.instructionsOpen = open;
  localStorage.setItem("instructionsOpen", open ? "1" : "0");
  const applicable = state.mode === "translate" || state.mode === "documents";
  $("instruct-row").hidden = !open || !applicable;
  const toggle = $("instructions-toggle");
  toggle.textContent = open ? "− Instructions" : "+ Instructions";
  toggle.setAttribute("aria-expanded", String(open));
  if (open) $("instructions-input").focus();
}

function getPresets() {
  try {
    const parsed = JSON.parse(localStorage.getItem("instructionPresets") || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function savePresets(presets) {
  localStorage.setItem("instructionPresets", JSON.stringify(presets));
}

function rebuildPresetSelect() {
  const sel = $("preset-select");
  sel.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Presets…";
  sel.appendChild(placeholder);
  for (const p of getPresets()) {
    const opt = document.createElement("option");
    opt.value = p.name;
    opt.textContent = p.name;
    sel.appendChild(opt);
  }
  $("preset-delete").disabled = true;
}

function applyPreset(name) {
  const preset = getPresets().find((p) => p.name === name);
  if (!preset) return;
  $("instructions-input").value = preset.text;
  localStorage.setItem("instructionsDraft", preset.text);
  setInstructionsOpen(true);
  updateInstructCount();
  $("preset-delete").disabled = false;
  showStatus(`Preset “${name}” applied.`, "info");
}

function startPresetSave() {
  if (!instructionLines().length) {
    showStatus("Write at least one instruction before saving a preset.", "error");
    return;
  }
  const nameInput = $("preset-name");
  nameInput.value = $("preset-select").value || "";
  nameInput.hidden = false;
  $("preset-confirm").hidden = false;
  $("preset-save").hidden = true;
  nameInput.focus();
  nameInput.select();
}

function confirmPresetSave() {
  const name = $("preset-name").value.trim();
  if (!name) {
    showStatus("Give the preset a name.", "error");
    return;
  }
  const presets = getPresets().filter((p) => p.name !== name);
  presets.push({ name, text: $("instructions-input").value.trim() });
  presets.sort((a, b) => a.name.localeCompare(b.name));
  savePresets(presets);
  cancelPresetSave();
  rebuildPresetSelect();
  $("preset-select").value = name;
  $("preset-delete").disabled = false;
  showStatus(`Preset “${name}” saved in this browser.`, "success");
}

function cancelPresetSave() {
  $("preset-name").hidden = true;
  $("preset-confirm").hidden = true;
  $("preset-save").hidden = false;
}

function deleteSelectedPreset() {
  const name = $("preset-select").value;
  if (!name) return;
  savePresets(getPresets().filter((p) => p.name !== name));
  rebuildPresetSelect();
  showStatus(`Preset “${name}” deleted.`, "info");
}

/* ---------- glossaries ---------- */

const rootOf = (code) => (code || "").toLowerCase().split("-")[0];

function dictMatchesPair(d, src, tgt) {
  if (!tgt) return false;
  const dl = (d.target_lang || "").toLowerCase();
  // A base target (de) covers its variants; a variant target (de-CH) is exact.
  const targetOk = dl.includes("-") ? dl === tgt.toLowerCase() : dl === rootOf(tgt);
  const sourceOk = !src || (d.source_lang || "").toLowerCase() === rootOf(src);
  return targetOk && sourceOk;
}

function glossaryMatches(g, src, tgt) {
  return (g.dictionaries || []).some((d) => dictMatchesPair(d, src, tgt));
}

function pairLabel(g) {
  return (g.dictionaries || [])
    .map((d) => `${d.source_lang.toUpperCase()} → ${d.target_lang.toUpperCase()} · ${d.entry_count}`)
    .join("   ");
}

function rebuildGlossaryPicker() {
  const sel = $("glossary-select");
  const src = sourceSelect.value;
  const tgt = targetSelect.value;
  const matching = state.glossaries.filter((g) => glossaryMatches(g, src, tgt));
  sel.innerHTML = "";
  const none = document.createElement("option");
  none.value = "";
  none.textContent = matching.length ? "No glossary" : "No glossary for this pair";
  sel.appendChild(none);
  for (const g of matching) {
    const opt = document.createElement("option");
    opt.value = g.glossary_id;
    opt.textContent = g.name;
    opt.title = pairLabel(g);
    sel.appendChild(opt);
  }
  if (state.glossariesLoaded && state.glossaryId && !matching.some((g) => g.glossary_id === state.glossaryId)) {
    state.glossaryId = "";
    localStorage.setItem("glossaryId", "");
  }
  sel.value = state.glossaryId;
}

async function loadGlossaries() {
  try {
    const data = await fetchJSON("/api/glossaries");
    state.glossaries = data.glossaries || [];
    state.glossariesLoaded = true;
    rebuildGlossaryPicker();
    if (!$("glossary-panel").hidden) renderGlossaryList();
  } catch (err) {
    showStatus(`Could not load glossaries: ${err.message}`, "error");
  }
}

/* ---------- glossary manager panel ---------- */

const gState = {
  editing: null,
  pair: null,
  originalEntries: "",
  bulk: false,
  confirmDeleteId: null,
  saving: false,
};

function openGlossaryPanel() {
  $("glossary-overlay").hidden = false;
  $("glossary-panel").hidden = false;
  showGlossaryListView();
  renderGlossaryList();
  fillGlossaryLangSelects();
}

function closeGlossaryPanel() {
  $("glossary-overlay").hidden = true;
  $("glossary-panel").hidden = true;
  gState.confirmDeleteId = null;
}

function showGlossaryListView() {
  $("glossary-list-view").hidden = false;
  $("glossary-editor").hidden = true;
}

function fillGlossaryLangSelects() {
  fillSelect($("glossary-source"), state.glossaryLangs.filter((l) => l.usable_as_source), {
    selected: "en",
  });
  fillSelect($("glossary-target"), state.glossaryLangs.filter((l) => l.usable_as_target), {
    selected: "de",
  });
}

function renderGlossaryList() {
  const list = $("glossary-list");
  list.innerHTML = "";
  if (!state.glossaries.length) {
    const p = document.createElement("p");
    p.className = "panel-empty";
    p.textContent = "No glossaries yet. Create one to pin exact term translations.";
    list.appendChild(p);
    return;
  }
  for (const g of state.glossaries) {
    const row = document.createElement("div");
    row.className = "glossary-item";

    const info = document.createElement("div");
    info.className = "glossary-info";
    const name = document.createElement("span");
    name.className = "glossary-name";
    name.textContent = g.name;
    const sub = document.createElement("span");
    sub.className = "glossary-sub";
    sub.textContent = pairLabel(g);
    info.append(name, sub);

    const actions = document.createElement("div");
    actions.className = "glossary-actions";
    const edit = document.createElement("button");
    edit.className = "link";
    edit.textContent = "Edit";
    edit.addEventListener("click", () => openGlossaryEditor(g));
    const del = document.createElement("button");
    del.className = "link danger";
    del.textContent = "Delete";
    del.addEventListener("click", async () => {
      if (gState.confirmDeleteId !== g.glossary_id) {
        gState.confirmDeleteId = g.glossary_id;
        del.textContent = "Confirm delete";
        setTimeout(() => {
          if (gState.confirmDeleteId === g.glossary_id) {
            gState.confirmDeleteId = null;
            del.textContent = "Delete";
          }
        }, 3000);
        return;
      }
      gState.confirmDeleteId = null;
      del.disabled = true;
      try {
        await fetchJSON(`/api/glossaries/${g.glossary_id}`, { method: "DELETE" });
        showStatus(`Glossary “${g.name}” deleted.`, "info");
        await loadGlossaries();
      } catch (err) {
        showStatus(err.message, "error");
        del.disabled = false;
        del.textContent = "Delete";
      }
    });
    actions.append(edit, del);
    row.append(info, actions);
    list.appendChild(row);
  }
}

function editorError(message) {
  const el = $("glossary-editor-error");
  el.textContent = message;
  el.hidden = !message;
}

function parseEntryLines(text) {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => {
      const sep = l.includes("\t") ? "\t" : ",";
      const i = l.indexOf(sep);
      return i < 0
        ? { s: l.trim(), t: "" }
        : { s: l.slice(0, i).trim(), t: l.slice(i + 1).trim() };
    });
}

function addEntryRow(s = "", t = "") {
  const row = document.createElement("div");
  row.className = "entry-row";
  const src = document.createElement("input");
  src.className = "entry-source";
  src.placeholder = "Source term";
  src.maxLength = 500;
  src.value = s;
  const tgt = document.createElement("input");
  tgt.className = "entry-target";
  tgt.placeholder = "Exact translation";
  tgt.maxLength = 500;
  tgt.value = t;
  const rm = document.createElement("button");
  rm.className = "icon-btn entry-remove";
  rm.setAttribute("aria-label", "Remove entry");
  rm.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5 5 15"/></svg>';
  rm.addEventListener("click", () => {
    row.remove();
    if (!$("entries-rows").children.length) addEntryRow();
  });
  row.append(src, tgt, rm);
  $("entries-rows").appendChild(row);
}

function renderEntryRows(entries) {
  $("entries-rows").innerHTML = "";
  if (!entries.length) addEntryRow();
  else for (const e of entries) addEntryRow(e.s, e.t);
}

function rowsToTsv() {
  return Array.from($("entries-rows").children)
    .map((row) => ({
      s: row.querySelector(".entry-source").value.trim(),
      t: row.querySelector(".entry-target").value.trim(),
    }))
    .filter((e) => e.s || e.t)
    .map((e) => `${e.s}\t${e.t}`)
    .join("\n");
}

function setBulkMode(bulk) {
  if (bulk === gState.bulk) return;
  if (bulk) {
    $("entries-bulk").value = rowsToTsv();
    $("entries-rows").hidden = true;
    $("entry-add").hidden = true;
    $("entries-bulk").hidden = false;
    $("entries-bulk-toggle").textContent = "Row edit";
    $("entries-bulk").focus();
  } else {
    renderEntryRows(parseEntryLines($("entries-bulk").value));
    $("entries-bulk").hidden = true;
    $("entries-rows").hidden = false;
    $("entry-add").hidden = false;
    $("entries-bulk-toggle").textContent = "Bulk edit";
  }
  gState.bulk = bulk;
}

function collectEntries() {
  const entries = gState.bulk
    ? parseEntryLines($("entries-bulk").value)
    : Array.from($("entries-rows").children)
        .map((row) => ({
          s: row.querySelector(".entry-source").value.trim(),
          t: row.querySelector(".entry-target").value.trim(),
        }))
        .filter((e) => e.s || e.t);
  const half = entries.find((e) => !e.s || !e.t);
  if (half) {
    editorError(`Fill both sides of “${half.s || half.t}”, or remove the row.`);
    return null;
  }
  const seen = new Set();
  for (const e of entries) {
    const key = e.s.toLowerCase();
    if (seen.has(key)) {
      editorError(`Duplicate source term “${e.s}”. Each term may appear once.`);
      return null;
    }
    seen.add(key);
  }
  if (!entries.length) {
    editorError("Add at least one entry.");
    return null;
  }
  return entries;
}

async function loadEntriesForPair(g, d) {
  gState.pair = { source_lang: d.source_lang, target_lang: d.target_lang };
  $("glossary-source").value = d.source_lang;
  $("glossary-target").value = d.target_lang;
  try {
    const data = await fetchJSON(
      `/api/glossaries/${g.glossary_id}/entries?source_lang=${encodeURIComponent(d.source_lang)}&target_lang=${encodeURIComponent(d.target_lang)}`
    );
    const entries = data.dictionaries?.[0]?.entries || "";
    gState.originalEntries = entries.replace(/\r/g, "").trim();
    renderEntryRows(parseEntryLines(entries));
    $("entries-bulk").value = entries;
  } catch (err) {
    editorError(err.message);
  }
}

function openGlossaryEditor(g = null) {
  $("glossary-list-view").hidden = true;
  $("glossary-editor").hidden = false;
  editorError("");
  gState.editing = g;
  gState.bulk = false;
  $("entries-bulk").hidden = true;
  $("entries-rows").hidden = false;
  $("entry-add").hidden = false;
  $("entries-bulk-toggle").textContent = "Bulk edit";
  $("glossary-name").value = g ? g.name : "";
  $("glossary-save").disabled = false;

  const dicts = g ? g.dictionaries || [] : [];
  const multi = dicts.length > 1;
  $("glossary-dict-field").hidden = !multi;
  $("glossary-source").disabled = !!g;
  $("glossary-target").disabled = !!g;

  if (g) {
    if (multi) {
      const sel = $("glossary-dict-select");
      sel.innerHTML = "";
      dicts.forEach((d, i) => {
        const opt = document.createElement("option");
        opt.value = String(i);
        opt.textContent = `${d.source_lang.toUpperCase()} → ${d.target_lang.toUpperCase()} · ${d.entry_count} entries`;
        sel.appendChild(opt);
      });
      sel.onchange = () => loadEntriesForPair(g, dicts[Number(sel.value)]);
    }
    loadEntriesForPair(g, dicts[0]);
  } else {
    gState.pair = null;
    gState.originalEntries = "";
    $("glossary-source").value = rootOf(sourceSelect.value) || "en";
    $("glossary-target").value = rootOf(targetSelect.value) || "de";
    renderEntryRows([]);
    $("entries-bulk").value = "";
    $("glossary-name").focus();
  }
}

async function saveGlossary() {
  if (gState.saving) return;
  const name = $("glossary-name").value.trim();
  if (!name) {
    editorError("Give the glossary a name.");
    return;
  }
  const entries = collectEntries();
  if (!entries) return;
  const tsv = entries.map((e) => `${e.s}\t${e.t}`).join("\n");
  const source = $("glossary-source").value;
  const target = $("glossary-target").value;

  gState.saving = true;
  $("glossary-save").disabled = true;
  editorError("");
  try {
    if (!gState.editing) {
      await postJSON("/api/glossaries", {
        name,
        dictionaries: [{
          source_lang: source,
          target_lang: target,
          entries: tsv,
          entries_format: "tsv",
        }],
      });
    } else {
      const g = gState.editing;
      if (name !== g.name) {
        await fetchJSON(`/api/glossaries/${g.glossary_id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
      }
      if (tsv !== gState.originalEntries) {
        await fetchJSON(`/api/glossaries/${g.glossary_id}/dictionaries`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            source_lang: gState.pair.source_lang,
            target_lang: gState.pair.target_lang,
            entries: tsv,
            entries_format: "tsv",
          }),
        });
      }
    }
    await loadGlossaries();
    showGlossaryListView();
    showStatus(`Glossary “${name}” saved.`, "success");
  } catch (err) {
    editorError(err.message);
  } finally {
    gState.saving = false;
    $("glossary-save").disabled = false;
  }
}

/* ---------- documents ---------- */

function formatBytes(n) {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

function docExt(name) {
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : name.slice(i).toLowerCase();
}

function resetDocResult() {
  state.docJob = null;
  state.docDone = false;
  state.docDownloaded = false;
  $("doc-status").hidden = true;
  $("doc-result").hidden = true;
  $("doc-resume").hidden = true;
  $("doc-progress-fill").style.width = "0%";
}

function setDocFile(file) {
  if (!file) return;
  const ext = docExt(file.name);
  if (!DOC_EXTS.has(ext)) {
    showStatus(`Unsupported file type “${ext || file.name}”.`, "error");
    return;
  }
  if (file.size > DOC_MAX_BYTES) {
    showStatus("File is larger than 10 MB.", "error");
    return;
  }
  if (file.size === 0) {
    showStatus("The file is empty.", "error");
    return;
  }
  state.docFile = file;
  resetDocResult();
  $("doc-drop").hidden = true;
  $("doc-file").hidden = false;
  $("doc-file-name").textContent = file.name;
  $("doc-file-size").textContent = formatBytes(file.size);

  const cost = $("doc-cost");
  cost.classList.remove("warn");
  if (DOC_MIN_BILL_EXTS.has(ext)) {
    cost.textContent = "This format bills a minimum of 50,000 characters per file, even if shorter.";
    cost.classList.add("warn");
  } else {
    cost.textContent = "Estimating character count…";
    file.text().then((text) => {
      if (state.docFile !== file) return;
      cost.textContent = `≈ ${text.length.toLocaleString()} characters will be billed (exact count for text formats).`;
    }).catch(() => {
      if (state.docFile !== file) return;
      cost.textContent = "Billed by exact character count.";
    });
  }
  hideStatus();
}

function clearDocFile() {
  state.docFile = null;
  resetDocResult();
  $("doc-file").hidden = true;
  $("doc-drop").hidden = false;
  $("doc-file-input").value = "";
}

function setDocStatus(text, pct) {
  $("doc-status").hidden = false;
  $("doc-status-text").textContent = text;
  const fill = $("doc-progress-fill");
  if (pct == null) {
    fill.style.width = "0%";
  } else {
    fill.style.width = `${pct}%`;
  }
  fill.classList.toggle("pulse", pct != null && pct > 0 && pct < 100);
}

function showDocResult(billed) {
  $("doc-status").hidden = true;
  $("doc-result").hidden = false;
  $("doc-result-name").textContent = state.docJob.name;
  $("doc-result-meta").textContent =
    billed != null ? `${billed.toLocaleString()} characters billed` : "";
  const btn = $("doc-download");
  btn.disabled = false;
  btn.querySelector("span").textContent = "Download translated file";
}

async function pollDocument() {
  const job = state.docJob;
  state.docPolling = true;
  $("doc-resume").hidden = true;
  setDocStatus("Queued…", 12);
  while (!state.cancelled && state.mode === "documents") {
    await sleep(2000);
    if (state.cancelled || state.mode !== "documents") break;
    let st;
    try {
      st = await postJSON(`/api/document/${job.id}/status`, { document_key: job.key });
    } catch (err) {
      state.docPolling = false;
      showStatus(err.message, "error");
      setDocStatus("Status check failed.", null);
      $("doc-resume").hidden = false;
      return;
    }
    if (st.status === "done") {
      state.docDone = true;
      state.docPolling = false;
      showDocResult(st.billed_characters);
      showStatus(MODES.documents.done, "success");
      loadUsage();
      return;
    }
    if (st.status === "error") {
      state.docPolling = false;
      setDocStatus("Translation failed.", null);
      showStatus(st.message || "DeepL could not translate this document.", "error");
      return;
    }
    if (st.status === "translating") {
      const secs = st.seconds_remaining;
      setDocStatus(
        secs != null ? `Translating… about ${secs}s remaining · Esc to stop waiting` : "Translating… · Esc to stop waiting",
        55
      );
    } else {
      setDocStatus("Queued…", 18);
    }
  }
  state.docPolling = false;
  setDocStatus("Waiting paused — the translation continues on DeepL's side.", null);
  $("doc-resume").hidden = false;
  showStatus("Stopped waiting. “Check status again” resumes.", "info");
}

async function runDocument() {
  if (!state.docFile) {
    showStatus("Choose a document first.", "error");
    return;
  }
  if (!targetSelect.value) {
    showStatus("Pick a target language.", "error");
    return;
  }
  if (state.glossaryId && !sourceSelect.value) {
    showStatus("Pick a source language when using a glossary with documents.", "error");
    return;
  }
  if (!instructionsValid()) return;

  state.cancelled = false;
  setRunning(true);
  hideStatus();
  resetDocResult();
  setDocStatus("Uploading…", 5);

  const form = new FormData();
  form.append("file", state.docFile);
  form.append("target_lang", targetSelect.value);
  if (sourceSelect.value) form.append("source_lang", sourceSelect.value);
  if (state.formality !== "default") form.append("formality", state.formality);
  if (state.glossaryId) form.append("glossary_id", state.glossaryId);
  const lines = instructionLines();
  if (lines.length) form.append("custom_instructions", JSON.stringify(lines));

  try {
    const data = await fetchJSON("/api/document", { method: "POST", body: form });
    state.docJob = {
      id: data.document_id,
      key: data.document_key,
      name: state.docFile.name,
      target: targetSelect.value,
    };
    await pollDocument();
  } catch (err) {
    showStatus(err.message, "error");
    $("doc-status").hidden = true;
  } finally {
    setRunning(false);
    loadUsage();
  }
}

async function resumeDocPoll() {
  if (!state.docJob || state.docDone || state.docPolling) return;
  state.cancelled = false;
  setRunning(true);
  try {
    await pollDocument();
  } finally {
    setRunning(false);
  }
}

async function downloadDocument() {
  const job = state.docJob;
  if (!job || state.docDownloaded) return;
  const btn = $("doc-download");
  btn.disabled = true;
  try {
    let resp = await fetch(`/api/document/${job.id}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ document_key: job.key }),
    });
    if (resp.status === 401) {
      await requireLogin();
      resp = await fetch(`/api/document/${job.id}/result`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ document_key: job.key }),
      });
    }
    if (!resp.ok) {
      const data = await resp.json().catch(() => ({}));
      throw new Error(data.detail || `Download failed (${resp.status})`);
    }
    const blob = await resp.blob();
    // DeepL names results after the document ID; restore a meaningful name.
    const ext = docExt(job.name);
    const base = ext ? job.name.slice(0, -ext.length) : job.name;
    const filename = `${base}_${job.target || "translated"}${ext}`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    state.docDownloaded = true;
    btn.querySelector("span").textContent = "Downloaded";
    showStatus("File downloaded — DeepL has deleted its copy.", "success");
  } catch (err) {
    showStatus(err.message, "error");
    btn.disabled = false;
  }
}

/* ---------- files (text extraction) ---------- */

async function handleFile(file) {
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    showStatus("File is larger than 10 MB.", "error");
    return;
  }
  const form = new FormData();
  form.append("file", file);
  showStatus("Extracting text…", "info");
  try {
    const data = await fetchJSON("/api/upload", { method: "POST", body: form });
    inputText.value = data.text;
    updateCharCount();
    $("file-name").textContent = data.filename;
    $("file-chip").hidden = false;
    showStatus("File loaded. Review the text, then run.", "success");
  } catch (err) {
    showStatus(err.message, "error");
  }
}

function updateCharCount() {
  charCount.textContent = `${inputText.value.length.toLocaleString()} characters`;
}

/* ---------- swap / copy / download ---------- */

function asSource(code, map) {
  // Variants (es-419, en-US…) are target-only; their base language is the source.
  const key = code.toLowerCase();
  if (map[key]?.usable_as_source) return code;
  const base = key.split("-")[0];
  return map[base]?.usable_as_source ? base : null;
}

function asTarget(code, map) {
  const key = code.toLowerCase();
  if (map[key]?.usable_as_target) return code;
  const fallback = { en: "en-US", pt: "pt-PT", zh: "zh-Hans" }[key];
  return fallback && map[fallback.toLowerCase()]?.usable_as_target ? fallback : null;
}

function swapLanguages() {
  if (state.mode !== "translate" && state.mode !== "documents") return;
  const map = currentMap();
  const src = sourceSelect.value;
  const tgt = targetSelect.value;
  if (!tgt) return;
  const detected = state.mode === "translate" ? state.lastDetected : null;
  if (!src && !detected) {
    showStatus("Translate once with auto-detect, then swap works both ways.", "info");
    return;
  }
  const newSource = asSource(tgt, map);
  const newTarget = asTarget(src || detected, map);
  if (!newSource || !newTarget) {
    showStatus("These languages cannot be swapped.", "error");
    return;
  }
  sourceSelect.value = newSource;
  targetSelect.value = newTarget;
  const prefix = state.mode === "documents" ? "doc" : "";
  localStorage.setItem(prefix ? "docSourceLang" : "sourceLang", sourceSelect.value);
  localStorage.setItem(prefix ? "docTargetLang" : "targetLang", targetSelect.value);
  $("swap-btn").classList.toggle("spun");
  updateFeatureGating();
  rebuildGlossaryPicker();
}

function copyOutput() {
  if (!outputText.value) return;
  navigator.clipboard.writeText(outputText.value).then(
    () => {
      copyBtn.classList.add("copied");
      copyBtn.querySelector("span").textContent = "Copied";
      setTimeout(() => {
        copyBtn.classList.remove("copied");
        copyBtn.querySelector("span").textContent = "Copy";
      }, 1500);
    },
    () => showStatus("Could not copy to clipboard.", "error")
  );
}

function downloadOutput() {
  if (!outputText.value) return;
  const blob = new Blob([outputText.value], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = MODES[state.mode].file;
  a.click();
  URL.revokeObjectURL(url);
}

/* ---------- wiring ---------- */

document.querySelectorAll(".mode").forEach((btn) =>
  btn.addEventListener("click", () => setMode(btn.dataset.mode))
);

document.querySelectorAll("#formality-seg button").forEach((btn) =>
  btn.addEventListener("click", () => setFormality(btn.dataset.formality))
);
document.querySelectorAll("#quality-seg button").forEach((btn) =>
  btn.addEventListener("click", () => setModel(btn.dataset.model))
);
document.querySelectorAll("#style-seg button").forEach((btn) =>
  btn.addEventListener("click", () => setWritingStyle(btn.dataset.style))
);
document.querySelectorAll("#tone-seg button").forEach((btn) =>
  btn.addEventListener("click", () => setTone(btn.dataset.tone))
);

sourceSelect.addEventListener("change", () => {
  localStorage.setItem(
    state.mode === "documents" ? "docSourceLang" : "sourceLang",
    sourceSelect.value
  );
  rebuildGlossaryPicker();
});
targetSelect.addEventListener("change", () => {
  localStorage.setItem(
    state.mode === "documents" ? "docTargetLang" : "targetLang",
    targetSelect.value
  );
  updateFeatureGating();
  rebuildGlossaryPicker();
});
writeSelect.addEventListener("change", () => {
  localStorage.setItem("writeLang", writeSelect.value);
  updateFeatureGating();
});

$("context-toggle").addEventListener("click", () => {
  const input = $("context-input");
  const open = input.hidden;
  input.hidden = !open;
  $("context-toggle").textContent = open ? "− Remove context" : "+ Add context";
  $("context-toggle").setAttribute("aria-expanded", String(open));
  if (open) input.focus();
  else input.value = "";
});

$("instructions-toggle").addEventListener("click", () =>
  setInstructionsOpen(!state.instructionsOpen)
);
$("instructions-input").addEventListener("input", () => {
  localStorage.setItem("instructionsDraft", $("instructions-input").value);
  updateInstructCount();
});
$("preset-select").addEventListener("change", (e) => {
  if (e.target.value) applyPreset(e.target.value);
  else $("preset-delete").disabled = true;
});
$("preset-save").addEventListener("click", startPresetSave);
$("preset-confirm").addEventListener("click", confirmPresetSave);
$("preset-name").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); confirmPresetSave(); }
  if (e.key === "Escape") { e.stopPropagation(); cancelPresetSave(); }
});
$("preset-delete").addEventListener("click", deleteSelectedPreset);

$("glossary-select").addEventListener("change", (e) => {
  state.glossaryId = e.target.value;
  localStorage.setItem("glossaryId", state.glossaryId);
});
$("glossary-manage").addEventListener("click", openGlossaryPanel);
$("glossary-close").addEventListener("click", closeGlossaryPanel);
$("glossary-overlay").addEventListener("click", closeGlossaryPanel);
$("glossary-new").addEventListener("click", () => openGlossaryEditor(null));
$("glossary-cancel").addEventListener("click", showGlossaryListView);
$("glossary-save").addEventListener("click", saveGlossary);
$("entry-add").addEventListener("click", () => addEntryRow());
$("entries-bulk-toggle").addEventListener("click", () => setBulkMode(!gState.bulk));

runBtn.addEventListener("click", run);
$("swap-btn").addEventListener("click", swapLanguages);
clearBtn.addEventListener("click", () => {
  if (state.mode === "documents") {
    clearDocFile();
    hideStatus();
    return;
  }
  inputText.value = "";
  $("context-input").value = "";
  $("file-chip").hidden = true;
  resetOutput();
  updateCharCount();
  hideStatus();
});
copyBtn.addEventListener("click", copyOutput);
downloadBtn.addEventListener("click", downloadOutput);
inputText.addEventListener("input", updateCharCount);
loginForm.addEventListener("submit", (e) => { e.preventDefault(); attemptLogin(); });

$("upload-btn").addEventListener("click", () => $("file-input").click());
$("file-input").addEventListener("change", (e) => {
  handleFile(e.target.files[0]);
  e.target.value = "";
});
$("file-remove").addEventListener("click", () => { $("file-chip").hidden = true; });

const sourceSide = $("source-side");
const dropOverlay = $("drop-overlay");
let dragDepth = 0;
sourceSide.addEventListener("dragenter", (e) => {
  e.preventDefault();
  dragDepth += 1;
  dropOverlay.hidden = false;
});
sourceSide.addEventListener("dragover", (e) => e.preventDefault());
sourceSide.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropOverlay.hidden = true;
});
sourceSide.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.hidden = true;
  handleFile(e.dataTransfer.files[0]);
});

const docDrop = $("doc-drop");
docDrop.addEventListener("click", () => $("doc-file-input").click());
docDrop.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    $("doc-file-input").click();
  }
});
$("doc-file-input").addEventListener("change", (e) => {
  setDocFile(e.target.files[0]);
  e.target.value = "";
});
$("doc-file-remove").addEventListener("click", clearDocFile);
$("doc-resume").addEventListener("click", resumeDocPoll);
$("doc-download").addEventListener("click", downloadDocument);
let docDragDepth = 0;
docDrop.addEventListener("dragenter", (e) => {
  e.preventDefault();
  docDragDepth += 1;
  docDrop.classList.add("over");
});
docDrop.addEventListener("dragover", (e) => e.preventDefault());
docDrop.addEventListener("dragleave", () => {
  docDragDepth = Math.max(0, docDragDepth - 1);
  if (docDragDepth === 0) docDrop.classList.remove("over");
});
docDrop.addEventListener("drop", (e) => {
  e.preventDefault();
  docDragDepth = 0;
  docDrop.classList.remove("over");
  setDocFile(e.dataTransfer.files[0]);
});

document.addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.key === "Enter") { e.preventDefault(); run(); return; }
  if (e.altKey && !e.ctrlKey && !e.shiftKey) {
    const key = e.key.toLowerCase();
    if (key === "s") { e.preventDefault(); swapLanguages(); }
    else if (key === "c") { e.preventDefault(); copyOutput(); }
    return;
  }
  if (e.key === "Escape") {
    if (!$("glossary-panel").hidden) closeGlossaryPanel();
    else if (state.running) stopRun();
    else hideStatus();
  }
});

/* ---------- init ---------- */

(async () => {
  setModel(state.modelType);
  $("instructions-input").value = localStorage.getItem("instructionsDraft") || "";
  updateInstructCount();
  rebuildPresetSelect();
  if (state.instructionsOpen) {
    $("instruct-row").hidden = false;
    $("instructions-toggle").textContent = "− Instructions";
    $("instructions-toggle").setAttribute("aria-expanded", "true");
  }
  try {
    const health = await fetchJSON("/api/health");
    if (!health.api_key_configured) {
      showStatus(
        "DeepL API key not found. Add it to the .env file (DEEPL_API_KEY=your-key:fx) and restart the server.",
        "error"
      );
      return;
    }
    if (health.auth_required && !health.authenticated) await requireLogin();
  } catch {}
  await Promise.all([loadLanguages(), loadUsage(), loadGlossaries()]);
})();