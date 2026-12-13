# yt-worker

Does the bot's YouTube downloading (`.play`, `.video`, `.ytdl`, search) on a **different machine**, so the bot's own
server IP no longer matters. It reuses the bot's `utils/ytdlp.js` (yt-dlp binary, cookies, JS runtime, WARP, client chain),
so it behaves exactly like the bot did when YouTube still let it in.

**Pick the host carefully: the worker only helps if YouTube accepts that machine's IP.**

| Host | Cost | Chance YouTube accepts it |
|---|---|---|
| Home PC / Raspberry Pi / spare laptop + Cloudflare Tunnel | free | best (residential IP) |
| Small VPS (Hetzner, Oracle free tier, ...) | 0 to ~$4/mo | mixed, try it |
| Render free / other shared cloud | free | poor, also sleeps when idle |

## Run it

```
# on the worker machine: Node 20+ and ffmpeg
git clone <this repo> && cd <repo>
npm install axios jszip           # the worker only needs these two
WORKER_KEY="$(openssl rand -hex 24)" PORT=8787 node yt-worker/server.js
```

Docker (build from the repo root): `docker build -f yt-worker/Dockerfile -t nyra-yt-worker .` then
`docker run -p 8787:8787 -e WORKER_KEY=<key> nyra-yt-worker`.

Render: `render.yaml` at the repo root is a ready Blueprint (Docker web service; it generates `WORKER_KEY` for you).

Home machine: expose it with a free Cloudflare Tunnel (`cloudflared tunnel --url http://localhost:8787` for a quick test,
or a named tunnel for a permanent `https://yt.yourdomain.com`). Do not open a router port.

YouTube cookies, if you need them, go on the worker (`YTDLP_COOKIES=/path/cookies.txt`), not on the bot.

## Point the bot at it

In the bot's `.env`:

```
YT_WORKER_URL=https://yt.yourdomain.com
YT_WORKER_KEY=<the same WORKER_KEY>
# YT_WORKER_MODE=first      first (default): worker, then this machine | fallback: this machine, then worker | only: worker only
```

Restart the bot. In the logs, a failing worker shows as `[ytdlp] worker failed (...) - using this machine`; a worker that
fails is skipped for a minute so it never slows every request.

## API (all need the header `x-api-key: <WORKER_KEY>` except /health)

- `GET /health` → `{ ok: true }`
- `GET /status` → `{ ok, blocked, busy }`
- `GET /search?q=<text>&limit=<n>` → JSON list
- `GET /audio?url=<youtube url>&max=<bytes>` → m4a file (title in the `X-Title` header)
- `GET /video?url=<youtube url>&max=<bytes>&height=<px>` → mp4 file

Only YouTube links are accepted. Errors are JSON `{ kind, message }` where `kind` is `unavailable`, `toolarge`, `bot`,
`ratelimit`, `busy` or `other`. `MAX_CONCURRENT` (default 2) limits simultaneous downloads; extra requests get `busy`
and the bot simply falls back.

## Security

Anyone with the URL and key can use your machine as a YouTube downloader, so use a long random `WORKER_KEY`, keep it
out of git, and prefer a Cloudflare Tunnel over an open port.
