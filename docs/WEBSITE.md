# Public project site

The source in `website/` is a small **static project overview**, separate from
the Next.js application at `src/app/`. It does not host sign-in, workspaces,
database connections, source data, live previews, a provider, or an API.
The compact architecture illustration is an original Blender-rendered 3D
scene, not a live 3D web app, database, analyzer result or performance
measurement. It depicts fictional relational, document and key-value
sources connected to a canonical schema model and an evidence review pack.
The stage buttons explain Capture, Model and Review; they never query
a database, apply a migration or send data.

## Preview locally

No npm/Bun install or credentials are needed for these static pages:

```sh
python -m http.server 8000 --bind 127.0.0.1 --directory website
```

Open `http://127.0.0.1:8000/`, then explore Architecture and Get started.
The real application is launched separately using the README instructions.
Its interactive demo requires an application metadata PostgreSQL database;
it seeds example models, so no separate source database is needed.

```sh
python scripts/website/check_site.py
node --check website/site.js
```

All three pages and assets use relative URLs so they also work under the
project path `/db-architect/`. Manually smoke-check the site on desktop and
320–390 px wide screens: navigation and section anchors; step through
Capture, Model and Review using mouse and keyboard; copy the setup
commands; use Escape to close the mobile menu. Reduced-motion settings
must suppress the decorative entrance and stage highlights. The pages and
rendered diagram remain readable without JavaScript. Network inspection
should show only local assets before the visitor follows an explicit GitHub
link. Do not test against a real source database.

An optional browser smoke test (using the project's existing Playwright
development dependency and locally installed Chromium) exercises the compact
render, stage selection, responsive layout, keyboard, navigation, copy,
no external requests and the no-JavaScript fallback:

```sh
node scripts/website/check_workbench.mjs
```

If your environment already supplies Chromium, set `CHROMIUM_EXECUTABLE`
to its local executable. The test hosts only `website/` on loopback under
the real project subpath, never calling the application or a provider.

## Original 3D artwork and typography

`scripts/website/render_hero.py` builds the actual editable Blender scene
procedurally, including beveled meshes, curved optical traces, original
materials, typography, lighting and an orthographic camera. Blender
4.3.2 rendered the original illustration using CPU Cycles (48 samples),
without external art assets. The checked-in transparent WebP is the
optimized still render, not a live WebGL scene. CSS supplies only a subtle
entrance and stage highlight.

To regenerate it using Blender 4.3+ and Pillow (offline):

```sh
blender -b -t 6 -P scripts/website/render_hero.py -- \
  --output /tmp/db-architect-hero.png --width 900 --samples 48 \
  --blend /tmp/db-architect-hero.blend
python -c 'from PIL import Image; Image.open("/tmp/db-architect-hero.png").save("website/assets/architecture-hero.webp", quality=88, method=6)'
python scripts/website/check_site.py
```

The optional `--blend` path saves an editable native Blender scene outside
the website. Do not publish the scene, renderer, dependencies or source
data to Pages. The exact render may vary across Blender builds; visual
and browser checks verify the compiled asset and fixed stage controls.
The former interactive ER-map workbench remains in the project history
(#63), not duplicated on the landing page.

The brand's database glyph is consistent with the app identity. DM Sans and
Space Grotesk are self-hosted fonts under the included SIL Open Font License
notices in `website/assets/fonts/`. Do not replace these files with remote
fonts or add third-party analytics. The public site has an explicit local-only
resource policy.

## Publication (only after review)

This change prepares source; it does not itself enable Pages or deploy
anything. Repository owners must first select GitHub Pages **Deploy from a
branch**, `gh-pages`, `/(root)` in repository Settings → Pages if the site
is not enabled. Use the existing source review process and publish only after
the relevant main checks pass.

The `website/` tree contains only deployable static files: the three HTML
pages, CSS, local script, complete local assets with font notices, a copy
of the project MIT LICENSE, and `.nojekyll`. Publish that exact tree at
the branch root (not an enclosing `website/` directory). Do not publish
`scripts/website/`, the Next.js app, `.env*`, dependencies, private
configuration, application artifacts, or user data. Preserve the existing
branch history and use a normal fast-forward commit for subsequent updates.
No provider keys or server configuration belong in the Pages branch.

After GitHub's Pages build/deployment succeeds, verify the actual published
URL and direct architecture/start links, local asset requests and hashes
against the reviewed tree. Only then update the repository homepage/README
with the verified URL. A website refresh is not a package release or a hosted
DB Architect deployment.
