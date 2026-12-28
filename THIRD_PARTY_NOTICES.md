# Third-Party Notices

This project's own code is released under **MIT No Attribution (MIT-0)** (see [LICENSE](LICENSE)).

The container image and `vendor/` directory bundle the following third-party open-source components, which remain under their respective licenses:

## SheetJS Community Edition (`vendor/xlsx.full.min.js` — v0.20.3)
- **Copyright**: (C) 2013-present SheetJS LLC
- **License**: Apache License 2.0 — https://www.apache.org/licenses/LICENSE-2.0
- **Source**: https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js

## JSZip (`vendor/jszip.min.js` — v3.10.1)
- **Copyright**: (c) 2009-2016 Stuart Knightley
- **License**: Dual-licensed under MIT or GPLv3 (bundled under the **MIT License**) — https://raw.githubusercontent.com/Stuk/jszip/main/LICENSE.markdown
- **Bundled dependency**: `pako` — MIT License (https://github.com/nodeca/pako/blob/main/LICENSE)

## Base Container Image (`nginxinc/nginx-unprivileged:alpine`)
- **Packaging**: Apache License 2.0 — https://github.com/nginx/docker-nginx-unprivileged
- **NGINX**: 2-clause BSD License
- **Alpine Linux packages**: Respective upstream open-source licenses
