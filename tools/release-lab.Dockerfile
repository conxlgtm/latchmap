FROM postgres:17.12-trixie@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9

ARG RUNNER_UID=1000
ARG RUNNER_GID=1000
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates curl git python3 strace util-linux xz-utils \
        fonts-liberation libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 \
        libatspi2.0-0t64 libcairo2 libcups2t64 libdbus-1-3 libdrm2 libgbm1 \
        libglib2.0-0t64 libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 \
        libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL https://nodejs.org/dist/v26.14.0/node-v26.14.0-linux-x64.tar.xz -o /tmp/node.tar.xz \
    && echo '9d71dc178e15eb59247e7acfc863b1ad501d0c8feffbec81ff775d43cfb0e8f1  /tmp/node.tar.xz' | sha256sum --check --strict \
    && tar -xJf /tmp/node.tar.xz --strip-components=1 -C /usr/local \
    && rm /tmp/node.tar.xz \
    && { getent group "$RUNNER_GID" || groupadd -g "$RUNNER_GID" runner; } \
    && useradd -u "$RUNNER_UID" -g "$RUNNER_GID" -m runner

ENV PG17_BINDIR=/usr/lib/postgresql/17/bin \
    PLAYWRIGHT_BROWSERS_PATH=/browsers \
    HOME=/home/runner
USER runner
WORKDIR /workspace
ENTRYPOINT ["node", "tools/release-run.ts"]
