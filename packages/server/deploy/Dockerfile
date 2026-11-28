# Hugo Console Agent — Universal Docker Image
# Supports:
#   1) All-in-one Agent + Hugo Extended (default: INSTALL_HUGO=true)
#   2) Slim Agent-only image delegating to an external Hugo container (INSTALL_HUGO=false, INSTALL_DOCKER_CLI=true)
#
# Build examples:
#   docker build -t hugo-console-agent:latest .
#   docker build --build-arg HUGO_VERSION=0.146.0 -t hugo-console-agent:0.146 .
#   docker build --build-arg INSTALL_HUGO=false --build-arg INSTALL_DOCKER_CLI=true -t hugo-console-agent:slim .

FROM node:22-bookworm-slim

ARG TARGETARCH=amd64
ARG INSTALL_HUGO=true
ARG HUGO_VERSION=0.146.0
ARG INSTALL_DOCKER_CLI=false
# Optional GitHub mirror prefix (e.g. https://ghfast.top/) for mainland China networks
ARG GH_PROXY=""

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    tar \
    && rm -rf /var/lib/apt/lists/*

# Optional: Install Hugo Extended matching target architecture
RUN if [ "$INSTALL_HUGO" = "true" ]; then \
      ARCH="$TARGETARCH"; \
      [ "$ARCH" = "arm64" ] || ARCH="amd64"; \
      if [ -n "$GH_PROXY" ]; then \
        echo "Using GitHub mirror ${GH_PROXY} (thanks to ghfast.top)"; \
      fi; \
      curl -fsSL "${GH_PROXY}https://github.com/gohugoio/hugo/releases/download/v${HUGO_VERSION}/hugo_extended_${HUGO_VERSION}_linux-${ARCH}.tar.gz" \
        -o /tmp/hugo.tar.gz \
      && tar -xzf /tmp/hugo.tar.gz -C /usr/local/bin hugo \
      && chmod +x /usr/local/bin/hugo \
      && rm -f /tmp/hugo.tar.gz \
      && hugo version; \
    fi

# Optional: Install static docker CLI if delegating builds to an external Hugo container via docker-exec/docker-run
RUN if [ "$INSTALL_DOCKER_CLI" = "true" ]; then \
      apt-get update && apt-get install -y --no-install-recommends docker.io \
      && rm -rf /var/lib/apt/lists/*; \
    fi

WORKDIR /app
COPY server.mjs /app/server.mjs
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

ENV NODE_ENV=production \
    HUGO_CONSOLE_HOST=0.0.0.0 \
    HUGO_CONSOLE_PORT=8082 \
    HUGO_SRC_DIR=/blog/src \
    HUGO_SITE_DIR=/blog/site \
    HUGO_DATA_DIR=/data \
    HUGO_OUTPUT_MODE=releases \
    HUGO_BUILD_MODE=local \
    HUGO_PRINT_CONFIG_ON_START=0

VOLUME ["/blog/src", "/blog/site", "/data"]
EXPOSE 8082

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
