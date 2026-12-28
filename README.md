# Monthly Mileage Claim Helper

A lightweight, privacy-first web app that turns your monthly **Waze screenshots**, **Touch 'n Go statement** (`.xls`/`.xlsx`/`.csv`/`.pdf`), and **parking receipts** (photos or multi-page `.pdf`) into a formatted `MILEAGE CLAIM.xlsx`.

- **Persistent volume storage (`/data`)**: Settings (`config.json`) and custom Excel templates (`template.xlsx`) are saved inside `/data`, so they survive container updates, recreates, and server migrations—and stay consistent across all your browsers and devices.
- **Hardened non-root container**: Runs as UID/GID **`568`** (`apps` on TrueNAS SCALE) on `node:22-alpine` (port **`8080`**) with strict security headers, CSP, zero npm dependencies, and a built-in `/healthz` healthcheck.
- **Self-hosted / offline libraries**: JSZip (`3.10.1`) and patched SheetJS CE (`0.20.3`) are bundled locally inside the image—no external CDN scripts are loaded.
- **Zero-cloud trip processing**: Waze screenshots, TnG statements, and parking receipts are processed in your browser and sent directly to Gemini API (`store: false`).

## Run from Docker Hub

```bash
docker run -d --name mileage-claim-helper \
  -p 8765:8080 \
  -v /path/to/mileage-data:/data \
  --restart unless-stopped \
  fattchew/mileage-claim-helper:latest
```

### TrueNAS SCALE GUI (Install via YAML)

1. Create a dataset/folder on TrueNAS for persistent config (e.g. `/mnt/<your-pool>/apps/mileage-claim-helper/data`) and make sure the **`apps` user (UID `568` / GID `568`)** has Read/Write access.
2. Go to **Apps → Discover Apps → ⋮ → Install via YAML**, name it `mileage-claim-helper`, and paste:

```yaml
services:
  mileage-claim-helper:
    image: fattchew/mileage-claim-helper:latest
    restart: unless-stopped
    ports:
      - "8765:8080"
    volumes:
      - /mnt/<your-pool>/apps/mileage-claim-helper/data:/data
    # Optional default environment variables (UI edits saved to /data/config.json take priority)
    # environment:
    #   - GEMINI_API_KEY=your_api_key_here
    #   - GEMINI_MODEL=gemini-4-hydrogen
    #   - OFFICE_NAME=My Office
    #   - OFFICE_KEYWORDS=Work, Office
    #   - HOUSE_NAME=My Home
    #   - HOUSE_KEYWORDS=Home
```

> **Security note**: Plain HTTP is fine on a private home LAN. If you expose this app beyond your local network, put it behind HTTPS (e.g. a reverse proxy with TLS). Also treat `/data/config.json` as sensitive since it holds your Gemini API key (`0600` file permissions).

Then open `http://<your-truenas-ip>:8765`, click **⚙ Settings**, and configure:
- Your **Gemini API Key** & **Model**
- Your **Office Name** & Waze keywords (e.g. `Work`)
- Your **House Name** & Waze keywords (e.g. `Home`)
- *(Optional)* Upload your custom `.xlsx` template — saved permanently to `/data/template.xlsx`!

### Migrating or Backing Up

Back up your mounted `/data` folder (`config.json` and optional `template.xlsx`). To move to a new server, copy that folder over, mount it to `/data` (writable by UID `568`), and start the container — all settings and your custom template are immediately restored.

> Versioned image tags (for example `fattchew/mileage-claim-helper:1.2.0`) are published alongside `:latest` for reproducible deployments.

## Environment Variables (Optional Defaults)

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8080` | Internal HTTP server port |
| `DATA_DIR` | `/data` | Persistent directory for `config.json` and `template.xlsx` |
| `GEMINI_API_KEY` | *(empty)* | Default Gemini API key |
| `GEMINI_MODEL` | `gemini-4-hydrogen` | Default model (`gemini-4-hydrogen` or `gemini-3.5-flash-lite`) |
| `OFFICE_NAME` | `My Office` | Default office name written into Excel |
| `OFFICE_KEYWORDS` | `Work, Office` | Default Waze keywords matching office |
| `HOUSE_NAME` | `My Home` | Default home name written into Excel |
| `HOUSE_KEYWORDS` | `Home` | Default Waze keywords matching home |

*Settings saved in the web UI (`/data/config.json`) always take precedence over environment variable defaults.*

## Source Code

GitHub repository: https://github.com/fattchew/mileage-claim-helper

## License

Released under **MIT No Attribution ([MIT-0](https://github.com/fattchew/mileage-claim-helper/blob/main/LICENSE))** — free to use, modify, redistribute, and use commercially with no restrictions and no attribution required. Bundled third-party libraries remain under their original permissive licenses; see [THIRD_PARTY_NOTICES.md](https://github.com/fattchew/mileage-claim-helper/blob/main/THIRD_PARTY_NOTICES.md).

## Changelog

Full history: [CHANGELOG.md](https://github.com/fattchew/mileage-claim-helper/blob/main/CHANGELOG.md)

- **v1.2.0 (2026-12-28)** — Added persistent `/data` volume storage (`config.json` + custom `template.xlsx`) via a zero-dependency Node.js 22 HTTP server (`server.mjs`), optional environment variable defaults, TrueNAS UID `568` (`apps`) support, and `/healthz` healthcheck. Static `localStorage` fallback retained for local `start.bat` usage.
- **v1.1.0 (2026-12-28)** — **Breaking:** switched to non-root container (port `80` → **`8080`**; update mappings to `8765:8080`). Bundled patched SheetJS CE `0.20.3` & JSZip `3.10.1` offline, added CSP/security headers & `HEALTHCHECK`, scrubbed Excel template metadata, expanded `.gitignore`/`.dockerignore`, pinned GitHub Actions to commit SHAs, added monthly rebuilds, and enabled versioned Docker tags.
- **v1.0.0 (2026-12-15)** — Initial public release (multi-arch Docker image, client-side Waze/TnG/parking claim matching, Excel export).
