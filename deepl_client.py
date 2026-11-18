import os
import re
import time

import httpx
from dotenv import load_dotenv

load_dotenv()

API_KEY = os.environ.get("DEEPL_API_KEY", "").strip()
BASE_URL = "https://api-free.deepl.com"

MAX_CHUNK_CHARS = 20_000
# The Write API limits the whole request body to 10 KiB; stay well under it.
WRITE_MAX_CHUNK_CHARS = 8_000
MAX_RETRIES = 5
RETRY_STATUSES = {429, 500, 503, 529}


class DeepLError(Exception):
    pass


def _headers():
    return {"Authorization": f"DeepL-Auth-Key {API_KEY}"}


def _request(method, path, **kwargs):
    if not API_KEY:
        raise DeepLError(
            "DeepL API key is not set. Add it to the .env file as "
            "DEEPL_API_KEY=your-key:fx"
        )
    url = f"{BASE_URL}{path}"
    delay = 0.5
    for attempt in range(MAX_RETRIES + 1):
        try:
            with httpx.Client(timeout=30.0) as client:
                resp = client.request(method, url, headers=_headers(), **kwargs)
        except httpx.HTTPError as exc:
            if attempt < MAX_RETRIES:
                time.sleep(delay)
                delay *= 2
                continue
            raise DeepLError(f"Network error while contacting DeepL: {exc}") from exc

        trace_id = resp.headers.get("X-Trace-ID", "n/a")
        if resp.status_code == 200:
            return resp.json()

        if resp.status_code in RETRY_STATUSES and attempt < MAX_RETRIES:
            print(
                f"DeepL responded {resp.status_code} "
                f"(X-Trace-ID={trace_id}); retrying in {delay:.1f}s "
                f"(attempt {attempt + 1}/{MAX_RETRIES})"
            )
            time.sleep(delay)
            delay *= 2
            continue

        try:
            message = resp.json().get("message", resp.text)
        except Exception:
            message = resp.text
        raise DeepLError(
            f"DeepL error {resp.status_code} (X-Trace-ID={trace_id}): {message}"
        )
    raise DeepLError("Request failed after exhausting retries")


def languages():
    """Language lists with per-language feature flags (v3, BCP 47 codes)."""
    translate = _request("GET", "/v3/languages", params={"resource": "translate_text"})
    write = _request("GET", "/v3/languages", params={"resource": "write"})
    return translate, write


def usage():
    return _request("GET", "/v2/usage")


def _chunk(text, max_chars=MAX_CHUNK_CHARS):
    paragraphs = [p.strip() for p in re.split(r"\n+", text) if p.strip()]
    chunks = []
    current = []
    size = 0
    for para in paragraphs:
        if len(para) > max_chars:
            if current:
                chunks.append("\n".join(current))
                current, size = [], 0
            for i in range(0, len(para), max_chars):
                chunks.append(para[i : i + max_chars])
            continue
        if current and size + len(para) + 1 > max_chars:
            chunks.append("\n".join(current))
            current, size = [], 0
        current.append(para)
        size += len(para) + 1
    if current:
        chunks.append("\n".join(current))
    return chunks


def _translate_data(chunk, target_lang, source_lang, formality, model_type, context):
    data = {
        "text": [chunk],
        "target_lang": target_lang,
        "split_sentences": "nonewlines",
        "preserve_formatting": True,
        "show_billed_characters": True,
    }
    if source_lang:
        data["source_lang"] = source_lang
    if formality and formality != "default":
        data["formality"] = formality
    if model_type:
        data["model_type"] = model_type
    if context:
        data["context"] = context
    return data


def translate_stream(
    text,
    target_lang,
    source_lang=None,
    formality="default",
    model_type="quality_optimized",
    context=None,
):
    """Yield one event per translated chunk, then a final summary event."""
    chunks = _chunk(text)
    total = len(chunks)
    detected = None
    billed = 0
    model_used = None
    for i, chunk in enumerate(chunks):
        data = _translate_data(
            chunk, target_lang, source_lang, formality, model_type, context
        )
        resp = _request("POST", "/v2/translate", json=data)
        t = (resp.get("translations") or [{}])[0]
        if detected is None:
            detected = t.get("detected_source_language")
        billed += t.get("billed_characters") or 0
        model_used = t.get("model_type_used") or model_used
        yield {"event": "chunk", "index": i, "total": total, "text": t.get("text", "")}
    yield {
        "event": "done",
        "detected_source_language": detected,
        "billed_characters": billed,
        "model_type_used": model_used,
    }


def translate(
    text,
    target_lang,
    source_lang=None,
    formality="default",
    model_type="quality_optimized",
    context=None,
):
    pieces = []
    summary = {}
    for ev in translate_stream(
        text, target_lang, source_lang, formality, model_type, context
    ):
        if ev["event"] == "chunk":
            pieces.append(ev["text"])
        else:
            summary = ev
    return "\n".join(pieces), summary


def write_stream(text, mode="rephrase", target_lang=None, writing_style=None, tone=None):
    """Yield one event per improved chunk, then a final summary event.

    mode is "rephrase" (broad improvement, optional style or tone) or
    "correct" (minimal spelling/grammar fixes). Without an explicit
    target_lang, style/tone use the prefer_ fallback variants because the
    detected language may not support them.
    """
    endpoint = "/v2/write/rephrase" if mode == "rephrase" else "/v2/write/correct"
    chunks = _chunk(text, WRITE_MAX_CHUNK_CHARS)
    total = len(chunks)
    detected = None
    target_language = None
    for i, chunk in enumerate(chunks):
        data = {"text": [chunk]}
        if target_lang:
            data["target_lang"] = target_lang
        if mode == "rephrase":
            if writing_style and writing_style != "default":
                data["writing_style"] = (
                    writing_style if target_lang else f"prefer_{writing_style}"
                )
            elif tone and tone != "default":
                data["tone"] = tone if target_lang else f"prefer_{tone}"
        resp = _request("POST", endpoint, json=data)
        imp = (resp.get("improvements") or [{}])[0]
        if detected is None:
            detected = imp.get("detected_source_language")
        target_language = imp.get("target_language") or target_language
        yield {"event": "chunk", "index": i, "total": total, "text": imp.get("text", "")}
    yield {
        "event": "done",
        "detected_source_language": detected,
        "target_language": target_language,
    }


def write(text, mode="rephrase", target_lang=None, writing_style=None, tone=None):
    pieces = []
    summary = {}
    for ev in write_stream(text, mode, target_lang, writing_style, tone):
        if ev["event"] == "chunk":
            pieces.append(ev["text"])
        else:
            summary = ev
    return "\n".join(pieces), summary
