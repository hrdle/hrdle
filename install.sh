#!/bin/bash
# Hrdle installer
# Usage: curl -fsSL https://raw.githubusercontent.com/hrdle/hrdle/main/install.sh | bash

set -e

# Colored output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

info() { echo -e "${GREEN}[INFO]${NC} $1"; }
warn() { echo -e "${YELLOW}[WARN]${NC} $1"; }
error() { echo -e "${RED}[ERROR]${NC} $1"; exit 1; }

# Detect the OS and architecture
detect_platform() {
  local os arch
  os=$(uname -s | tr '[:upper:]' '[:lower:]')
  arch=$(uname -m)

  case "$os" in
    linux) os="linux" ;;
    darwin) os="macos" ;;
    *) error "Unsupported OS: $os" ;;
  esac

  case "$arch" in
    x86_64|amd64) arch="x64" ;;
    arm64|aarch64) arch="arm64" ;;
    *) error "Unsupported architecture: $arch" ;;
  esac

  # Currently supported platforms
  if [[ "$os" == "linux" && "$arch" == "x64" ]]; then
    echo "hrdle-linux-x64"
  elif [[ "$os" == "macos" && "$arch" == "arm64" ]]; then
    echo "hrdle-macos-arm64"
  else
    error "Unsupported platform: $os-$arch (supported: linux-x64, macos-arm64)"
  fi
}

# Check dependencies
check_dependencies() {
  info "Checking dependencies..."

  # Rex — Hrdle runs every session on a Rex server, so this is required.
  #
  # Installed here rather than reported as a missing prerequisite: stopping
  # turns a one-line install into "run it, watch it fail, install Rex, run the
  # same line again". macOS has no install script; the Rex app carries the
  # server and the CLI, so there the person is sent to it.
  # The Rex app keeps its CLI inside the bundle, off PATH, unless it came from
  # Homebrew's cask.
  local rex_bin=""
  if command -v rex &> /dev/null; then
    rex_bin="$(command -v rex)"
  elif [[ -x "$HOME/.local/bin/rex" ]]; then
    rex_bin="$HOME/.local/bin/rex"
  elif [[ "$(uname -s)" == "Darwin" ]]; then
    local app
    for app in "/Applications/Rex.app" "$HOME/Applications/Rex.app"; do
      if [[ -x "$app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex" ]]; then
        rex_bin="$app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex"
        break
      fi
    done
  fi

  if [[ -z "$rex_bin" ]]; then
    if [[ "$(uname -s)" == "Darwin" ]]; then
      warn "Rex is not installed"
      echo "  Install the Rex app from https://www.superlogical.com/rex/download"
      echo "  then run this installer again."
      exit 1
    fi
    if [[ -n "${HRDLE_SKIP_REX:-}" ]]; then
      warn "Rex is not installed, and HRDLE_SKIP_REX is set"
      echo "  curl -fsSL https://pkgs.superlogical.com/rex/install.sh | sh -s -- --user"
      exit 1
    fi
    info "Rex is missing. Installing it now (HRDLE_SKIP_REX=1 to do it yourself)"
    # Downloaded first: in a pipe, a failed download would hand sh an empty
    # script and look like success.
    local rex_installer
    rex_installer="$(curl -fsSL https://pkgs.superlogical.com/rex/install.sh)" ||
      error "Could not download the Rex installer. See https://www.superlogical.com/rex/"
    sh -s -- --user <<< "$rex_installer" ||
      error "Rex install failed. See https://www.superlogical.com/rex/"
    # A binary installed a second ago may not be on PATH in this process yet.
    hash -r 2>/dev/null || true
    if command -v rex &> /dev/null; then
      rex_bin="$(command -v rex)"
    elif [[ -x "$HOME/.local/bin/rex" ]]; then
      rex_bin="$HOME/.local/bin/rex"
    else
      error "Rex installed but is not on PATH. Open a new shell and run this installer again."
    fi
  fi
  info "  rex: $("$rex_bin" --autostart=false version 2>/dev/null | head -1 || echo 'installed')"

  # Tailscale
  #
  # Not installed for you, unlike Rex: it needs sudo, its package route
  # differs per distribution, and a half-applied network daemon is a worse place
  # to be left than a missing one.
  if ! command -v tailscale &> /dev/null; then
    warn "Tailscale is not installed"
    echo "  Linux: curl -fsSL https://tailscale.com/install.sh | sh"
    echo "  macOS: brew install tailscale   (the App Store build ships no CLI)"
    echo ""
    echo "  Then allow certificate generation, once:"
    echo "    sudo tailscale set --operator=\$USER"
    exit 1
  fi
  info "  tailscale: $(tailscale version | head -1)"

  # Claude Code (optional)
  if command -v claude &> /dev/null; then
    info "  claude: $(claude --version 2>/dev/null || echo 'installed')"
  else
    warn "Claude Code is not installed (you can install it later)"
  fi
}

# Download the latest release
download_latest() {
  local binary_name="$1"
  local install_dir="${HRDLE_INSTALL_DIR:-$HOME/bin}"
  local install_path="$install_dir/hrdle"

  info "Fetching the latest release..."
  local latest_url="https://api.github.com/repos/hrdle/hrdle/releases/latest"
  local download_url

  download_url=$(curl -fsSL "$latest_url" | grep "browser_download_url.*$binary_name" | head -1 | sed 's/.*"browser_download_url": *"//' | sed 's/".*//')

  if [[ -z "$download_url" ]]; then
    error "No download URL found for: $binary_name"
  fi

  local version=$(echo "$download_url" | sed 's/.*\/v/v/' | sed 's/\/.*//')
  info "Version: $version"

  # Create the install directory
  mkdir -p "$install_dir"

  # Back up an existing binary
  if [[ -f "$install_path" ]]; then
    info "Backing up the existing binary: ${install_path}.bak"
    mv "$install_path" "${install_path}.bak" 2>/dev/null || true
  fi

  # Download
  info "Downloading: $download_url"
  curl -fsSL "$download_url" -o "$install_path"
  chmod +x "$install_path"

  info "Installed: $install_path"
  echo ""
  "$install_path" --version
}

# Tell the user how to add it to PATH
show_path_instruction() {
  local install_dir="${HRDLE_INSTALL_DIR:-$HOME/bin}"

  if [[ ":$PATH:" != *":$install_dir:"* ]]; then
    echo ""
    warn "$install_dir is not in PATH"
    echo "  Add the following to .bashrc or .zshrc:"
    echo ""
    echo "    export PATH=\"\$HOME/bin:\$PATH\""
    echo ""
  fi
}

# Finish the job: certificate permission, the service, and the address.
#
# This used to print four numbered instructions and stop. Every one of them is
# something this script is standing right next to and could simply do, and each
# one left as homework is another chance to stop halfway — the phone app's setup
# wizard exists precisely because that list was too long. What cannot be done
# for the user is the sudo line, and that is the only one still printed.
finish_setup() {
  local install_path="${HRDLE_INSTALL_DIR:-$HOME/bin}/hrdle"

  # Certificate permission.
  #
  # `sudo -n` rather than plain `sudo`: this script is usually running as
  # `curl ... | bash`, where stdin is the pipe the script itself arrived
  # through, so a password prompt has nowhere to read an answer from and would
  # hang or fail confusingly. If a cached credential is there it goes through
  # silently; if not, this is the one line the user still has to type.
  echo ""
  if sudo -n tailscale set --operator="$USER" 2>/dev/null; then
    info "Certificate generation allowed for $USER"
  else
    warn "One command still needs you, because sudo cannot prompt from a piped script:"
    echo ""
    echo "    sudo tailscale set --operator=\$USER"
    echo ""
    echo "  Without it Hrdle cannot issue its HTTPS certificate. Run it, then:"
    echo "    hrdle setup"
    echo ""
    return
  fi

  # The service. Registered without a password: anyone on the tailnet can reach
  # it, which for most people is their own devices only. `hrdle setup -P secret`
  # re-runs this with one.
  if [[ -n "${HRDLE_NO_SERVICE:-}" ]]; then
    info "Skipping service registration (HRDLE_NO_SERVICE is set)"
    echo ""
    echo "  Start it yourself:            hrdle"
    echo "  Then open:                    https://<your-tailscale-host>:5924"
    echo "  Or register the service:      hrdle setup"
    echo ""
    return
  fi

  info "Registering the service..."
  if ! "$install_path" setup; then
    warn "Service registration failed. Try it by hand: hrdle setup"
    return
  fi

  # The address the phone has to be told.
  #
  # Printed here rather than described, because this is the moment it is needed:
  # the server is up, the person is looking at this window, and the alternative
  # is typing a Tailscale FQDN into a phone.
  #
  # Falls back to `qr`, the old name for this: the script comes from main but
  # the binary comes from the latest release, so between merging this and
  # cutting that release every fresh install would otherwise end in silence.
  "$install_path" address || "$install_path" qr || true
}

main() {
  echo ""
  echo "======================================"
  echo "  Hrdle installer"
  echo "======================================"
  echo ""

  # Detect the platform
  local binary_name
  binary_name=$(detect_platform)
  info "Platform: $binary_name"

  # Check dependencies
  check_dependencies

  # Download and install
  download_latest "$binary_name"

  # PATH instructions
  show_path_instruction

  # Certificate permission, the service, and the address for the phone
  finish_setup
}

main "$@"
