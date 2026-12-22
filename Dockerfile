# Railway build error "failed to solve: secret Name not found" (apt libatomic1) comes from
# Railpack's auto-generated build. A plain Dockerfile skips Railpack completely.
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false

# git: some npm deps are fetched from github, python3/ffmpeg: yt-dlp + media tools
# v32: yt-dlp[default] (sirf 'yt-dlp' nahi) — isme yt-dlp-ejs aata hai jo YouTube ka JS challenge solve karta hai.
# Bina iske cookies ke bawajood formats nahi milte / download fail hota hai.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates python3 python3-pip ffmpeg libatomic1 librubberband2 fonts-dejavu-core libjemalloc2 \
 && rm -rf /var/lib/apt/lists/* \
 && pip3 install --no-cache-dir --break-system-packages -U "yt-dlp[default]" \
 && yt-dlp --version

WORKDIR /app
COPY . .
# volume /app/data par laga ho to image ki assets wapas dene ke liye backup copy
RUN cp -a /app/data /app/data_default
RUN npm install --omit=dev --no-audit --no-fund --legacy-peer-deps || npm install --omit=dev --no-audit --no-fund --legacy-peer-deps
# Baileys rc14 ke WhatsApp pairing fixes (QR: companion_reg_refresh, pairing-code: nonce) — build log mein "[patch-baileys] ... patched" dikhna chahiye.
# (Ye har bot start par bhi dobara check hota hai; strict build chahiye to: ENV PATCH_STRICT=1)
RUN node scripts/patch-baileys.js

# jemalloc: sharp/ffmpeg ke baad RAM wapas chhorta hai
ENV LD_PRELOAD=libjemalloc.so.2 MALLOC_ARENA_MAX=2

EXPOSE 8000
CMD ["node", "index.js"]
