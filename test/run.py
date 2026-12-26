#!/usr/bin/env python3
"""Checks the extension on a local model of a YouTube playlist page. No account and no network:
every request to www.youtube.com is answered from test/fixture/, and anything else is blocked.

Setup:   pip install -r test/requirements.txt && playwright install chromium
Run:     python test/run.py
         python test/run.py --packed dist/playlist-bulk-select-1.0.0.zip   (test a packed file)
         python test/run.py --picture docs/screenshot.png      (make the README picture)
"""
import argparse
import json
import pathlib
import sys
import tempfile
import zipfile
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
ORIGIN = "https://www.youtube.com"
fails = 0


def check(name, ok, detail=""):
    global fails
    fails += not ok
    print(f"{'PASS' if ok else 'FAIL'} {name}{f'  [{detail}]' if detail else ''}")


def open_browser(p, ext, profile, **options):
    # Extensions need the full Chromium, so channel="chromium" and not the small headless shell.
    return p.chromium.launch_persistent_context(
        profile, channel="chromium", headless=True,
        args=[f"--disable-extensions-except={ext}", f"--load-extension={ext}"], **options)


class Fake:
    """Stands in for www.youtube.com and keeps a log of every request."""

    def __init__(self):
        self.requests = []
        self.edits = []
        self.answer = {"status": "STATUS_SUCCEEDED"}

    def __call__(self, route):
        req = route.request
        url = urlsplit(req.url)
        self.requests.append(f"{req.method} {url.scheme}://{url.netloc}{url.path}")
        if f"{url.scheme}://{url.netloc}" != ORIGIN:
            route.abort()
        elif url.path == "/playlist":
            route.fulfill(path=ROOT / "test/fixture/index.html", content_type="text/html; charset=utf-8")
        elif url.path.startswith("/art/"):
            route.fulfill(path=ROOT / "docs" / url.path[1:], content_type="image/svg+xml")
        elif url.path == "/youtubei/v1/browse/edit_playlist":
            self.edits.append({"body": json.loads(req.post_data)})
            route.fulfill(json=self.answer)
        else:
            route.abort()


STATE = """() => ({
  boxes: document.querySelectorAll('.ytpb-check').length,
  ticked: document.querySelectorAll('.ytpb-check[aria-checked="true"]').length,
  rows: document.querySelectorAll('ytd-playlist-video-renderer, yt-lockup-view-model').length,
  bar: document.querySelector('.ytpb-bar').classList.contains('ytpb-show'),
  count: document.querySelector('.ytpb-count').textContent,
  remove: (b => b.hidden ? '' : b.textContent)(document.querySelector('.ytpb-bar [data-act=remove]')),
  toast: document.querySelector('.ytpb-toast').textContent,
  opened: window.__opened || 0,
})"""


def picture(p, ext, profile, out):
    ctx = open_browser(p, ext, profile, viewport={"width": 1000, "height": 784}, device_scale_factor=2)
    ctx.route("**/*", Fake())
    page = ctx.new_page()
    page.goto(f"{ORIGIN}/playlist?list=MINE")
    box = page.locator(".ytpb-check")
    box.nth(1).click()
    box.nth(3).click(modifiers=["Shift"])
    page.mouse.move(990, 10)
    page.wait_for_timeout(500)
    page.screenshot(path=out)
    ctx.close()
    print("wrote", out)


def run(p, ext, profile):
    fake = Fake()
    ctx = open_browser(p, ext, profile, viewport={"width": 1280, "height": 900})
    ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin=ORIGIN)
    ctx.route("**/*", fake)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type in ("error", "warning") else None)

    def load(query):
        page.goto(f"{ORIGIN}/playlist?{query}")
        page.wait_for_selector(".ytpb-check", state="attached")

    state = lambda: page.evaluate(STATE)
    press = lambda act: page.click(f".ytpb-bar [data-act={act}]")
    clip = lambda: page.evaluate("navigator.clipboard.readText()")
    ids = lambda: page.evaluate("[...document.querySelectorAll('ytd-playlist-video-renderer')].map(r => r.data.setVideoId)")
    link = lambda n: f"https://www.youtube.com/watch?v=example-{n:03d}"
    box = page.locator(".ytpb-check")

    # Your own playlist: 130 videos, 100 on the page at first.
    load("list=MINE")
    s = state()
    check("every row gets one box", s["boxes"] == s["rows"] == 100, f"{s['boxes']} boxes")
    check("the bar is hidden before a tick", not s["bar"])
    box.nth(2).click()
    s = state()
    check("a click ticks one video", s["count"] == "1 selected" and s["bar"], s["count"])
    check("the click does not open the video", s["opened"] == 0)
    box.nth(6).click(modifiers=["Shift"])
    check("Shift+click ticks the range", state()["count"] == "5 selected", state()["count"])
    press("copy")
    page.wait_for_function("document.querySelector('.ytpb-toast').textContent === 'Copied 5 links'")
    check("copied text is exact, in playlist order", clip() == " - ".join(link(n) for n in range(3, 8)))
    box.nth(4).click(modifiers=["Shift"])
    check("Shift+click on a ticked box clears the range", state()["ticked"] == 2, str(state()["ticked"]))
    page.keyboard.press("Escape")
    s = state()
    check("Esc clears and hides the bar", s["ticked"] == 0 and not s["bar"])

    box.nth(0).focus()
    page.keyboard.press("Space")
    check("Space ticks a focused box", state()["count"] == "1 selected")
    page.keyboard.press("Escape")

    # Select all loads the rest of the list first.
    page.evaluate("window.scrollTo(0, 300)")
    box.nth(5).click()
    y = page.evaluate("scrollY")
    press("all")
    page.wait_for_function("document.querySelector('.ytpb-count').textContent === '130 selected'")
    check("Select all loads and ticks all 130", state()["ticked"] == 130)
    check("Select all puts the page back where it was", page.evaluate("scrollY") == y)
    page.keyboard.press("Escape")

    # Another playlist opens while Select all is still loading.
    load("list=MINE&slow")
    box.nth(0).click()
    press("all")
    page.wait_for_timeout(300)
    page.evaluate("window.__openInApp('OTHERMINE')")
    page.wait_for_timeout(1500)
    s = state()
    check("Select all never ticks a playlist opened later", s["ticked"] == 0 and not s["bar"], str(s["ticked"]))

    # Remove: two presses, one request.
    load("list=MINE")
    before = ids()
    fake.edits.clear()
    box.nth(1).click()
    box.nth(3).click(modifiers=["Shift"])
    press("remove")
    check("the first Remove only asks", state()["remove"] == "Remove 3?" and not fake.edits, state()["remove"])
    page.click(".ytpb-bar [data-act=clear]")
    # Double clicks, quick and slow. Windows counts two clicks up to 500 ms apart as one double click.
    for name, gap in (("quick", 0), ("slow", 480)):
        box.nth(1).click()
        box.nth(3).click(modifiers=["Shift"])
        b = page.locator(".ytpb-bar [data-act=remove]").bounding_box()
        page.mouse.move(b["x"] + b["width"] / 2, b["y"] + b["height"] / 2)
        for n in (1, 2):
            page.mouse.down(click_count=n)
            page.mouse.up(click_count=n)
            page.wait_for_timeout(gap if n == 1 else 100)
        check(f"a {name} double click does not remove", not fake.edits and state()["remove"] == "Remove 3?", state()["remove"])
        press("clear")
    # Enter held down: the keyboard repeats the press until the key goes up.
    box.nth(1).click()
    box.nth(3).click(modifiers=["Shift"])
    page.focus(".ytpb-bar [data-act=remove]")
    page.keyboard.down("Enter")
    page.wait_for_timeout(500)
    page.keyboard.down("Enter")
    page.keyboard.up("Enter")
    page.wait_for_timeout(100)
    check("holding Enter does not remove", not fake.edits and state()["remove"] == "Remove 3?", state()["remove"])
    page.wait_for_timeout(500)
    press("remove")
    page.wait_for_function("document.querySelector('.ytpb-toast').textContent === 'Removed 3 videos'")
    sent = [e["body"]["actions"] for e in fake.edits]
    want = [[{"setVideoId": i, "action": "ACTION_REMOVE_VIDEO"} for i in before[1:4]]]
    check("one request removes exactly the ticked videos", sent == want)
    check("the rest of the list stays", ids() == before[:1] + before[4:])
    box.nth(0).click()
    press("remove")
    page.wait_for_function("document.querySelector('.ytpb-bar [data-act=remove]').textContent === 'Remove'")
    check("the question goes away after 4 seconds", len(fake.edits) == 1)

    # YouTube refuses.
    fake.answer = {"error": {"message": "Sorry, something went wrong."}}
    page.wait_for_timeout(450)
    page.evaluate("window.__beforeReload = true")
    press("remove")
    page.wait_for_timeout(500)
    press("remove")
    page.wait_for_function("document.querySelector('.ytpb-toast').textContent.startsWith('Sorry, something went wrong.')")
    page.wait_for_function("!window.__beforeReload && document.querySelectorAll('.ytpb-check').length")
    check("a refusal is shown and the page reloads", state()["rows"] == 100)
    fake.answer = {"status": "STATUS_SUCCEEDED"}

    # YouTube's own command is gone: say so and send nothing.
    load("list=MINE&nocommand")
    before = ids()
    fake.edits.clear()
    box.nth(0).click()
    press("remove")
    page.wait_for_timeout(500)
    press("remove")
    page.wait_for_function("document.querySelector('.ytpb-toast').textContent.startsWith('YouTube changed its page')")
    page.wait_for_timeout(1500)
    check("without YouTube's own command nothing is sent", not fake.edits and ids() == before)

    # Someone else's playlist: the newer row element, no Remove.
    load("list=THEIRS")
    box.nth(0).click()
    box.nth(2).click(modifiers=["Shift"])
    s = state()
    check("other people's playlists: tick works, Remove is hidden", s["count"] == "3 selected" and s["remove"] == "")
    press("copy")
    page.wait_for_function("document.querySelector('.ytpb-toast').textContent === 'Copied 3 links'")
    check("other people's playlists: copy works", clip() == " - ".join(link(n) for n in (1, 2, 3)))

    allowed = {f"GET {ORIGIN}/playlist", f"POST {ORIGIN}/youtubei/v1/browse/edit_playlist"}
    extra = {r for r in fake.requests if r not in allowed and not r.startswith(f"GET {ORIGIN}/art/") and not r.endswith("/favicon.ico")}
    check("no other request was made", not extra, ", ".join(sorted(extra)) or f"{len(fake.requests)} requests seen")
    check("no page errors", not errors, "; ".join(errors))
    ctx.close()


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--packed", help="test this .zip or .xpi instead of extension/")
    args.add_argument("--picture", help="write the README picture here and stop")
    args = args.parse_args()
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
        ext = ROOT / "extension"
        if args.packed:
            ext = pathlib.Path(tmp) / "extension"
            with zipfile.ZipFile(args.packed) as z:
                z.extractall(ext)
        print("extension:", args.packed or "extension/")
        profile = str(pathlib.Path(tmp) / "profile")
        if args.picture:
            picture(p, ext, profile, args.picture)
            return
        run(p, ext, profile)
    print(f"RESULT: {fails} FAILED" if fails else "RESULT: ALL PASS")
    sys.exit(1 if fails else 0)


main()
