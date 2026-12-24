# Renders the large loader's frames (D192): the Dock icon's own ribbon with its light running on, one picture per
# theme, the frames side by side. The app slides that strip in steps, so nothing is drawn while it plays.
#
# Direction and look come from scripts/icon-render.py itself: a streak's bright head leads clockwise, so the light runs
# clockwise. The pace is the menu bar glyph's (electron/tray-glyph.ts: a ray takes about 6 s to go round). The streaks sit
# a third of a turn apart, so one loop of the strip is 120 degrees, which is 2 s at that pace (.ld-strip in Loader.css).
#
# Usage: nice python3 scripts/loader-frames.py [jobs]     (needs numpy and Pillow; a few minutes)
import os, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from PIL import Image

FRAMES, SIDE = 36, 192      # 18 frames a second over 2 s; drawn at 96px, so sharp on a Retina screen
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "src", "components", "Loader")
THEMES = {"light": "light", "dark": "tile"}   # theme -> the ribbon's tone set (ribbon_geometry.TONE_SETS)
jobs = int(sys.argv[1]) if len(sys.argv) > 1 else 2

with tempfile.TemporaryDirectory() as tmp:
    def one(job):
        theme, i = job
        path = os.path.join(tmp, f"{theme}-{i}.png")
        env = dict(os.environ, ICON_SIZE="1024", ICON_TRAVEL=str(i / FRAMES), ICON_TONES=THEMES[theme], ICON_RIBBON_ONLY="1", OMP_NUM_THREADS="1")
        subprocess.run([sys.executable, os.path.join(HERE, "icon-render.py"), "0", "0", "0", path], env=env, check=True, stdout=subprocess.DEVNULL)
        return theme, i, Image.open(path).resize((SIDE, SIDE), Image.LANCZOS)
    strips = {theme: Image.new("RGBA", (FRAMES * SIDE, SIDE), (0, 0, 0, 0)) for theme in THEMES}
    with ThreadPoolExecutor(jobs) as pool:
        for theme, i, frame in pool.map(one, [(theme, i) for theme in THEMES for i in range(FRAMES)]):
            strips[theme].paste(frame, (i * SIDE, 0))
            if i == 0:   # the still the loader shows under reduced motion or on a busy Mac
                frame.save(os.path.join(OUT, f"running-still-{theme}.webp"), quality=90, method=6)
    for theme, strip in strips.items():
        strip.save(os.path.join(OUT, f"running-{theme}.webp"), quality=80, alpha_quality=90, method=6)
print("wrote", OUT)
