#!/bin/sh
# Build do app Electron para macOS quando o projeto mora num compartilhamento de rede (SMB/AFP)
# - por exemplo, acessando pelo Mac a pasta do Windows compartilhada na rede.
#
# electron-builder e node_modules usam binarios especificos do sistema e falham ou se
# contaminam quando executados sobre SMB. Este script copia o projeto para um workspace
# LOCAL do Mac, instala pelo lockfile, builda/empacota ali e devolve apenas os artefatos.
set -eu

SOURCE_DIR=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
TEMP_ROOT=${TMPDIR:-/tmp}
BUILD_DIR=$(mktemp -d "${TEMP_ROOT%/}/boongomoney-mac-build.XXXXXX")

cleanup() {
  rm -rf "$BUILD_DIR"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM

# Todo o workspace (inclusive node_modules) fica local no Mac. Isso evita
# misturar binários nativos de Windows/macOS quando a origem está em SMB/AFP.
rsync -a \
  --exclude '.git/' \
  --exclude 'node_modules/' \
  --exclude 'dist/' \
  --exclude 'release/' \
  "$SOURCE_DIR/" "$BUILD_DIR/"

cd "$BUILD_DIR"
npm ci
npm run dist:mac

mkdir -p "$SOURCE_DIR/release"
for f in \
  "$BUILD_DIR"/release/BoongoMoney-*.dmg \
  "$BUILD_DIR"/release/BoongoMoney-*.zip \
  "$BUILD_DIR"/release/BoongoMoney-*.blockmap \
  "$BUILD_DIR"/release/SHA256SUMS-*-mac.txt; do
  [ -e "$f" ] && cp "$f" "$SOURCE_DIR/release/" && echo "copiado: $(basename "$f")"
done

echo ""
echo "Pronto. Artefatos em release/:"
ls -lh "$SOURCE_DIR"/release/BoongoMoney-*.dmg "$SOURCE_DIR"/release/BoongoMoney-*.zip 2>/dev/null
