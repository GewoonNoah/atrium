# An always-on Atrium for a server of your own (docs/always-on.md). It has no port: it only
# connects out, to your sync server and to the networks. The build context is the repository root:
#   docker build -f deploy/always-on/Dockerfile -t atrium-always-on .
#
# Signal is not in it; that needs a library that has to be built apart (docs/signal.md).

# CI supplies a warm go-cache as a named build context. It can start empty.
FROM scratch AS go-cache

FROM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS build
WORKDIR /src
COPY core/go.mod core/go.sum ./
COPY core/third_party ./third_party
RUN go mod download
COPY core/ ./
ENV CGO_ENABLED=0
# nodynamic: without it the WebP library makes the program need a system linker, which scratch has not.
RUN --mount=type=bind,from=go-cache,target=/root/.cache/go-build,rw \
    go build -trimpath -tags nodynamic -ldflags="-s -w" -o /out/atriumd ./cmd/atriumd \
 && mkdir -p /out/data /out/tmp && chown 10001:10001 /out/data && chmod 700 /out/data && chmod 1777 /out/tmp

FROM scratch
LABEL org.opencontainers.image.title="Always-on Atrium" \
      org.opencontainers.image.description="Keeps your chats connected while your computers are off" \
      org.opencontainers.image.source="https://github.com/IAMichan/Atrium" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /out/atriumd /atriumd
COPY --from=build /out/tmp /tmp
COPY --from=build --chown=10001:10001 /out/data /data
USER 10001:10001
ENV ATRIUM_DATA=/data
VOLUME ["/data"]
STOPSIGNAL SIGTERM
ENTRYPOINT ["/atriumd"]
CMD ["serve"]
