# DeepL Article Translator

A small web app that translates articles using the **DeepL API free plan**.
Paste text or upload a saved article (`.txt`, `.md`, `.docx`, `.pdf`), pick a
target language, and watch the translation stream in with copy/download
buttons and live quota tracking. It can also **improve** or **correct** text
in the same language via the DeepL Write API.

## Features

- Three modes: **Translate**, **Improve** (rewrite with a writing style or
  tone), **Correct** (minimal spelling/grammar fixes)
- Next-generation **quality model** by default (`model_type=quality_optimized`),
  with a Fast toggle for the classic latency-optimized model
- **Formality** control (formal/informal) shown only for target languages that
  support it
- **Context** field: describe what the text is about to disambiguate terms
  (not billed by DeepL)
- All DeepL languages **including regional variants** (US/British English,
  Latin American Spanish, Brazilian/European Portuguese, Canadian French,
  Swiss German, Simplified/Traditional Chinese) via the v3 languages API
- **Live streaming output**: long articles are chunked and each part appears
  as it finishes, with a progress indicator; Esc cancels and keeps the partial
- Paste text or upload files: `.txt`, `.md`, `.docx`, `.pdf` (drag & drop works)
- Source language auto-detection or manual selection, with language swap
- Per-result **billed character count** and model used; monthly quota bar
- Copy to clipboard and download the result as `.txt`
- Keyboard: `Ctrl+Enter` run, `Alt+S` swap languages, `Alt+C` copy, `Esc` stop
- Handles DeepL rate limits (429/5xx) with exponential backoff

## Requirements

- Python 3.10+
- A DeepL API key ([free plan](https://www.deepl.com/pro-api) — key ends in `:fx`).
  Create your key at <https://www.deepl.com/your-account/keys>.
  Note: your account *subscription number* is not the API key.

## Quick start (Windows)

1. Copy `.env.example` to `.env` and put your key in it:

   ```text
   DEEPL_API_KEY=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx:fx
   ```

2. Double-click `run.bat` — it creates a virtual environment, installs
   dependencies, and starts the server.

3. Open <http://localhost:8010>.

Manual setup:

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python -m uvicorn app:app --host 127.0.0.1 --port 8010
```

## Hosted instance (Cloud Run)

A password-protected instance runs at <https://deepl-translator-923917873816.europe-west1.run.app>.

Deploy your own:

```powershell
gcloud run deploy deepl-translator --source . --region europe-west1 `
  --platform managed --allow-unauthenticated `
  --set-env-vars=DEEPL_API_KEY=YOUR_KEY,APP_PASSWORD=YOUR_PASSWORD
```

Notes:

- The service scales to zero when idle; the first request after idle may take a few seconds.
- Login sessions live in memory and reset when the instance restarts (just log in again).
- The DeepL key and app password are stored as Cloud Run environment variables, never in this repo.

## Security

- Your API key lives **only** in `.env` (gitignored). It is loaded at runtime and
  sent only to `api-free.deepl.com`, never to the browser and never committed.
- A pre-commit hook blocks committing any `.env` file or a key-looking string.

## Free plan notes

- Endpoint: `https://api-free.deepl.com` (the app uses this automatically).
- 1,000,000 characters per usage period.
- The free plan has **no document translation endpoint**, so `.docx`/`.pdf` files
  are converted to plain text locally and translated as text. The output is plain
  text, not a regenerated file.
- Scanned/image-only PDFs (no text layer) cannot be translated — there is no OCR.
- If quota is exhausted, DeepL returns `456 Quota exceeded`; the app shows the
  message directly.
- **Write API on Free:** DeepL's docs currently describe `/v2/write/rephrase` and
  `/v2/write/correct` as Pro-only, but both were verified working with a Free
  key (November 2026). The app therefore offers Improve/Correct modes but
  treats Write as available-may-fail: if DeepL gates it, the error is shown
  plainly and Translate keeps working.
- Write requests are limited to 10 KiB per call; the app chunks Write input at
  8,000 characters (translate chunks at 20,000).

## API endpoints

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET | `/api/health` | Status + whether an API key is configured |
| GET | `/api/languages` | v3 language lists with feature flags: `{translate, write}` |
| GET | `/api/usage` | Character usage for the current period |
| POST | `/api/translate` | JSON: `{text, mode?, target_lang?, source_lang?, formality?, model_type?, context?, writing_style?, tone?}` |
| POST | `/api/translate/stream` | Same body; Server-Sent Events: `chunk` per part, then `done` (or `error`) |
| POST | `/api/upload` | Multipart file upload, returns extracted text |

`mode` is `translate` (default), `improve`, or `correct`. For `improve`, pick
`writing_style` (simple/business/academic/casual) **or** `tone`
(enthusiastic/friendly/confident/diplomatic), not both. Without `target_lang`
in Write modes the language is detected and `prefer_` fallbacks are used.

## License

MIT
