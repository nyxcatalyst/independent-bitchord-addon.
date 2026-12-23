# Independent BitChord Gateway — Cloudflare Workers

A zero-dependency Cloudflare Workers addon that searches openly licensed Internet Archive audio and resolves direct playable file URLs for BitChord.

## Deploy from a computer

1. Install Node.js 20 or newer.
2. Open a terminal in this folder.
3. Run `npm install`.
4. Run `npx wrangler login` and complete the browser authorization.
5. Run `npm run deploy`.
6. Wrangler prints your `https://<worker-name>.<account-subdomain>.workers.dev` address.

You can also run locally with `npm run dev`.

## Endpoints

- `GET /` — redirects to `/manifest.json`
- `GET /health` — health check
- `GET /manifest.json` — BitChord addon manifest (`search` and `stream` resources, `quality` setting)
- `GET /search?q=<query>&title=<title>&artist=<artist>&quality=<auto|lossless|high>` — returns `{ "tracks": [...] }`
- `GET /stream/:id?quality=<auto|lossless|high>` — resolves a track ID to a direct Internet Archive audio URL

Test these URLs after deploying:
- `https://YOUR-WORKER.workers.dev/health`
- `https://YOUR-WORKER.workers.dev/manifest.json`
- `https://YOUR-WORKER.workers.dev/search?q=bach`

## Notes

- Uses openly licensed / public-domain Internet Archive items (`publicdomain`, CC0, CC BY variants), not a commercial music catalogue.
- FLAC is reported only when the original archive file is FLAC (`source: "original"`).
- `checkValidLossless` is set to `0` so the addon remains usable over standard speakers and Bluetooth; set it to `1` in `src/index.js` if you want BitChord to restrict playback to lossless-capable outputs.
- All responses include CORS headers for compatibility with web clients.
- Do not add private gateway credentials or third-party account tokens to this project.
