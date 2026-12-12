#!/usr/bin/env bash
# Builds the Linux packages (AppImage and .deb) inside WSL and puts them in release/<version>/
# next to the Windows and Android files:
#
#   wsl -d Ubuntu-24.04 -- bash scripts/linux-build.sh
#
# scripts/build-all.ps1 runs this for "-Only linux" and "-Only all".
set -euo pipefail
# Node and Rust are set up by the login profile; a plain `wsl -- bash` doesn't read it.
if ! command -v node >/dev/null || ! command -v cargo >/dev/null; then
	# shellcheck disable=SC1091
	. "$HOME/.profile"
fi
src="$(cd "$(dirname "$0")/.." && pwd)"
bash "$src/scripts/linux-sync.sh"
cd "${LUMEN_LINUX_DIR:-$HOME/lumen}"
version="$(node -p "require('./src-tauri/tauri.conf.json').version")"

npm ci --no-audit --no-fund --loglevel=error
# The AppImage tools are AppImages themselves; WSL has no FUSE to mount them.
export APPIMAGE_EXTRACT_AND_RUN=1
npm run tauri build -- --bundles appimage,deb

bundle=src-tauri/target/release/bundle
out="$src/release/$version"
mkdir -p "$out"
cp "$(ls "$bundle"/appimage/*_"$version"_amd64.AppImage | head -1)" "$out/SoSamb0-Music-$version-x86_64.AppImage"
cp "$(ls "$bundle"/deb/*_"$version"_amd64.deb | head -1)" "$out/SoSamb0-Music-$version-amd64.deb"
ls -l "$out"/SoSamb0-Music-"$version"-x86_64.AppImage "$out"/SoSamb0-Music-"$version"-amd64.deb
