# Build from the repo root:  docker build -f yt-worker/Dockerfile -t nyra-yt-worker .
FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY yt-worker/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund
# only the files utils/ytdlp.js needs
COPY utils/ytdlp.js utils/ytWorker.js utils/jsRuntime.js utils/warp.js utils/http.js ./utils/
COPY yt-worker/server.js ./yt-worker/server.js
ENV NODE_ENV=production
EXPOSE 8787
CMD ["node", "yt-worker/server.js"]
