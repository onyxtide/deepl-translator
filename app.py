import json
import os
import pathlib
import secrets
import time
from typing import Literal

from fastapi import FastAPI, File, HTTPException, UploadFile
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

_languages_cache = {"translate": None, "write": None}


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
def health():
    return {
        "status": "ok",
        "api_key_configured": bool(deepl_client.API_KEY),
        "auth_required": bool(APP_PASSWORD),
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
            translate, write = deepl_client.languages()
            _languages_cache["translate"] = translate
            _languages_cache["write"] = write
    except deepl_client.DeepLError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    return {
        "translate": _languages_cache["translate"],
        "write": _languages_cache["write"],
    }


@app.get("/api/usage")
def get_usage():
    try:
        return deepl_client.usage()
    except deepl_client.DeepLError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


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
    else:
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


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="root")
