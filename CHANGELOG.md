# Changelog

All notable changes to **Mileage Claim Helper** (`fattchew/mileage-claim-helper`) will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Released under **MIT No Attribution (`MIT-0`)** in `LICENSE` for unrestricted personal and commercial use with no attribution required.
- Added `THIRD_PARTY_NOTICES.md` documenting bundled permissive licenses (SheetJS CE `0.20.3`, JSZip `3.10.1`, `pako`, and `nginxinc/nginx-unprivileged:alpine`).
- Bundled `LICENSE` and `THIRD_PARTY_NOTICES.md` at `/licenses/` inside the container image and set `org.opencontainers.image.licenses=MIT-0`.

## [1.1.0] - 2026-12-28

### Breaking Changes
- Container now runs as non-root user **UID `101`** on port **`8080`** instead of root on port `80`. Update existing port mappings from `8765:80` to **`8765:8080`**.

### Security
- Switched base image from `nginx:alpine` to **`nginxinc/nginx-unprivileged:alpine`** and added a built-in container `HEALTHCHECK` against `http://127.0.0.1:8080/`.
- Vendored patched **SheetJS CE `0.20.3`** (fixing CVE-2023-30533 and CVE-2024-22363) and **JSZip `3.10.1`** locally under `vendor/`, eliminating all external CDN script dependencies.
- Hardened `nginx.conf` with `server_tokens off`, strict `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, and `Cache-Control: no-cache` at the `server` block level.
- Hardened `.github/workflows/docker-publish.yml` with least-privilege `permissions: contents: read`, full commit SHA pinning on all GitHub Actions, OCI image labels, versioned Docker tag publishing (`v*`), and a monthly rebuild schedule (`0 3 1 * *`) for base image security patches.

### Privacy
- Scrubbed author, local Windows path, and printer settings metadata from `templates/MILEAGE CLAIM.xlsx`.
- Expanded `.gitignore` and `.dockerignore` to prevent accidentally committing or bundling exported claims (`MILEAGE CLAIM_*.xlsx`), Touch 'n Go statements (`TransactionHistory*`), or `.env.*` files.

## [1.0.0] - 2026-12-15

### Added
- Initial public release: client-side web app turning Waze screenshots, Touch 'n Go statements (`.xls`/`.xlsx`/`.csv`/`.pdf`), and parking receipts into a formatted `MILEAGE CLAIM.xlsx`.
- Multi-arch (`linux/amd64`, `linux/arm64`) Docker Hub image with TrueNAS SCALE YAML deployment guide.
