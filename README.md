# Monthly Mileage Claim Helper

A lightweight, privacy-first web app that turns your monthly **Waze screenshots**, **Touch 'n Go statement** (`.xls`/`.xlsx`/`.csv`/`.pdf`), and **parking receipts** (photos or multi-page `.pdf`) into a formatted `MILEAGE CLAIM.xlsx`.

- **Zero backend / hardened container**: Runs non-root (UID `101`, port `8080`) on `nginxinc/nginx-unprivileged:alpine` with security headers, CSP, and a built-in healthcheck.
- **Self-hosted / offline libraries**: JSZip (`3.10.1`) and patched SheetJS CE (`0.20.3`) are bundled locally inside the image—no external CDN scripts are loaded.
- **Private by design**: Your Gemini API key is stored only in your browser's `localStorage` and called directly from your browser (`store: false`). No trip data or secrets are stored on the server.

## Run from Docker Hub

```bash
docker run -d --name mileage-claim-helper -p 8765:8080 --restart unless-stopped fattchew/mileage-claim-helper:latest
```

### TrueNAS SCALE GUI (Install via YAML)

In TrueNAS SCALE (**Apps → Discover Apps → ⋮ → Install via YAML**):

```yaml
services:
  mileage-claim-helper:
    image: fattchew/mileage-claim-helper:latest
    restart: unless-stopped
    ports:
      - "8765:8080"
```

> **Security note**: Plain HTTP is fine on a private home LAN. If you expose this app beyond your local network, put it behind HTTPS (e.g. a reverse proxy with TLS) because your Gemini API key is stored in browser `localStorage`.

Then open `http://<your-truenas-ip>:8765`, click **⚙ Settings**, and enter:
- Your **Gemini API Key**
- Your **Office Name** & Waze keywords (e.g. `Work`)
- Your **House Name** & Waze keywords (e.g. `Home`)
- *(Optional)* Upload your own custom `.xlsx` template anytime in Settings.

> Versioned image tags (for example `fattchew/mileage-claim-helper:1.1.0`) are published alongside `:latest` for reproducible deployments.

## Auto-Publish to Docker Hub (GitHub Actions)

This repo includes `.github/workflows/docker-publish.yml`, which automatically builds and pushes a multi-arch (`linux/amd64`, `linux/arm64`) image to Docker Hub on every push to `main`, on `v*` release tags, and on a monthly security rebuild schedule:

1. Create a **GitHub** repository and push this folder to `main`.
2. In your GitHub repo, go to **Settings → Secrets and variables → Actions → New repository secret** and add:
   - `DOCKERHUB_USERNAME`: your Docker Hub username
   - `DOCKERHUB_TOKEN`: a Docker Hub Access Token (from **Docker Hub → Account Settings → Personal access tokens**, with Read & Write permissions)
3. Push any commit to `main` (or push a tag like `v1.1.0`, or click **Actions → Build and Push Docker Image → Run workflow**).

## Changelog

Full history: [CHANGELOG.md](https://github.com/fattchew/mileage-claim-helper/blob/main/CHANGELOG.md)

- **v1.1.0 (2026-12-28)** — **Breaking:** switched to non-root `nginxinc/nginx-unprivileged:alpine` (UID `101`, port `80` → **`8080`**; update mappings to `8765:8080`). Bundled patched SheetJS CE `0.20.3` & JSZip `3.10.1` offline, added CSP/security headers & `HEALTHCHECK`, scrubbed Excel template metadata, expanded `.gitignore`/`.dockerignore`, pinned GitHub Actions to commit SHAs, added monthly rebuilds, and enabled versioned Docker tags.
- **v1.0.0 (2026-12-15)** — Initial public release (multi-arch Docker image, client-side Waze/TnG/parking claim matching, Excel export).
