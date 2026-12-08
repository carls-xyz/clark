#!/bin/sh
# Construit l'app Mac de Clark (mac/Clark.app), signée pour ce Mac seulement (signature locale « - »,
# ni compte développeur ni notarisation). « ./mac/build.sh --install » la copie dans /Applications.
set -eu
cd "$(dirname "$0")"
swift build -c release --product Clark
app="Clark.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$(swift build -c release --show-bin-path)/Clark" "$app/Contents/MacOS/Clark"
cp Info.plist "$app/Contents/Info.plist"
cp Clark.icns "$app/Contents/Resources/Clark.icns"
codesign --force --sign - "$app"
echo "Construite : $(pwd)/$app"
if [ "${1:-}" = "--install" ]; then
  # L'app ouverte est fermée d'abord, sinon la copie garde l'ancienne version en mémoire.
  osascript -e 'tell application id "local.clark.app" to quit' >/dev/null 2>&1 || true
  rm -rf "/Applications/$app"
  cp -R "$app" /Applications/
  echo "Installée : /Applications/$app"
fi
