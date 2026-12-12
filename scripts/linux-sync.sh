#!/usr/bin/env bash
# Copy the repository from the Windows drive into the Linux home folder (WSL), where builds are
# fast. Run inside WSL from anywhere: bash scripts/linux-sync.sh. The copy lives in ~/lumen.
set -euo pipefail
src="$(cd "$(dirname "$0")/.." && pwd)"
dest="${LUMEN_LINUX_DIR:-$HOME/lumen}"
mkdir -p "$dest"
rsync -a --delete \
	--exclude node_modules --exclude /src-tauri/target --exclude /release \
	--exclude /src-tauri/gen/android/app/build --exclude /src-tauri/gen/android/.gradle \
	--exclude /.svelte-kit --exclude /build --exclude '/*.apk' \
	--exclude signing.properties --exclude '*.jks' --exclude '*.keystore' \
	"$src/" "$dest/"
echo "synced to $dest"
