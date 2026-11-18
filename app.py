import json
import os
import pathlib
import secrets
import time
from typing import Literal

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import deepl_client
import extractors

app = FastAPI(title="DeepL Article Translator")

STATIC_DIR = pathlib.Path(__file__).parent / "static"

APP_PASSWORD = os.environ.get("APP_PASSWORD", "").strip()
PUBLIC_API_PATHS = {"/api/health", "/api/login"}
_sessions = set()

_languages_cache = {"translate": None, "write": None, "document": None, "glossary": None}

# Extensions accepted by DeepL's /v2/document endpoint.
DOCUMENT_EXTENSIONS = {
    ".docx", ".pptx", ".xlsx", ".xlsm", ".pdf", ".htm", ".html", ".txt",
    ".xlf", ".xliff", ".srt", ".vtt", ".idml", ".xml", ".json", ".yaml",
    ".yml", ".properties", ".strings", ".md", ".markdown", ".dita", ".mif",
    ".zip", ".odt", ".rtf", ".resx", ".jpeg", ".jpg", ".png",
}


class TranslateRequest(BaseModel):
    text: str
    target_lang: str | None = None
    source_lang: str | None = None
    mode: Literal["translate", "improve", "correct"] = "translate"
    formality: Literal["default", "more", "less", "prefer_more", "prefer_less"] = "default"
    model_type: Literal["quality_optimized", "latency_optimized"] = "quality_optimized"
    context: str | None = None
    writing_style: Literal["default", "simple", "business", "academic", "casual"] | None = None
    tone: Literal["default", "enthusiastic", "friendly", "confident", "diplomatic"] | None = None
    glossary_id: str | None = None
    custom_instructions: list[str] | None = None


class GlossaryDictionary(BaseModel):
    source_lang: str
    target_lang: str
    entries: str
    entries_format: Literal["tsv", "csv"] = "tsv"


class GlossaryCreateRequest(BaseModel):
    name: str
    dictionaries: list[GlossaryDictionary]


class GlossaryPatchRequest(BaseModel):
    name: str | None = None
    dictionaries: list[GlossaryDictionary] | None = None


class DocumentKeyRequest(BaseModel):
    document_key: str


class LoginRequest(BaseModel):
    password: str


def _is_authenticated(request):
    if not APP_PASSWORD:
        return True
    token = request.cookies.get("session", "")
    return token in _sessions


@app.middleware("http")
async def auth_middleware(request, call_next):
    path = request.url.path
    if (
        path.startswith("/api")
        and path not in PUBLIC_API_PATHS
        and not _is_authenticated(request)
    ):
        return JSONResponse({"detail": "Authentication required"}, status_code=401)
    return await call_next(request)


@app.middleware("http")
async def no_cache_static(request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/static"):
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
    return response


@app.get("/api/health")
def health(request: Request):
    return {
        "status": "ok",
        "api_key_configured": bool(deepl_client.API_KEY),
        "auth_required": bool(APP_PASSWORD),
        "authenticated": _is_authenticated(request),
    }


@app.post("/api/login")
def login(req: LoginRequest):
    if not APP_PASSWORD:
        return {"ok": True}
    if not secrets.compare_digest(req.password, APP_PASSWORD):
        time.sleep(0.5)
        return JSONResponse({"detail": "Invalid password"}, status_code=401)
    token = secrets.token_urlsafe(32)
    _sessions.add(token)
    resp = JSONResponse({"ok": True})
    resp.set_cookie(
        "session", token, httponly=True, samesite="lax", max_age=30 * 24 * 3600
    )
    return resp


@app.get("/api/languages")
def get_languages():
    try:
        if _languages_cache["translate"] is None:
            translate, write, document, glossary = deepl_client.languages()
            _languages_cache["translate"] = translate
            _languages_cache["write"] = write
            _languages_cache["document"] = document
            _languages_cache["glossary"] = glossary
    except deepl_client.DeepLError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    return {
        "translate": _languages_cache["translate"],
        "write": _languages_cache["write"],
        "document": _languages_cache["document"],
        "glossary": _languages_cache["glossary"],
    }


@app.get("/api/usage")
def get_usage():
    try:
        return deepl_client.usage()
    except deepl_client.DeepLError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


def _clean_instructions(instructions):
    """Normalize and validate custom instructions (max 10 x 300 chars)."""
    if not instructions:
        return None
    cleaned = [i.strip() for i in instructions if i and i.strip()]
    if not cleaned:
        return None
    if len(cleaned) > 10:
        raise HTTPException(status_code=400, detail="At most 10 instructions are allowed.")
    if any(len(i) > 300 for i in cleaned):
        raise HTTPException(status_code=400, detail="Each instruction is limited to 300 characters.")
    return cleaned


def _validate_run(req: TranslateRequest):
    if not req.text.strip():
        raise HTTPException(status_code=400, detail="No text provided.")
    if len(req.text) > 500_000:
        raise HTTPException(status_code=400, detail="Text is too long (max 500,000 characters).")
    if req.context and len(req.context) > 5_000:
        raise HTTPException(status_code=400, detail="Context is too long (max 5,000 characters).")
    if req.mode == "translate":
        if not req.target_lang:
            raise HTTPException(status_code=400, detail="Pick a target language.")
        req.custom_instructions = _clean_instructions(req.custom_instructions)
    else:
        if req.glossary_id or req.custom_instructions:
            raise HTTPException(
                status_code=400,
                detail="Glossaries and instructions apply to Translate mode only.",
            )
        if req.writing_style and req.tone and req.writing_style != "default" and req.tone != "default":
            raise HTTPException(status_code=400, detail="Pick a writing style or a tone, not both.")
        if req.mode == "correct" and (
            (req.writing_style and req.writing_style != "default")
            or (req.tone and req.tone != "default")
        ):
            raise HTTPException(status_code=400, detail="Corrections-only mode does not take style or tone.")


def _run_events(req: TranslateRequest):
    if req.mode == "translate":
        yield from deepl_client.translate_stream(
            req.text,
            req.target_lang,
            req.source_lang or None,
            req.formality,
            req.model_type,
            (req.context or "").strip() or None,
            req.glossary_id or None,
            req.custom_instructions,
        )
    else:
        yield from deepl_client.write_stream(
            req.text,
            "rephrase" if req.mode == "improve" else "correct",
            req.target_lang or None,
            req.writing_style,
            req.tone,
        )


@app.post("/api/translate")
def translate(req: TranslateRequest):
    _validate_run(req)
    pieces = []
    summary = {}
    try:
        for ev in _run_events(req):
            if ev["event"] == "chunk":
                pieces.append(ev["text"])
            else:
                summary = ev
    except deepl_client.DeepLError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    summary.pop("event", None)
    return {"text": "\n".join(pieces), **summary}


@app.post("/api/translate/stream")
def translate_stream(req: TranslateRequest):
    _validate_run(req)

    def events():
        try:
            for ev in _run_events(req):
                yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
        except deepl_client.DeepLError as exc:
            yield f"data: {json.dumps({'event': 'error', 'detail': str(exc)}, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/api/upload")
async def upload(file: UploadFile = File(...)):
    filename = file.filename or ""
    ext = pathlib.Path(filename).suffix.lower()
    content = await file.read()
    try:
        text = extractors.extract(ext, content)
    except extractors.ExtractionError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"filename": filename, "text": text}


# ---------- glossary manager ----------


def _validate_dictionary(d: GlossaryDictionary):
    if not d.source_lang.strip() or not d.target_lang.strip():
        raise HTTPException(status_code=400, detail="A dictionary needs a source and target language.")
    if not d.entries.strip():
        raise HTTPException(status_code=400, detail="A dictionary needs at least one entry.")
    if len(d.entries.encode("utf-8")) > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Dictionary entries exceed the 10 MB limit.")


def _validate_glossary_name(name: str):
    name = (name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Give the glossary a name.")
    if len(name.encode("utf-8")) > 1024:
        raise HTTPException(status_code=400, detail="Glossary name is too long (max 1024 bytes).")
    return name


@app.get("/api/glossaries")
def list_glossaries():
    try:
        return {"glossaries": deepl_client.glossaries_list()}
    except deepl_client.DeepLError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@app.post("/api/glossaries")
def create_glossary(req: GlossaryCreateRequest):
    name = _validate_glossary_name(req.name)
    if not req.dictionaries:
        raise HTTPException(status_code=400, detail="Add at least one language pair.")
    for d in req.dictionaries:
        _validate_dictionary(d)
    try:
        return deepl_client.glossary_create(
            name, [d.model_dump() for d in req.dictionaries]
        )
    except deepl_client.DeepLError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@app.get("/api/glossaries/{glossary_id}/entries")
def get_glossary_entries(
    glossary_id: str,
    source_lang: str = Query(...),
    target_lang: str = Query(...),
):
    try:
        return deepl_client.glossary_entries(glossary_id, source_lang, target_lang)
    except deepl_client.DeepLError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@app.patch("/api/glossaries/{glossary_id}")
def patch_glossary(glossary_id: str, req: GlossaryPatchRequest):
    payload = {}
    if req.name is not None:
        payload["name"] = _validate_glossary_name(req.name)
    if req.dictionaries is not None:
        for d in req.dictionaries:
            _validate_dictionary(d)
        payload["dictionaries"] = [d.model_dump() for d in req.dictionaries]
    if not payload:
        raise HTTPException(status_code=400, detail="Nothing to update.")
    try:
        return deepl_client.glossary_patch(glossary_id, payload)
    except deepl_client.DeepLError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@app.put("/api/glossaries/{glossary_id}/dictionaries")
def replace_glossary_dictionary(glossary_id: str, d: GlossaryDictionary):
    _validate_dictionary(d)
    try:
        return deepl_client.glossary_replace_dictionary(glossary_id, d.model_dump())
    except deepl_client.DeepLError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@app.delete("/api/glossaries/{glossary_id}")
def delete_glossary(glossary_id: str):
    try:
        deepl_client.glossary_delete(glossary_id)
    except deepl_client.DeepLError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    return {"ok": True}


# ---------- document translation ----------


@app.post("/api/document")
async def upload_document(
    file: UploadFile = File(...),
    target_lang: str = Form(...),
    source_lang: str = Form(""),
    formality: str = Form("default"),
    glossary_id: str = Form(""),
    custom_instructions: str = Form(""),
):
    filename = file.filename or "document"
    ext = pathlib.Path(filename).suffix.lower()
    if ext not in DOCUMENT_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type “{ext or filename}”. Supported: Word, PDF, "
            "PowerPoint, Excel, HTML, Markdown, text, subtitles, images and more.",
        )
    content = await file.read()
    if len(content) > deepl_client.DOCUMENT_MAX_BYTES:
        raise HTTPException(status_code=400, detail="File is larger than 10 MB.")
    if not content:
        raise HTTPException(status_code=400, detail="The file is empty.")
    if glossary_id and not source_lang:
        raise HTTPException(
            status_code=400,
            detail="Pick a source language when translating a document with a glossary.",
        )
    instructions = None
    if custom_instructions.strip():
        try:
            parsed = json.loads(custom_instructions)
        except json.JSONDecodeError:
            raise HTTPException(status_code=400, detail="Instructions must be a JSON array of strings.")
        if not isinstance(parsed, list) or not all(isinstance(i, str) for i in parsed):
            raise HTTPException(status_code=400, detail="Instructions must be a JSON array of strings.")
        instructions = _clean_instructions(parsed)
    try:
        return deepl_client.document_upload(
            filename,
            content,
            target_lang,
            source_lang or None,
            formality,
            glossary_id or None,
            instructions,
        )
    except deepl_client.DeepLError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@app.post("/api/document/{document_id}/status")
def document_status(document_id: str, req: DocumentKeyRequest):
    try:
        return deepl_client.document_status(document_id, req.document_key)
    except deepl_client.DeepLError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@app.post("/api/document/{document_id}/result")
def document_result(document_id: str, req: DocumentKeyRequest):
    try:
        info, stream = deepl_client.document_result(document_id, req.document_key)
    except deepl_client.DeepLError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    safe_name = info["filename"].replace('"', "'")
    return StreamingResponse(
        stream,
        media_type=info["content_type"],
        headers={
            "Content-Disposition": f'attachment; filename="{safe_name}"',
            "Cache-Control": "no-store",
        },
    )


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="root")
