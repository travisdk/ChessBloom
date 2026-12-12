# Tools for checking the real app

These scripts run the **real** Tauri app, or the real WebKitGTK that it uses, on **Linux under X11**. They exist because
Playwright's Chromium and WebKit are not the same engine as the one in the desktop app, and because the native file
dialog cannot be driven by Playwright. Use them when something depends on WebKitGTK or on a native dialog (file
pickers, streams, performance of the app with its real database).

**They are not part of the `pnpm` commands, the test runs or CI.** Run them by hand.

## What you need

- Linux with X11 (they start their own virtual display with `xvfb-run`)
- `xvfb`, `xdotool` and ImageMagick (`import`, `convert`), and WebKitGTK 4.1 with the Python bindings for the probe:

  ```sh
  sudo apt install xvfb xdotool imagemagick gir1.2-webkit2-4.1 python3-gi
  ```

- `pnpm dev` running in another terminal (the app and the probes load `http://127.0.0.1:1420`)
- for `tauri-real-pick.sh`: the debug binary, built once with `pnpm tauri dev` (it ends up in `src-tauri/target/debug/chessbloom`)

Nothing here is a dependency of the project. The scripts use their own empty data folder (`XDG_DATA_HOME`), so your own
data is never touched.

## The scripts

### `webkitgtk-probe.py`: run JavaScript in the real WebKitGTK

Loads the dev server in WebKitGTK and runs a probe: the body of an async function. What it returns is printed as JSON.

```sh
echo "return { stream: typeof Blob.prototype.stream, ua: navigator.userAgent }" > /tmp/example.probe
xvfb-run -a python3 scripts/real-app/webkitgtk-probe.py /tmp/example.probe
```

A probe can `await import('/src/core/libraryImport.ts')` to time the app's own code. Probe files (`*.probe`) are output
and are ignored by git.

### `webkitgtk-native-pick.py`: pick a file with the native dialog in WebKitGTK

Opens Import in WebKitGTK, clicks the file button of a card with a real mouse click, types the path in the GTK file
dialog, and prints what the screen says over time.

```sh
xvfb-run -a python3 scripts/real-app/webkitgtk-native-pick.py collection /tmp/games.pgn 30   # or: repertoire
```

Use a short path: `xdotool` types slowly and can drop characters in long ones.

### `tauri-real-pick.sh`: the whole desktop app

Starts the real app under a virtual display, opens Import, picks a file with the native dialog and saves screenshots
(`step-*.png`) to the output folder, so that you can look at what the user sees.

```sh
BTN_X=400 BTN_Y=414 STEPS=10 INTERVAL=5 \
  xvfb-run -a -s "-screen 0 1280x900x24" scripts/real-app/tauri-real-pick.sh 800 220 /tmp/games.pgn /tmp/out
```

The first two numbers are where the card is clicked (800 220 is "Games for my game collection" in a 1180 px window);
`BTN_X` and `BTN_Y` are where the file button is. Take a first run without a file to see the layout in `step-2-card.png`,
then fill in the coordinates.
