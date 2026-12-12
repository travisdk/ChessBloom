#!/bin/bash
# Runs the REAL desktop app (the debug binary, WebKitGTK inside) under a virtual display with its own empty data folder,
# opens Import and picks a file with the native dialog. Needs `pnpm dev` running (the app loads it), xdotool and ImageMagick.
# Usage: xvfb-run -a -s "-screen 0 1280x900x24" scripts/real-app/tauri-real-pick.sh <card x y> <file> <out-dir>
# Optional environment: BTN_X, BTN_Y (the file button; default 400 414), STEPS and INTERVAL (screenshots after the pick).
# Writes screenshots out-dir/step-*.png so that what the user sees can be checked.
set -u
CARD_X=$1; CARD_Y=$2; FILE=$3; OUT=$4
mkdir -p "$OUT/xdg"
export XDG_DATA_HOME=$OUT/xdg/data XDG_CONFIG_HOME=$OUT/xdg/config XDG_CACHE_HOME=$OUT/xdg/cache
cd "$(dirname "$0")/../../src-tauri"
./target/debug/chessbloom > "$OUT/app.log" 2>&1 &
APP=$!
sleep 10
xdotool mousemove 712 34 click 1; sleep 1.5
import -window root "$OUT/step-1-import.png"
xdotool mousemove "$CARD_X" "$CARD_Y" click 1; sleep 1
import -window root "$OUT/step-2-card.png"
# the file button of the chosen card is at BTN_X BTN_Y
xdotool mousemove "${BTN_X:-400}" "${BTN_Y:-414}" click 1; sleep 2
import -window root "$OUT/step-3-dialog.png"
xdotool key ctrl+l; sleep 0.5
xdotool type --delay 60 "$FILE"; sleep 0.3
xdotool key Return
for i in $(seq 1 "${STEPS:-6}"); do sleep "${INTERVAL:-3}"; import -window root "$OUT/step-4-after-$i.png"; done
kill $APP
