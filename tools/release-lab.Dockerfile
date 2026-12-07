FROM postgres:17.12-trixie@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9

ARG RUNNER_UID=1000
ARG RUNNER_GID=1000
# Extract the pinned boundary binaries without replacing system packages.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates curl git libcap-ng0 libunwind8 python3 xz-utils \
        fonts-liberation libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 \
        libatspi2.0-0t64 libcairo2 libcups2t64 libdbus-1-3 libdrm2 libgbm1 \
        libglib2.0-0t64 libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 \
        libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL --proto '=https' \
        https://snapshot.debian.org/archive/debian/20250210T025228Z/pool/main/s/strace/strace_6.13%2Bds-1_amd64.deb -o /tmp/strace.deb \
    && curl -fsSL --proto '=https' \
        https://snapshot.debian.org/archive/debian/20260819T030017Z/pool/main/u/util-linux/util-linux_2.41.5-0%2Bdeb13u1_amd64.deb -o /tmp/util-linux.deb \
    && printf '%s  %s\n' \
        cae290b67cf835350a2cde58ca332256fba475784b3e02a9a8677d73eaf47511 /tmp/strace.deb \
        7d5b1176cc3d8cc6b290b3ec17af458f362d9200845f30da22057a8198744430 /tmp/util-linux.deb \
        | sha256sum --check --strict \
    && dpkg-deb -x /tmp/strace.deb /tmp/boundary-tools \
    && dpkg-deb -x /tmp/util-linux.deb /tmp/boundary-tools \
    && install -m 755 /tmp/boundary-tools/usr/bin/strace /tmp/boundary-tools/usr/bin/setpriv /usr/local/bin/ \
    && rm -rf /tmp/strace.deb /tmp/util-linux.deb /tmp/boundary-tools \
    && test "$(command -v strace)" = /usr/local/bin/strace \
    && test "$(command -v setpriv)" = /usr/local/bin/setpriv \
    && strace_version="$(LC_ALL=C strace --version)" \
    && test "$(printf '%s\n' "$strace_version" | head -n 1)" = 'strace -- version 6.13' \
    && test "$(LC_ALL=C setpriv --version)" = 'setpriv from util-linux 2.41.5' \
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
