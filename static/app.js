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
};

const state = {
  mode: "translate",
  translateLangs: [],
  writeLangs: [],
  byCode: {},
  writeByCode: {},
  lastDetected: null,
  running: false,
  cancelled: false,
  controller: null,
  formality: "default",
  modelType: localStorage.getItem("modelType") || "quality_optimized",
  writingStyle: "default",
  tone: "default",
};

let loginResolver = null;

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

async function loadLanguages() {
  try {
    const data = await fetchJSON("/api/languages");
    state.translateLangs = data.translate || [];
    state.writeLangs = data.write || [];
    state.byCode = Object.fromEntries(state.translateLangs.map((l) => [l.lang.toLowerCase(), l]));
    state.writeByCode = Object.fromEntries(state.writeLangs.map((l) => [l.lang.toLowerCase(), l]));

    fillSelect(sourceSelect, state.translateLangs.filter((l) => l.usable_as_source), {
      autoLabel: "Auto-detect",
      selected: localStorage.getItem("sourceLang") || "",
    });
    fillSelect(targetSelect, state.translateLangs.filter((l) => l.usable_as_target), {
      selected: localStorage.getItem("targetLang") || "es",
    });
    fillSelect(writeSelect, state.writeLangs.filter((l) => l.usable_as_target !== false), {
      autoLabel: "Auto (detect from text)",
      selected: localStorage.getItem("writeLang") || "en-US",
    });
    updateFeatureGating();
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
  // Formality: only when the translate target language supports it.
  const target = state.byCode[targetSelect.value.toLowerCase()];
  const formalityOk = state.mode === "translate" && !!target?.features?.formality;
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
  $("lang-pair").hidden = !isTranslate;
  $("lang-single").hidden = isTranslate;
  $("quality-seg").hidden = !isTranslate;
  $("translate-options").hidden = !isTranslate;
  $("write-options").hidden = mode !== "improve";
  $("correct-note").hidden = mode !== "correct";

  resetOutput();
  updateFeatureGating();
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
  const text = inputText.value.trim();
  if (!text) {
    showStatus("Paste text or upload a file first.", "error");
    return;
  }
  if (state.mode === "translate" && !targetSelect.value) {
    showStatus("Pick a target language.", "error");
    return;
  }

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
  if (state.running && state.controller) {
    state.cancelled = true;
    state.controller.abort();
  }
}

/* ---------- files ---------- */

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

function asSource(code) {
  // Variants (es-419, en-US…) are target-only; their base language is the source.
  const key = code.toLowerCase();
  if (state.byCode[key]?.usable_as_source) return code;
  const base = key.split("-")[0];
  return state.byCode[base]?.usable_as_source ? base : null;
}

function asTarget(code) {
  const key = code.toLowerCase();
  if (state.byCode[key]?.usable_as_target) return code;
  const fallback = { en: "en-US", pt: "pt-PT", zh: "zh-Hans" }[key];
  return fallback && state.byCode[fallback.toLowerCase()]?.usable_as_target ? fallback : null;
}

function swapLanguages() {
  if (state.mode !== "translate") return;
  const src = sourceSelect.value;
  const tgt = targetSelect.value;
  if (!tgt) return;
  const detected = state.lastDetected;
  if (!src && !detected) {
    showStatus("Translate once with auto-detect, then swap works both ways.", "info");
    return;
  }
  const newSource = asSource(tgt);
  const newTarget = asTarget(src || detected);
  if (!newSource || !newTarget) {
    showStatus("These languages cannot be swapped.", "error");
    return;
  }
  sourceSelect.value = newSource;
  targetSelect.value = newTarget;
  localStorage.setItem("sourceLang", sourceSelect.value);
  localStorage.setItem("targetLang", targetSelect.value);
  $("swap-btn").classList.toggle("spun");
  updateFeatureGating();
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

sourceSelect.addEventListener("change", () => localStorage.setItem("sourceLang", sourceSelect.value));
targetSelect.addEventListener("change", () => {
  localStorage.setItem("targetLang", targetSelect.value);
  updateFeatureGating();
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

runBtn.addEventListener("click", run);
$("swap-btn").addEventListener("click", swapLanguages);
clearBtn.addEventListener("click", () => {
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

document.addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.key === "Enter") { e.preventDefault(); run(); return; }
  if (e.altKey && !e.ctrlKey && !e.shiftKey) {
    const key = e.key.toLowerCase();
    if (key === "s") { e.preventDefault(); swapLanguages(); }
    else if (key === "c") { e.preventDefault(); copyOutput(); }
    return;
  }
  if (e.key === "Escape") {
    if (state.running) stopRun();
    else hideStatus();
  }
});

/* ---------- init ---------- */

(async () => {
  setModel(state.modelType);
  try {
    const health = await fetchJSON("/api/health");
    if (!health.api_key_configured) {
      showStatus(
        "DeepL API key not found. Add it to the .env file (DEEPL_API_KEY=your-key:fx) and restart the server.",
        "error"
      );
      return;
    }
    if (health.auth_required) await requireLogin();
  } catch {}
  await Promise.all([loadLanguages(), loadUsage()]);
})();