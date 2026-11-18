# DeepL Article Translator

A small web app that translates articles using the **DeepL API free plan**.
Paste text or upload a saved article (`.txt`, `.md`, `.docx`, `.pdf`), pick a
target language, and watch the translation stream in with copy/download
buttons and live quota tracking. It can also **improve** or **correct** text
via the DeepL Write API, translate **whole documents with formatting
preserved**, enforce exact terminology with **glossaries**, and steer tone
and domain with saved **instruction presets**.

## Features

- Four modes: **Translate**, **Improve** (rewrite with a writing style or
  tone), **Correct** (minimal spelling/grammar fixes), **Documents**
  (whole-file translation that keeps the original formatting)
- Next-generation **quality model** by default (`model_type=quality_optimized`),
  with a Fast toggle for the classic latency-optimized model
- **Formality** control (formal/informal) shown only for target languages that
  support it
- **Context** field: describe what the text is about to disambiguate terms
  (not billed by DeepL)
- **Glossary manager**: create, edit and delete glossaries (exact term
  translations per language pair) in a side panel, then apply one to text or
  document translation from the rail. Glossaries live in your DeepL account
  (v3 API, shared with the DeepL website)
- **Custom instructions + presets**: plain-language directions ("use formal
  Sie", "legal terminology") sent with each translation; save named presets
  in your browser (localStorage) and reapply them in one click. Works for
  text and documents
- **Document translation**: upload Word, PDF, PowerPoint, Excel, HTML,
  Markdown, subtitles, images and more (max 10 MB on the free plan); the app
  uploads, polls progress live, and streams the translated file back for
  download. A cost estimate is shown before you run — Office/PDF formats
  bill a **minimum of 50,000 characters per file**
- All DeepL languages **including regional variants** (US/British English,
  Latin American Spanish, Brazilian/European Portuguese, Canadian French,
  Swiss German, Simplified/Traditional Chinese) via the v3 languages API
- **Live streaming output**: long articles are chunked and each part appears
  as it finishes, with a progress indicator; Esc cancels and keeps the partial
- Paste text or upload files for text extraction: `.txt`, `.md`, `.docx`,
  `.pdf` (drag & drop works)
- Source language auto-detection or manual selection, with language swap
- Per-result **billed character count** and model used; quota bar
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
- The current free API plan ("Developer") includes a **one-time total of
  1,000,000 characters that does not reset monthly** (DeepL help center,
  November 2026). Older "API Free" keys had 500,000 characters per month.
  When the allowance is spent, DeepL returns `456 Quota exceeded` and the
  app shows the message directly; upgrading to the paid "Growth" plan is
  the only way to continue.
- **Document translation works on the free key** (verified November 2026,
  despite older docs describing it as Pro-only): upload limits are 10 MB /
  500,000 characters per file. Office/PDF-style formats (`.docx`, `.pptx`,
  `.xlsx`, `.pdf`, `.odt`, `.rtf`, images, …) bill a **minimum of 50,000
  characters per file**; text-like formats (`.txt`, `.md`, `.html`, `.json`,
  subtitles, …) bill their exact character count. The translated result is
  deleted by DeepL after download — download it once and keep it.
- The Documents mode sends files to DeepL's `/v2/document` endpoint and
  returns the translated file with formatting intact. The older "Upload
  file" button in Translate mode still extracts plain text locally
  (`.txt`, `.md`, `.docx`, `.pdf`) for translation as text.
- Scanned/image-only PDFs without a text layer may fail or return little
  text in extraction mode; the Documents mode sends them to DeepL as-is.
- **Glossaries** work on the free key (v3 API): up to 1,000 glossaries per
  account, 10 MB of entries per dictionary. Glossaries apply to root
  languages — an `EN` dictionary covers both `EN-US` and `EN-GB`. Document
  translation with a glossary requires an explicit source language.
- **Write API on Free:** DeepL's docs currently describe `/v2/write/rephrase` and
  `/v2/write/correct` as Pro-only, but both were verified working with a Free
  key (November 2026). The app therefore offers Improve/Correct modes but
  treats Write as available-may-fail: if DeepL gates it, the error is shown
  plainly and Translate keeps working.
- Write requests are limited to 10 KiB per call; the app chunks Write input at
  8,000 characters (translate chunks at 20,000).
- **Instruction presets** are stored in the browser's localStorage only —
  they are a UI convenience, not synced to your DeepL account or other
  devices. The instructions themselves travel with each request
  (`custom_instructions`, max 10 × 300 characters).

## API endpoints

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET | `/api/health` | Status + whether an API key is configured |
| GET | `/api/languages` | v3 language lists with feature flags: `{translate, write, document, glossary}` |
| GET | `/api/usage` | Character usage for the current period |
| POST | `/api/translate` | JSON: `{text, mode?, target_lang?, source_lang?, formality?, model_type?, context?, writing_style?, tone?, glossary_id?, custom_instructions?}` |
| POST | `/api/translate/stream` | Same body; Server-Sent Events: `chunk` per part, then `done` (or `error`) |
| POST | `/api/upload` | Multipart file upload, returns extracted text |
| GET | `/api/glossaries` | List account glossaries with dictionary metadata |
| POST | `/api/glossaries` | JSON: `{name, dictionaries: [{source_lang, target_lang, entries, entries_format?}]}` |
| GET | `/api/glossaries/{id}/entries?source_lang=&target_lang=` | Entries of one dictionary (TSV) |
| PATCH | `/api/glossaries/{id}` | JSON: `{name?, dictionaries?}` — rename / merge entries |
| PUT | `/api/glossaries/{id}/dictionaries` | JSON dictionary — replace one language pair's entries |
| DELETE | `/api/glossaries/{id}` | Delete a glossary |
| POST | `/api/document` | Multipart: `file`, `target_lang`, `source_lang?`, `formality?`, `glossary_id?`, `custom_instructions?` (JSON array string). Returns `{document_id, document_key}` |
| POST | `/api/document/{id}/status` | JSON: `{document_key}` → `{status, billed_characters?, seconds_remaining?, message?}` |
| POST | `/api/document/{id}/result` | JSON: `{document_key}` → streams the translated file (deleted by DeepL afterwards) |

`mode` is `translate` (default), `improve`, or `correct`. For `improve`, pick
`writing_style` (simple/business/academic/casual) **or** `tone`
(enthusiastic/friendly/confident/diplomatic), not both. Without `target_lang`
in Write modes the language is detected and `prefer_` fallbacks are used.
`glossary_id` and `custom_instructions` apply to Translate mode and documents
only; a glossary on a document requires `source_lang`.

## License

MIT
