#!/bin/sh
# Installs the maxxing-code binary for this machine into ~/.local/bin (or $MAXXING_CODE_INSTALL_DIR).
# Usage: curl -fsSL https://raw.githubusercontent.com/romainmaxxing/maxxing-code/main/scripts/install.sh | sh
# A specific version: ... | VERSION=0.1.0 sh
set -eu

REPO="romainmaxxing/maxxing-code"
DIR="${MAXXING_CODE_INSTALL_DIR:-$HOME/.local/bin}"

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) echo "Unsupported system: $(uname -s). On Windows, use WSL." >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) echo "Unsupported processor: $(uname -m)." >&2; exit 1 ;;
esac

file="maxxing-code-$os-$arch"
if [ -n "${MAXXING_CODE_BASE_URL:-}" ]; then
  base="$MAXXING_CODE_BASE_URL" # a mirror, or a local folder served over HTTP
elif [ -n "${VERSION:-}" ]; then
  base="https://github.com/$REPO/releases/download/v$VERSION"
else
  base="https://github.com/$REPO/releases/latest/download"
fi

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "$(tput cols 2>/dev/null || echo 80)" -ge 62 ]; then
  c() { printf '  \033[38;5;%sm%s\033[0m\n' "$1" "$2"; }
  echo
  c 27 '███╗   ███╗ █████╗ ██╗  ██╗██╗  ██╗██╗███╗   ██╗ ██████╗ '
  c 33 '████╗ ████║██╔══██╗╚██╗██╔╝╚██╗██╔╝██║████╗  ██║██╔════╝ '
  c 39 '██╔████╔██║███████║ ╚███╔╝  ╚███╔╝ ██║██╔██╗ ██║██║  ███╗'
  c 45 '██║╚██╔╝██║██╔══██║ ██╔██╗  ██╔██╗ ██║██║╚██╗██║██║   ██║'
  c 51 '██║ ╚═╝ ██║██║  ██║██╔╝ ██╗██╔╝ ██╗██║██║ ╚████║╚██████╔╝'
  c 87 '╚═╝     ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝╚═╝  ╚═══╝ ╚═════╝ '
  printf '  \033[1;38;5;51mC O D E\033[0m  \033[2mA coding agent for your terminal, with any API key\033[0m\n\n'
else
  printf '\n  MAXXING CODE\n\n'
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
echo "Downloading $file..."
# compressed when the release has it (half the size), the plain binary otherwise
if curl -fSL --progress-bar "$base/$file.gz" -o "$tmp/$file.gz" 2>/dev/null; then gunzip "$tmp/$file.gz"
else curl -fSL --progress-bar "$base/$file" -o "$tmp/$file"; fi
curl -fsSL "$base/checksums.txt" -o "$tmp/checksums.txt"

expected="$(grep " $file\$" "$tmp/checksums.txt" | cut -d' ' -f1)"
if command -v sha256sum >/dev/null 2>&1; then actual="$(sha256sum "$tmp/$file" | cut -d' ' -f1)"
else actual="$(shasum -a 256 "$tmp/$file" | cut -d' ' -f1)"; fi
if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
  echo "Checksum mismatch for $file: the download is not what was published. Nothing installed." >&2
  exit 1
fi

mkdir -p "$DIR"
chmod +x "$tmp/$file"
mv "$tmp/$file" "$DIR/maxxing-code"
if [ "$os" = darwin ]; then
  # macOS refuses a binary with a quarantine flag or without a valid signature: clear one, add a local one.
  xattr -d com.apple.quarantine "$DIR/maxxing-code" 2>/dev/null || true
  if command -v codesign >/dev/null 2>&1 && ! codesign -v "$DIR/maxxing-code" 2>/dev/null; then
    codesign --force --sign - "$DIR/maxxing-code" 2>/dev/null || true
  fi
fi
echo "Installed $("$DIR/maxxing-code" --version) in $DIR/maxxing-code"
case ":$PATH:" in
  *":$DIR:"*) ;;
  *) echo "Add it to your PATH:  export PATH=\"$DIR:\$PATH\"" ;;
esac
echo "Start with:  maxxing-code"
