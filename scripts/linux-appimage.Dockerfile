FROM node:26.13.1-bookworm-slim AS node
FROM rust:1.95.0-slim-bookworm AS rust

FROM ubuntu:24.04 AS build
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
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

WORKDIR /ummka
COPY .npmrc package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY . .
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/ummka/src-tauri/target,sharing=locked \
    --mount=type=cache,target=/ummka/.check-tools,sharing=locked \
    sh scripts/package-linux-appimage.sh && mkdir /out && cp artifacts/ummka-linux-amd64.AppImage* /out/

FROM scratch
COPY --from=build /out/ /
