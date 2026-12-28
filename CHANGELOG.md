# Changelog

All notable changes to **Mileage Claim Helper** (`fattchew/mileage-claim-helper`) will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project uses [Semantic Versioning](https://semver.org/).

## [1.2.0] - 2026-12-28

### Added
- Persistent container volume storage (`/data`) via a zero-dependency **Node.js 22** HTTP server (`server.mjs`):
  - `GET/PUT /api/config` persists Gemini API key, model, Office/House names, and Waze keywords atomically to `/data/config.json` (`0600` permissions).
  - `GET/PUT/DELETE /api/template` persists an uploaded custom Excel template to `/data/template.xlsx` with ZIP/OOXML magic-byte validation and a **Reset to Built-in** button in Settings.
  - `GET /healthz` endpoint for container healthchecks.
- Optional environment variable defaults (`GEMINI_API_KEY`, `GEMINI_MODEL`, `OFFICE_NAME`, `OFFICE_KEYWORDS`, `HOUSE_NAME`, `HOUSE_KEYWORDS`, `PORT`, `DATA_DIR`). Saved UI settings in `/data/config.json` take precedence over environment defaults.
- Automatic fallback to browser `localStorage` when running statically (e.g. via local `start.bat`).

### Changed
- Switched base image from `nginxinc/nginx-unprivileged:alpine` to **`node:22-alpine`** running as non-root **UID `568` / GID `568`** (matching TrueNAS SCALE's built-in `apps` user) while keeping internal port **`8080`**.
- Removed `nginx.conf` (replaced by `server.mjs` with the same security headers and CSP).
- Updated `docker-compose.yml`, `.gitignore`, `.dockerignore`, and `README.md` with `/data` volume persistence and migration instructions.

## [1.1.0] - 2026-12-28

### Added
- Released under **MIT No Attribution (`MIT-0`)** in `LICENSE` for unrestricted personal and commercial use with no attribution required.
- Added `THIRD_PARTY_NOTICES.md` documenting bundled permissive licenses (SheetJS CE `0.20.3`, JSZip `3.10.1`, `pako`, and base container image).
- Bundled `LICENSE` and `THIRD_PARTY_NOTICES.md` at `/licenses/` inside the container image and set `org.opencontainers.image.licenses=MIT-0`.

### Breaking Changes
- Container now runs as non-root user on port **`8080`** instead of root on port `80`. Update existing port mappings from `8765:80` to **`8765:8080`**.

### Security
- Switched base image from `nginx:alpine` to `nginxinc/nginx-unprivileged:alpine` and added a built-in container `HEALTHCHECK`.
- Vendored patched **SheetJS CE `0.20.3`** (fixing CVE-2023-30533 and CVE-2024-22363) and **JSZip `3.10.1`** locally under `vendor/`, eliminating all external CDN script dependencies.
- Hardened HTTP headers with strict `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, and `Cache-Control: no-cache`.
- Hardened `.github/workflows/docker-publish.yml` with least-privilege `permissions: contents: read`, full commit SHA pinning on all GitHub Actions, OCI image labels, versioned Docker tag publishing (`v*`), and a monthly rebuild schedule (`0 3 1 * *`) for base image security patches.

### Privacy
- Scrubbed author, local Windows path, and printer settings metadata from `templates/MILEAGE CLAIM.xlsx`.
- Expanded `.gitignore` and `.dockerignore` to prevent accidentally committing or bundling exported claims (`MILEAGE CLAIM_*.xlsx`), Touch 'n Go statements (`TransactionHistory*`), or `.env.*` files.

## [1.0.0] - 2026-12-15

### Added
- Initial public release: client-side web app turning Waze screenshots, Touch 'n Go statements (`.xls`/`.xlsx`/`.csv`/`.pdf`), and parking receipts into a formatted `MILEAGE CLAIM.xlsx`.
- Multi-arch (`linux/amd64`, `linux/arm64`) Docker Hub image with TrueNAS SCALE YAML deployment guide.
