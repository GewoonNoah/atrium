# Atrium in the cloud: a service that runs an always-on Atrium for every account of a sync server
# that asks for it (docs/cloud.md). The build context is the repository root:
#   docker build -f deploy/cloud/Dockerfile -t atrium-cloud .
#
# The same program as deploy/always-on/Dockerfile, started another way. Keep the two builds the same.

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
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /out/atriumd /atriumd
COPY --from=build /out/tmp /tmp
COPY --from=build --chown=10001:10001 /out/data /data
USER 10001:10001
ENV ATRIUM_DATA=/data \
    PORT=8080
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/atriumd", "cloud", "-healthcheck"]
STOPSIGNAL SIGTERM
ENTRYPOINT ["/atriumd"]
CMD ["cloud"]
