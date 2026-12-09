#!/bin/bash
# Installe Clark sur un Mac, depuis le dossier du dépôt cloné :
#   git clone https://github.com/carls-xyz/clark.git ~/Developer/clark && cd ~/Developer/clark && scripts/install-mac.sh
#
# Options :
#   --dictee   télécharge aussi le modèle de dictée (whisper, environ 470 Mo)
#   --app      construit et installe l'app Mac (/Applications/Clark.app)
#
# Le script s'arrête à la première erreur et peut être relancé : ce qui est déjà en place est sauté.
# Il ne demande aucun mot de passe : s'il manque Homebrew, il dit comment l'installer et s'arrête.
# Après : ouvre http://localhost:4310, l'accueil te guide (ton prénom, le moteur, les connexions).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
PORT="${CLARK_WEB_PORT:-4310}"
DICTEE=0
APP=0
for arg in "$@"; do
  case "$arg" in
    --dictee) DICTEE=1 ;;
    --app) APP=1 ;;
    *) echo "Option inconnue : $arg (voir l'en-tête du script)" >&2; exit 2 ;;
  esac
done
step() { printf '\n── %s\n' "$1"; }
has() { command -v "$1" >/dev/null 2>&1; }

if [ "$(uname -s)" != "Darwin" ]; then
  echo "Ce script est pour macOS. Sur un serveur Ubuntu : scripts/install-linux.sh." >&2
  exit 1
fi

step "Homebrew"
if ! has brew; then
  [ -x /opt/homebrew/bin/brew ] && eval "$(/opt/homebrew/bin/brew shellenv)"
fi
if ! has brew; then
  cat >&2 <<'EOF'
Homebrew manque. Installe-le (il demande ton mot de passe), puis relance ce script :
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
EOF
  exit 1
fi

step "Outils (Node, git, GitHub, vidéo, sauvegardes, dictée)"
for pkg in node git gh ffmpeg restic whisper-cpp; do
  brew list --formula "$pkg" >/dev/null 2>&1 || brew install "$pkg"
done
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 26 ]; then
  echo "Clark a besoin de Node 26 ou plus (ici : $(node --version)). Mets-le à jour : brew upgrade node" >&2
  exit 1
fi

step "Outils des moteurs (Claude Code, Codex)"
has claude || npm install -g @anthropic-ai/claude-code
has codex || npm install -g @openai/codex

step "Chrome (navigateur de Clark)"
if [ -d "/Applications/Google Chrome.app" ]; then
  echo "Chrome est là."
else
  echo "Chrome manque : installe-le depuis https://www.google.com/chrome/ pour que Clark ait son navigateur. Le reste marche sans."
fi

if [ "$DICTEE" = 1 ]; then
  step "Modèle de dictée (whisper, environ 470 Mo)"
  mkdir -p data/whisper
  [ -s data/whisper/ggml-small.bin ] || curl -fL -o data/whisper/ggml-small.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin
fi

step "Clark"
npm ci
if [ ! -f .env ]; then
  cp .env.example .env
  echo "Créé : .env (tout se règle aussi depuis l'interface)."
fi
chmod 600 .env
npm run cli:install >/dev/null 2>&1 || true

step "Service (Clark démarre avec ta session et tourne en tâche de fond)"
scripts/service.sh install

if [ "$APP" = 1 ]; then
  step "App Mac"
  mac/build.sh --install
fi

cat <<EOF

Clark est installé et tourne : http://localhost:$PORT
L'accueil te guide, une fois :
  1. Toi : ton prénom et ton fuseau horaire (Réglages › Toi et Clark).
  2. Un moteur : Réglages › Moteurs › Connecter Claude ou Codex (abonnement ou clé d'API).
  3. Si tu veux : Google (mails, agenda), Telegram, Slack, ton coffre Obsidian (Réglages › Connexions).
Pour lui parler depuis ton iPhone, sans rien mettre sur Internet : docs/GUIDE.md › Tailscale.
EOF
