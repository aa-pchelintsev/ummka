FROM node:26.13.1-bookworm-slim AS node
FROM rust:1.95.0-slim-bookworm AS rust

FROM ubuntu:24.04 AS toolchain
# Track Noble security updates and scan the resolved packages in check-appimage-container.
# Use the main Ubuntu archive for both pockets so the indexes and packages share a mirror.
# hadolint ignore=DL3008
RUN sed -i 's|http://security\.ubuntu\.com/ubuntu|http://archive.ubuntu.com/ubuntu|' /etc/apt/sources.list.d/ubuntu.sources \
    && (apt-get --error-on=any update || { sleep 5; apt-get --error-on=any update; }) \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    build-essential ca-certificates file patchelf pkg-config jq perl gcc-13 cmake ninja-build curl patch mpg123 libavcodec-dev libavutil-dev libseccomp-dev libpng-dev libjpeg-dev libexif-dev liblcms2-dev libwebp-dev libgif-dev zsync desktop-file-utils \
    libayatana-appindicator3-dev librsvg2-common librsvg2-dev libwebkit2gtk-4.1-dev \
    gstreamer1.0-libav gstreamer1.0-plugins-base gstreamer1.0-plugins-good \
    && rm -rf /var/lib/apt/lists/*

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm

ENV CARGO_HOME=/usr/local/cargo RUSTUP_HOME=/usr/local/rustup
ENV PATH=/usr/local/cargo/bin:$PATH
COPY --from=rust /usr/local/cargo /usr/local/cargo
COPY --from=rust /usr/local/rustup /usr/local/rustup

RUN install -d -o 1000 -g 1000 /ummka /out
USER 1000:1000
ENV CARGO_HOME=/home/ubuntu/.cargo

FROM toolchain AS build
WORKDIR /ummka
COPY --chown=1000:1000 .npmrc package.json package-lock.json ./
RUN --mount=type=cache,target=/home/ubuntu/.npm,uid=1000,gid=1000 npm ci
COPY --chown=1000:1000 . .
RUN --mount=type=cache,target=/home/ubuntu/.cargo/registry,uid=1000,gid=1000 \
    --mount=type=cache,id=ummka-target,target=/ummka/src-tauri/target,uid=1000,gid=1000,sharing=locked \
    --mount=type=cache,id=ummka-tools,target=/ummka/.check-tools,uid=1000,gid=1000,sharing=locked \
    sh scripts/package-linux-appimage.sh && cp artifacts/ummka-linux-amd64.AppImage* /out/

FROM scratch
COPY --from=build /out/ /
