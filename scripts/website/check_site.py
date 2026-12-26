"""Static project-site integrity checks; Python standard library, no network."""
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit, unquote
import re

REPO = Path(__file__).resolve().parents[2]
SITE = REPO / "website"
PAGES = ("index.html", "architecture.html", "start.html")
GITHUB = "https://github.com/AnshRoshan/db-architect"
CSP = "connect-src 'none'; object-src 'none'"


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__(convert_charrefs=True)
        self.path = path
        self.ids = set()
        self.links = []
        self.resources = []
        self.controls = []
        self.csp = []
        self.current = []
        self.h1 = 0
        self.stages = []
        self.hero_art = []
        self.feed(path.read_text(encoding="utf-8"))

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        assert not any(key.startswith("on") for key in attrs), (self.path, tag)
        if "id" in attrs:
            assert attrs["id"] not in self.ids, (self.path, "duplicate", attrs["id"])
            self.ids.add(attrs["id"])
        if tag == "h1":
            self.h1 += 1
        if tag == "a" and "href" in attrs:
            self.links.append(attrs["href"])
            if attrs.get("aria-current") == "page":
                self.current.append(attrs["href"])
        if tag in ("script", "img", "iframe", "object", "video", "audio", "source", "embed"):
            assert tag not in ("iframe", "object", "video", "audio", "embed"), (self.path, tag)
            assert "src" in attrs, (self.path, tag, "no local src")
            self.resources.append(attrs["src"])
        if tag == "link" and "href" in attrs:
            self.resources.append(attrs["href"])
        if tag == "meta" and attrs.get("http-equiv", "").lower() == "content-security-policy":
            self.csp.append(attrs["content"])
        if "aria-controls" in attrs:
            self.controls.extend(attrs["aria-controls"].split())
        if "data-copy" in attrs:
            self.controls.append(attrs["data-copy"])
        if "data-stage-choice" in attrs:
            assert tag == "button" and "disabled" in attrs
            self.stages.append((attrs["data-stage-choice"], attrs["aria-pressed"], attrs["aria-controls"]))
        if "model-render" in attrs.get("class", "").split():
            assert tag == "img" and attrs.get("alt")
            self.hero_art.append((attrs["src"], attrs["width"], attrs["height"], attrs["alt"]))


def resolve(base, value):
    url = urlsplit(value)
    assert not url.scheme and not url.netloc and not url.path.startswith("/"), value
    dest = (base.parent / unquote(url.path)).resolve() if url.path else base.resolve()
    assert dest.is_relative_to(SITE) and dest.is_file(), (base, value, dest)
    return dest, url.fragment


def main():
    pages = {SITE / name: Page(SITE / name) for name in PAGES}
    for path, page in pages.items():
        assert page.h1 == 1, path
        assert page.current == [path.name, path.name], (path, page.current)
        if path.name in ("index.html", "start.html"):
            assert page.controls, path
        assert set(page.controls) <= page.ids, (path, page.controls)
        assert len(page.csp) == 1 and CSP in page.csp[0], path
        for link in page.links:
            if link.startswith(GITHUB):
                if link.startswith(GITHUB + "/blob/main/"):
                    p = link.removeprefix(GITHUB + "/blob/main/").split("#", 1)[0]
                    assert (REPO / p).is_file(), (path, link)
                else:
                    assert link in (GITHUB, GITHUB + "/issues"), (path, link)
            else:
                dest, fragment = resolve(path, link)
                if fragment:
                    assert dest in pages and fragment in pages[dest].ids, (path, link)
        for asset in page.resources:
            dest, fragment = resolve(path, asset)
            assert not fragment, (path, asset)
    css = SITE / "styles.css"
    for asset in re.findall(r'url\(["\']?([^"\')]+)["\']?\)', css.read_text(encoding="utf-8")):
        resolve(css, asset)
    overview = pages[SITE / "index.html"]
    assert overview.stages == [
        ("capture", "true", "stage-detail"),
        ("model", "false", "stage-detail"),
        ("review", "false", "stage-detail"),
    ], overview.stages
    assert len(overview.hero_art) == 1
    src, width, height, alt = overview.hero_art[0]
    assert (src, width, height) == ("assets/architecture-hero.webp", "900", "531")
    assert "Blender 3D" in alt and "no live data or execution" in alt, alt
    raster = SITE / src
    data = raster.read_bytes()
    assert data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    assert 1000 < len(data) <= 350 * 1024, len(data)
    assert (REPO / "scripts" / "website" / "render_hero.py").is_file()
    print("Three pages: unique IDs/headings, local resources/links, documentation paths, CSP, stage controls and optimized original 3D render PASS.")



if __name__ == "__main__":
    main()
