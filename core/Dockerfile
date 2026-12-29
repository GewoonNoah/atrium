# Atrium sync server. The build context is this folder. From the
# repository root:
#   docker build -t atrium-sync core
#
# The image holds one static binary and the root certificates. It runs as a normal user,
# works with a read-only root filesystem, and writes only to /data (the volume)
# and /tmp (a tmpfs).
#
# The Dockerfile in the root of the repository makes the same server with Atrium in the browser.

# CI supplies a warm go-cache as a named build context. It can start empty.
FROM scratch AS go-cache

FROM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS build
WORKDIR /src
COPY go.mod go.sum ./
COPY third_party ./third_party
RUN go mod download
COPY . ./
ENV CGO_ENABLED=0
RUN --mount=type=bind,from=go-cache,target=/root/.cache/go-build,rw \
    go build -trimpath -ldflags="-s -w" -o /out/atrium-sync ./cmd/atrium-sync \
 && mkdir -p /out/data && chown 10001:10001 /out/data && chmod 700 /out/data

FROM scratch
LABEL org.opencontainers.image.title="Atrium sync server" \
      org.opencontainers.image.description="Sync server of Atrium, without the page for the browser" \
      org.opencontainers.image.source="https://github.com/IAMichan/Atrium" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
# Checking a sign-in fetches the keys of Infaris Auth over https.
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /out/atrium-sync /atrium-sync
COPY --from=build --chown=10001:10001 /out/data /data
USER 10001:10001
ENV ATRIUM_SYNC_DATA=/data \
    PORT=8080
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/atrium-sync", "-healthcheck"]
STOPSIGNAL SIGTERM
ENTRYPOINT ["/atrium-sync"]
