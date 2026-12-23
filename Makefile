# Atrium developer tasks. Run `make` for help.
# Windows has no make by default: the commands below work as plain shell lines,
# see the "Build from source" section of README.md.

SHELL := bash
.DEFAULT_GOAL := help

ifeq ($(OS),Windows_NT)
EXE := .exe
else
EXE :=
endif

VERSION ?= dev
VERSION_PKG := github.com/IAMichan/atrium/core/internal/version
LDFLAGS := -s -w -X $(VERSION_PKG).Version=$(VERSION)
TARGETS := linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64

.PHONY: help core sync core-dist test vet lint fmt dev demo clean

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-10s %s\n", $$1, $$2}'

core: ## Build the core daemon and the program for AI agents to core/bin
	cd core && CGO_ENABLED=0 go build -trimpath -ldflags "$(LDFLAGS)" -o bin/atriumd$(EXE) ./cmd/atriumd
	cd core && CGO_ENABLED=0 go build -trimpath -ldflags "$(LDFLAGS)" -o bin/atrium-agent$(EXE) ./cmd/atrium-agent

sync: ## Build the optional sync server to core/bin/atrium-sync
	cd core && CGO_ENABLED=0 go build -trimpath -ldflags "$(LDFLAGS)" -o bin/atrium-sync$(EXE) ./cmd/atrium-sync

core-dist: ## Cross-compile the core and sync server for all release targets into core/dist/
	@set -e; for t in $(TARGETS); do \
		os=$${t%/*}; arch=$${t#*/}; ext=""; \
		if [ "$$os" = "windows" ]; then ext=".exe"; fi; \
		echo "building $$os/$$arch"; \
		for cmd in atriumd atrium-agent atrium-sync; do \
			(cd core && CGO_ENABLED=0 GOOS=$$os GOARCH=$$arch go build -trimpath -ldflags "$(LDFLAGS)" \
				-o dist/$$os-$$arch/$$cmd$$ext ./cmd/$$cmd); \
		done; \
	done

test: ## Run Go and app tests
	cd core && CGO_ENABLED=0 go test ./...
	npm --prefix app test

vet: ## Run go vet
	cd core && CGO_ENABLED=0 go vet ./...

lint: vet ## Run go vet, a gofmt check, eslint, the format check and the TypeScript typecheck
	@test -z "$$(cd core && gofmt -l .)" || { echo "gofmt needed:"; cd core && gofmt -l .; exit 1; }
	npm --prefix app run lint
	npm --prefix app run format:check
	npm --prefix app run typecheck

fmt: ## Format Go and TypeScript sources
	cd core && gofmt -w .
	npm --prefix app run format

dev: core ## Build the core, then start the app in dev mode
	npm --prefix app run dev

demo: ## Run the core with sample data (no networks)
	cd core && go run ./cmd/atriumd --demo

clean: ## Remove build output
	rm -rf core/bin core/dist app/out app/dist app/release coverage
