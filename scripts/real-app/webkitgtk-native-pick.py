"""Picks a PGN file with the NATIVE file dialog of the real WebKitGTK (what the desktop app uses on Linux).

Usage: xvfb-run -a python3 scripts/real-app/webkitgtk-native-pick.py <card: collection|repertoire> <file.pgn> [seconds]
Needs `pnpm dev` running, and xdotool. Prints what the screen shows over time.
"""
import json
import subprocess
import sys
import time
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402

card, path = sys.argv[1], sys.argv[2]
seconds = float(sys.argv[3]) if len(sys.argv) > 3 else 20

win = Gtk.Window()
win.move(0, 0)
view = WebKit2.WebView()
win.add(view)
win.set_default_size(1100, 800)
win.show_all()
ctx = GLib.MainContext.default()


def pump(sec):
    end = time.time() + sec
    while time.time() < end:
        while ctx.pending():
            ctx.iteration(False)
        time.sleep(0.02)


def js(code):
    box = {}

    def done(v, res, _):
        try:
            box["v"] = v.run_javascript_finish(res).get_js_value().to_string()
        except Exception as e:  # noqa: BLE001
            box["v"] = "ERR " + str(e)

    view.run_javascript(code, None, done, None)
    end = time.time() + 10
    while "v" not in box and time.time() < end:
        pump(0.02)
    return box.get("v")


loaded = {"ok": False}
view.connect("load-changed", lambda v, e: loaded.update(ok=True) if e == WebKit2.LoadEvent.FINISHED else None)
view.load_uri("http://127.0.0.1:1420/")
while not loaded["ok"]:
    pump(0.1)
pump(1.5)
js("window.__errs=[];window.addEventListener('unhandledrejection',e=>__errs.push('unhandled: '+e.reason));window.addEventListener('error',e=>__errs.push('error: '+e.message));")
js("document.querySelector('[data-testid=\"nav-add\"]').click()")
pump(0.8)
if card == "collection":
    js("document.querySelector('[data-testid=\"add-kind-collection\"]').click()")
    pump(0.5)
    sel = "library-file"
else:
    sel = "add-file"
rect = json.loads(js(f"(()=>{{const r=document.querySelector('[data-testid=\"{sel}\"]').parentElement.getBoundingClientRect();return JSON.stringify([r.x+r.width/2,r.y+r.height/2])}})()"))
x, y = int(rect[0]), int(rect[1])
print("clicking the file button at", x, y)
subprocess.run(["xdotool", "mousemove", str(x), str(y), "click", "1"], check=True)
pump(2.0)
subprocess.run(["xdotool", "key", "ctrl+l"], check=True)
pump(0.5)
subprocess.run(["xdotool", "type", "--delay", "20", path], check=True)
pump(0.3)
subprocess.run(["xdotool", "key", "Return"], check=True)
t0 = time.time()
last = None
while time.time() - t0 < seconds:
    pump(0.5)
    snap = js("(()=>{const g=(i)=>document.querySelector(`[data-testid=\"${i}\"]`);return JSON.stringify({progress:g('library-progress')?.innerText,message:g('library-message')?.innerText,reading:g('add-reading')?.innerText,hint:!!g('add-collection-hint'),preview:!!g('add-preview'),error:g('add-error')?.innerText,errs:window.__errs})})()")
    if snap != last:
        print(f"{time.time()-t0:5.1f}s", snap)
        last = snap
