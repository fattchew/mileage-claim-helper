# Monthly Mileage Claim Helper

A lightweight, privacy-first web app that turns your monthly **Waze screenshots**, **Touch 'n Go statement** (`.xls`/`.xlsx`/`.csv`/`.pdf`), and **parking receipts** (photos or multi-page `.pdf`) into a formatted `MILEAGE CLAIM.xlsx`.

- **Multi-Provider AI Support**: Choose **Google Gemini** (`gemini-4-hydrogen`, **`gemini-helium`**, `gemini-4-neon`, `gemini-4-carbon`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`), **OpenAI / ChatGPT** (`gpt-4.1-mini`, `gpt-4.1`, `gpt-4o-mini`, `gpt-4o`), **Anthropic / Claude** (`claude-sonnet-4-5`, `claude-haiku-4-5`, `claude-opus-4-5`), or any **Custom OpenAI-Compatible** endpoint (e.g. Ollama / OpenRouter) — plus a **Custom Model ID** field.
- **Persistent volume storage (`/data`)**: Per-provider API keys, model choice, Office/House settings (`config.json`), and custom Excel templates (`template.xlsx`) are saved inside `/data`, surviving updates, recreates, and server migrations.
- **Server-side AI proxy**: Vision/PDF calls route through the built-in Node.js 24 server (`POST /api/ai/analyze`) with zero browser CORS errors and zero npm dependencies.
- **Hardened non-root container**: Runs as UID/GID **`568`** (`apps` on TrueNAS SCALE) on `node:24-alpine` (port **`8080`**, unused `npm`/`yarn`/`corepack` stripped) with strict security headers, CSP, offline bundled libraries (JSZip `3.10.1` + patched SheetJS CE `0.20.3`), and a built-in `/healthz` healthcheck.

## Run from Docker Hub

```bash
docker run -d --name mileage-claim-helper \
  -p 8765:8080 \
  -v /path/to/mileage-data:/data \
  --restart unless-stopped \
  fattchew/mileage-claim-helper:latest
```

### TrueNAS SCALE GUI (Install via YAML)

1. Create a dataset/folder on TrueNAS for persistent config (e.g. `/mnt/<your-pool>/apps/mileage-claim-helper`) with the **Apps** preset so UID `568` / GID `568` (`apps`) has Read/Write access.
2. Go to **Apps → Discover Apps → ⋮ → Install via YAML**, name it `mileage-claim-helper`, and paste:

```yaml
services:
  mileage-claim-helper:
    image: fattchew/mileage-claim-helper:latest
    restart: unless-stopped
    ports:
      - "8765:8080"
    volumes:
      - /mnt/<your-pool>/apps/mileage-claim-helper:/data
```

> **Security note**: Plain HTTP is fine on a private home LAN. If you expose this app beyond your local network, put it behind HTTPS (e.g. a reverse proxy with TLS). Treat `/data/config.json` as sensitive since it stores your API keys (`0600` file permissions).

Then open `http://<your-truenas-ip>:8765`, click **⚙ Settings**, and configure:
- Your **AI Provider** (Gemini / OpenAI / Claude / Custom), **Model** (or Custom Model ID), and **API Key** *(each provider's key is saved separately so you can switch anytime!)*
- Your **Office Name** & Waze keywords (e.g. `Work`)
- Your **House Name** & Waze keywords (e.g. `Home`)
- *(Optional)* Upload your custom `.xlsx` template — saved permanently to `/data/template.xlsx`!

## Supported AI Providers & Models

| Provider | Preset Models | Images + PDFs |
|---|---|---|
| **Google Gemini** | `gemini-4-hydrogen` *(default)*, `gemini-helium`, `gemini-4-neon`, `gemini-4-carbon`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, + Custom ID | Yes (images + PDFs) |
| **OpenAI (ChatGPT)** | `gpt-4.1-mini` *(default)*, `gpt-4.1`, `gpt-4o-mini`, `gpt-4o`, + Custom ID | Yes (images + PDFs) |
| **Anthropic (Claude)** | `claude-sonnet-4-5` *(default)*, `claude-haiku-4-5`, `claude-opus-4-5`, + Custom ID | Yes (images + PDFs) |
| **Custom OpenAI-Compatible** | Any Base URL + Model ID *(e.g. Ollama, OpenRouter)* | Images *(PDFs depend on server)* |

## Environment Variables (Optional Defaults)

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8080` | Internal HTTP server port |
| `DATA_DIR` | `/data` | Persistent directory for `config.json` and `template.xlsx` |
| `AI_PROVIDER` | `gemini` | Default provider (`gemini`, `openai`, `anthropic`, `custom`) |
| `AI_MODEL` / `GEMINI_MODEL` | `gemini-4-hydrogen` | Default model ID |
| `GEMINI_API_KEY` | *(empty)* | Default Gemini API key (`AQ.Ab...` or `AIza...`) |
| `OPENAI_API_KEY` | *(empty)* | Default OpenAI API key (`sk-...`) |
| `ANTHROPIC_API_KEY` | *(empty)* | Default Anthropic API key (`sk-ant-...`) |
| `CUSTOM_BASE_URL` | *(empty)* | Base URL for custom OpenAI-compatible server (e.g. `http://host:11434/v1`) |
| `CUSTOM_API_KEY` | *(empty)* | Optional API key for custom OpenAI-compatible server |
| `OFFICE_NAME` | `My Office` | Default office name written into Excel |
| `OFFICE_KEYWORDS` | `Work, Office` | Default Waze keywords matching office |
| `HOUSE_NAME` | `My Home` | Default home name written into Excel |
| `HOUSE_KEYWORDS` | `Home` | Default Waze keywords matching home |

*Settings saved in the web UI (`/data/config.json`) always take precedence over environment variable defaults. Existing `v1.2.0` configs migrate automatically with zero data loss.*

## Migrating or Backing Up

Back up your mounted `/data` folder (`config.json` and optional `template.xlsx`). To move to a new server, copy that folder over, mount it to `/data` (writable by UID `568`), and start the container — all settings and your custom template are immediately restored.

> Versioned image tags (for example `fattchew/mileage-claim-helper:1.3.1`) are published alongside `:latest` for reproducible deployments.

## Source Code

GitHub repository: https://github.com/fattchew/mileage-claim-helper

## License

Released under **MIT No Attribution ([MIT-0](https://github.com/fattchew/mileage-claim-helper/blob/main/LICENSE))** — free to use, modify, redistribute, and use commercially with no restrictions and no attribution required. Bundled third-party libraries remain under their original permissive licenses; see [THIRD_PARTY_NOTICES.md](https://github.com/fattchew/mileage-claim-helper/blob/main/THIRD_PARTY_NOTICES.md).

## Changelog

Full history: [CHANGELOG.md](https://github.com/fattchew/mileage-claim-helper/blob/main/CHANGELOG.md)

- **v1.3.1 (2026-12-28)** — Security hardening: upgraded base image from `node:22-alpine` to **`node:24-alpine`**, added `apk upgrade --no-cache` for latest Alpine security patches, and stripped unused bundled `npm`/`yarn`/`corepack` to eliminate Critical base-image CVEs and shrink image size.
- **v1.3.0 (2026-12-28)** — Added multi-provider AI support via server-side proxy (`POST /api/ai/analyze`): **Google Gemini** (`gemini-4-hydrogen`, `gemini-helium`, `gemini-4-neon`, `gemini-4-carbon`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`), **OpenAI / ChatGPT**, **Anthropic / Claude**, **Custom OpenAI-Compatible** endpoints, Custom Model IDs, and per-provider saved API keys. Updated API key placeholder for `AQ.Ab...` keys.
- **v1.2.0 (2026-12-28)** — Added persistent `/data` volume storage (`config.json` + custom `template.xlsx`) via a zero-dependency Node.js 22 HTTP server (`server.mjs`), optional environment variable defaults, TrueNAS UID `568` (`apps`) support, and `/healthz` healthcheck.
- **v1.1.0 (2026-12-28)** — **Breaking:** switched to non-root container (port `80` → **`8080`**). Bundled patched SheetJS CE `0.20.3` & JSZip `3.10.1` offline, added CSP/security headers & `HEALTHCHECK`, scrubbed Excel template metadata, pinned GitHub Actions to commit SHAs, added monthly rebuilds, and enabled versioned Docker tags.
- **v1.0.0 (2026-12-15)** — Initial public release.
