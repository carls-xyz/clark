#!/bin/bash
# Lance Clark pour le service (launchd sur le Mac, systemd sur Linux). Ne pas lancer à la main : utilise scripts/service.sh.
# « exec -a clark-agent » : le processus s'appelle clark-agent, pas node, pour qu'on le reconnaisse dans le
# Moniteur d'activité (et qu'un outil de ménage ne le prenne pas pour un serveur oublié).
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
mkdir -p data/logs
# Journal tournant : au-delà de 5 Mo, l'ancien part en .1 (un seul gardé).
log=data/logs/clark.log
if [ -f "$log" ] && [ "$(wc -c <"$log")" -gt 5242880 ]; then mv -f "$log" "$log.1"; fi
exec -a clark-agent "$(command -v node)" src/index.ts >>"$log" 2>&1
