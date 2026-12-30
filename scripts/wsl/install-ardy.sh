#!/usr/bin/env bash
# Installs NVIDIA ARDY (the body's motion model) in this Linux, where the workstation looks for it:
# ~/specter/ardy and ~/specter/venv. On Windows run it through: specter ardy
# Safe to run again: whatever is already there is kept, and downloads continue where they stopped.
set -euo pipefail

HOME_DIR="$HOME/specter"
ARDY="$HOME_DIR/ardy"
VENV="$HOME_DIR/venv"
PY="$VENV/bin/python"
# The version this was written against: the first one with the 30 fps SOMA model.
ARDY_COMMIT="${ARDY_COMMIT:-e706e27acc88070918308a10922b8f7174d0825e}"
# cu128 is the oldest PyTorch build that knows the RTX 50 series; it also runs on 20, 30 and 40.
TORCH_INDEX="${TORCH_INDEX:-https://download.pytorch.org/whl/cu128}"
LLAMA="meta-llama/Meta-Llama-3-8B-Instruct"

step() { printf '\n\033[36m== %s\033[0m\n' "$1"; }
ok() { printf '   \033[32mok  %s\033[0m\n' "$1"; }
note() { printf '   \033[33m!   %s\033[0m\n' "$1"; }
stop() { printf '   \033[31mx   %s\033[0m\n' "$1"; exit 1; }

step "Checking this computer"
SMI=$(command -v nvidia-smi || true)
[ -z "$SMI" ] && [ -x /usr/lib/wsl/lib/nvidia-smi ] && SMI=/usr/lib/wsl/lib/nvidia-smi
[ -n "$SMI" ] || stop "No NVIDIA GPU is visible here. Update the NVIDIA driver in Windows (not in Linux), run: wsl --shutdown   and try again."
GPU=$("$SMI" --query-gpu=name,memory.total --format=csv,noheader,nounits | head -1)
MEMORY=${GPU##*, }
ok "${GPU%,*} with $((MEMORY / 1024)) GB"
if [ "$MEMORY" -lt 15000 ]; then
  stop "ARDY and its text model need about 16 GB of GPU memory. The built-in body works without any."
elif [ "$MEMORY" -lt 23000 ]; then
  note "This will be tight: the text model alone takes about 14 GB. Close other programs that use the GPU."
fi
mkdir -p "$HOME_DIR"
FREE=$(df -Pk "$HOME_DIR" | awk 'NR==2 {print int($4 / 1048576)}')
if [ ! -x "$PY" ] && [ "$FREE" -lt 45 ]; then stop "About 45 GB of free disk space is needed, and $FREE GB is free."; fi

need=()
for tool in git cmake g++; do command -v "$tool" >/dev/null || need+=("$tool"); done
python3 -c 'import ensurepip, venv' 2>/dev/null || need+=(python3-venv)
if [ ${#need[@]} -gt 0 ]; then
  step "Installing Linux tools (asks for your Linux password)"
  sudo apt-get update -qq
  sudo apt-get install -y -qq git cmake build-essential python3-venv python3-dev
fi
python3 -c 'import sys; sys.exit(sys.version_info < (3, 10))' || stop "Python 3.10 or newer is needed. Ubuntu 22.04 has it: wsl --install -d Ubuntu-22.04"
ok "Tools"

step "Getting ARDY"
if [ -d "$ARDY/.git" ]; then
  ok "Already here ($(git -C "$ARDY" log -1 --format=%h))"
elif [ -e "$ARDY" ]; then
  stop "$ARDY exists but is not a copy of ARDY. Move it away and run this again."
else
  git clone --quiet https://github.com/nv-tlabs/ardy "$ARDY.part"
  git -C "$ARDY.part" checkout --quiet "$ARDY_COMMIT"
  mv "$ARDY.part" "$ARDY"
  ok "Downloaded"
fi

step "Installing PyTorch and ARDY (several GB, a few minutes)"
[ -x "$PY" ] || python3 -m venv "$VENV"
"$PY" -m pip install --quiet --upgrade pip
"$PY" -c 'import torch' 2>/dev/null || "$PY" -m pip install torch torchvision --index-url "$TORCH_INDEX"
"$PY" -c 'import ardy' 2>/dev/null || "$PY" -m pip install -e "$ARDY"
"$PY" -m pip install --quiet aiohttp 'huggingface_hub>=1.5,<2'
"$PY" -c 'import torch, sys; sys.exit(not torch.cuda.is_available())' || stop "PyTorch does not see the GPU. Update the NVIDIA driver in Windows, run: wsl --shutdown   and try again."
ok "Installed"

step "Access to the text model"
signed_in() { "$PY" -c 'import sys; from huggingface_hub import get_token; sys.exit(not get_token())'; }
allowed() {
  "$PY" - "$LLAMA" <<'PYTHON'
import sys
from huggingface_hub import HfApi
try:
    HfApi().auth_check(sys.argv[1])
except Exception as error:
    print(f"   ({type(error).__name__})")
    sys.exit(1)
PYTHON
}
if ! signed_in; then
  echo "   ARDY reads prompts with Meta's Llama 3, which Meta gives out through Hugging Face."
  echo "   1. Sign in at https://huggingface.co and accept the terms on https://huggingface.co/$LLAMA"
  echo "   2. Make a token of the type Read at https://huggingface.co/settings/tokens"
  echo "   Then paste it below. It is stored by Hugging Face's own tool in this Linux, not in Specter."
  "$VENV/bin/hf" auth login
fi
if ! allowed; then
  stop "This account may not use $LLAMA yet. Accept the terms on its page, wait for the email from Meta, then run this again."
fi
ok "Allowed"

step "Downloading the models (about 17 GB)"
"$PY" - "$LLAMA" <<'PYTHON'
import sys
from huggingface_hub import snapshot_download
files = ["*.json", "*.safetensors", "*.model", "*.txt", "*.py"]
for repo in (sys.argv[1], "McGill-NLP/LLM2Vec-Meta-Llama-3-8B-Instruct-mntp", "McGill-NLP/LLM2Vec-Meta-Llama-3-8B-Instruct-mntp-supervised"):
    snapshot_download(repo, allow_patterns=files, ignore_patterns=["original/*"])
snapshot_download("nvidia/ARDY-SOMA-RP-30FPS-Horizon60")
PYTHON
ok "Models are here"

printf '\n\033[32mARDY is installed.\033[0m The body switches to it by itself with an API model, or from Settings.\n'
echo "Built with Meta Llama 3. Licenses: THIRD_PARTY.md"
