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
        self.entities = {}
        self.edges = []
        self.tab_names = []
        self.entity_selections = []
        self.picker_options = []
        self.active_node = None
        self.active_picker = False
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
        if "data-wb-node" in attrs:
            assert tag == "button" and "disabled" in attrs
            self.active_node = attrs["data-wb-node"]
            assert self.active_node not in self.entities
            self.entities[self.active_node] = {}
        if "data-field-name" in attrs:
            fields = self.entities[self.active_node]
            name = attrs["data-field-name"]
            assert name not in fields
            fields[name] = (attrs["data-field-type"], attrs["data-field-key"])
        if "data-link-kind" in attrs:
            assert tag == "path"
            self.edges.append(tuple(attrs["data-link-" + key] for key in
                                    ("from", "from-field", "to", "to-field", "kind")))
        if "data-wb-tab" in attrs:
            assert tag == "button" and attrs["role"] == "tab" and "disabled" in attrs
            self.tab_names.append((attrs["data-wb-tab"], attrs["aria-selected"], attrs["tabindex"]))
        if "data-wb-select" in attrs:
            assert tag == "button" and "disabled" in attrs
            self.entity_selections.append((attrs["data-wb-select"], attrs["aria-pressed"]))
        if attrs.get("id") == "wb-entity-select":
            assert tag == "select" and "disabled" in attrs
            self.active_picker = True
        if self.active_picker and tag == "option":
            self.picker_options.append((attrs["value"], "selected" in attrs))

    def handle_endtag(self, tag):
        if tag == "button":
            self.active_node = None
        if tag == "select":
            self.active_picker = False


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
    # Fixed fictional source of truth. Fail if a visual relationship, selection,
    # or key declaration diverges from the sample used by the local preview.
    sample = pages[SITE / "index.html"]
    assert sample.entities == {
        "auth.users": {"id": ("uuid", "PK"), "email": ("text", "")},
        "sales.orders": {"id": ("uuid", "PK"), "user_id": ("uuid", "FK"), "product_hint": ("uuid", "")},
        "sales.order_items": {"id": ("uuid", "PK"), "order_id": ("uuid", "FK"), "product_id": ("uuid", "FK")},
        "catalog.products": {"id": ("uuid", "PK"), "sku": ("text", "")},
    }, sample.entities
    assert len(sample.edges) == 4 and set(sample.edges) == {
        ("sales.orders", "user_id", "auth.users", "id", "declared"),
        ("sales.order_items", "order_id", "sales.orders", "id", "declared"),
        ("sales.order_items", "product_id", "catalog.products", "id", "declared"),
        ("sales.orders", "product_hint", "catalog.products", "id", "inferred"),
    }, sample.edges
    for source, field, target, key, kind in sample.edges:
        assert sample.entities[source][field][1] == ("FK" if kind == "declared" else "")
        assert sample.entities[target][key][1] == "PK"
    expected = [(name, str(name == "sales.orders").lower()) for name in sample.entities]
    assert sorted(sample.entity_selections) == sorted(expected * 2), sample.entity_selections
    assert sorted(sample.picker_options) == sorted((name, name == "sales.orders") for name in sample.entities)
    assert sample.tab_names == [("schema", "true", "0"), ("impact", "false", "-1"), ("review", "false", "-1")]
    print("Three pages: unique IDs and headings, local resources and links, documentation paths, CSP, exact fictional relationships and controls PASS.")


if __name__ == "__main__":
    main()
