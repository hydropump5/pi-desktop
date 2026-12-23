#!/usr/bin/env bash
# Tauri 2 / AppImage build prerequisites on Ubuntu 22.04 x86_64.
set -euo pipefail
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  build-essential curl wget file libwebkit2gtk-4.1-dev libxdo-dev libssl-dev \
  libayatana-appindicator3-dev librsvg2-dev patchelf libfuse2
