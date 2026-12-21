# Independent BitChord Gateway — Cloudflare Workers starter

This is a Cloudflare Workers adaptation of the independent music gateway prototype.
It uses Express through Cloudflare's `httpServerHandler` integration.

## Deploy from a computer (recommended)

1. Install Node.js 20 or newer.
2. Extract this ZIP.
3. Open a terminal in the extracted folder.
4. Run `npm install`.
5. Run `npx wrangler login` and complete the browser authorization.
6. Run `npm run deploy`.
7. Wrangler prints your `https://<worker-name>.<account-subdomain>.workers.dev` address.

Test these URLs:
- `https://YOUR-WORKER.workers.dev/health`
- `https://YOUR-WORKER.workers.dev/manifest.json`
- `https://YOUR-WORKER.workers.dev/search?q=bach`

## Notes

- This is a prototype using openly licensed/public-domain Internet Archive items, not a commercial music catalogue.
- FLAC is reported only when the original archive file is FLAC.
- The actual BitChord addon protocol has not been verified against the target app version. The route and response shapes may need adjustment before BitChord accepts it.
- Do not add private gateway credentials or third-party account tokens to this project.
