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
 && apt-get install -y --no-install-recommends git ca-certificates python3 python3-pip ffmpeg libatomic1 librubberband2 fonts-dejavu-core libjemalloc2 libcairo2 libpango-1.0-0 libjpeg62-turbo libgif7 librsvg2-2 \
 && rm -rf /var/lib/apt/lists/* \
 && pip3 install --no-cache-dir --break-system-packages -U "yt-dlp[default]" \
 && yt-dlp --version
# Media v3: bgutil plugin alag, fail-safe step mein — pehle ye main build
# step mein tha, pip fail hota to POORI deployment fail ho jati aur purana
# code hi chalta rehta (cookies missing wala purana message wapis aa gaya).
RUN pip3 install --no-cache-dir --break-system-packages "bgutil-ytdlp-pot-provider==2.0.2" \
 || echo "[bgutil] WARNING: plugin install fail — bot POT-free clients par chalega, .dltest check karo"


# Media v2: bgutil PO-token provider isi service ke andar (alag paid service
# nahi). Plugin pip se oopar lag gaya; ye usi version (2.0.2) ka Node server
# hai jise lib/media-dl.js lazily 127.0.0.1:4416 par spawn karta hai.
# Build fail ho jaye to poori image fail NAHI hoti — bot POT-free clients par
# chalta rehta hai aur .dltest mein PO token wali line wajah bata deti hai.
RUN (git clone --single-branch --branch 2.0.2 --depth 1 https://github.com/Brainicism/bgutil-ytdlp-pot-provider.git /opt/bgutil-ytdlp-pot-provider \
 && cd /opt/bgutil-ytdlp-pot-provider/server \
 && npm ci --no-audit --no-fund \
 && npx tsc \
 && npm prune --omit=dev --no-audit --no-fund \
 && echo "[bgutil] PO token provider build OK") \
 || echo "[bgutil] WARNING: PO token provider build fail — bot POT-free clients par chalega, .dltest check karo"

WORKDIR /app
COPY . .
# volume /app/data par laga ho to image ki assets wapas dene ke liye backup copy
RUN cp -a /app/data /app/data_default
RUN npm install --omit=dev --no-audit --no-fund --legacy-peer-deps || npm install --omit=dev --no-audit --no-fund --legacy-peer-deps
# Baileys rc14 ke WhatsApp pairing fixes (QR: companion_reg_refresh, pairing-code: nonce) — build log mein "[patch-baileys] ... patched" dikhna chahiye.
# (Ye har bot start par bhi dobara check hota hai; strict build chahiye to: ENV PATCH_STRICT=1)
RUN node scripts/patch-baileys.js

# jemalloc: sharp/ffmpeg ke baad RAM wapas chhorta hai
ENV LD_PRELOAD=libjemalloc.so.2 MALLOC_ARENA_MAX=2 NODE_OPTIONS="--max-old-space-size=320 --expose-gc"

EXPOSE 8000
CMD ["node", "index.js"]
