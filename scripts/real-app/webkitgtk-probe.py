"""Runs a JavaScript probe in the real WebKitGTK (the engine the desktop app uses on Linux) against the dev server.

Usage: xvfb-run -a python3 scripts/webkitgtk-probe.py [probe-file] [url]
The probe is an async function body; its return value (JSON) is printed. Start `pnpm dev` first.
"""
import json
import sys
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402

probe = open(sys.argv[1] if len(sys.argv) > 1 else "scripts/probe-streams.probe").read()
url = sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:1420/"

win = Gtk.Window()
view = WebKit2.WebView()
win.add(view)
win.set_default_size(900, 600)
win.show_all()
state = {"started": False, "ticks": 0}


def on_load(v, event):
    if event == WebKit2.LoadEvent.FINISHED and not state["started"]:
        state["started"] = True
        js = "(async()=>{try{const r=await (async()=>{%s})();document.title='RESULT:'+JSON.stringify(r)}catch(e){document.title='RESULT:'+JSON.stringify({error:String(e&&e.stack||e)})}})()" % probe
        v.run_javascript(js, None, None, None)


def poll():
    state["ticks"] += 1
    t = view.get_title() or ""
    if t.startswith("RESULT:"):
        print(json.dumps(json.loads(t[7:]), indent=2, ensure_ascii=False))
        Gtk.main_quit()
        return False
    if state["ticks"] > 300:
        print("timeout; title =", t)
        Gtk.main_quit()
        return False
    return True


view.connect("load-changed", on_load)
GLib.timeout_add(100, poll)
view.load_uri(url)
Gtk.main()
