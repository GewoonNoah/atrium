# Atrium sync server with Atrium in the browser (docs/web.md). The build context is the
# repository root, because the page is built from app/ and the server from core/:
#   docker build -t atrium-sync .
#
# For the server alone, without the page, use core/Dockerfile. Keep the server part of both
# the same, except for its number (server-id).

FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS web
WORKDIR /app
COPY app/package.json app/package-lock.json ./
# Only the page is built here: no Electron download and no other install scripts.
RUN npm ci --ignore-scripts
RUN apk add --no-cache git
COPY scripts/changelog.mjs scripts/next-version.mjs /scripts/
COPY app/ ./
# "What's new" is made from the history and its tags, which are not in the build context. It comes
# after the app, so that a new page also gets a new list. Without GitHub the list stays empty.
ARG ATRIUM_COMMIT=main
RUN if timeout 120 git clone --quiet --bare --filter=tree:0 https://github.com/IAMichan/Atrium.git /tmp/history \
  && GIT_DIR=/tmp/history node /scripts/changelog.mjs json next "$ATRIUM_COMMIT" > /tmp/changelog.json; \
  then cp /tmp/changelog.json src/renderer/src/changelog.json; \
  else echo "No history: the page links to GitHub for what is new."; fi
RUN npm run build:web

# Which code the server is made of: it only takes a newer page that belongs to it (docs/web.md).
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS server-id
WORKDIR /src
COPY scripts/server-id.mjs scripts/
COPY core/ core/
RUN node scripts/server-id.mjs > /server-id

# CI supplies a warm go-cache as a named build context. It can start empty.
FROM scratch AS go-cache

FROM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS build
WORKDIR /src
COPY core/go.mod core/go.sum ./
COPY core/third_party ./third_party
RUN go mod download
COPY core/ ./
COPY --from=server-id /server-id /server-id
ENV CGO_ENABLED=0
RUN --mount=type=bind,from=go-cache,target=/root/.cache/go-build,rw \
    go build -trimpath -ldflags="-s -w -X github.com/IAMichan/atrium/core/internal/syncserver.serverID=$(cat /server-id)" -o /out/atrium-sync ./cmd/atrium-sync \
 && mkdir -p /out/data && chown 10001:10001 /out/data && chmod 700 /out/data

FROM scratch
LABEL org.opencontainers.image.title="Atrium sync server" \
      org.opencontainers.image.description="Sync server of Atrium, with Atrium in the browser" \
      org.opencontainers.image.source="https://github.com/IAMichan/Atrium" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
# Checking a sign-in fetches the keys of Infaris Auth over https.
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /out/atrium-sync /atrium-sync
COPY --from=web /app/out-web /web
COPY --from=build --chown=10001:10001 /out/data /data
USER 10001:10001
ENV ATRIUM_SYNC_DATA=/data \
    ATRIUM_SYNC_WEB=/web \
    PORT=8080
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/atrium-sync", "-healthcheck"]
STOPSIGNAL SIGTERM
ENTRYPOINT ["/atrium-sync"]
