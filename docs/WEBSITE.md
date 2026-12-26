# Public project site

The source in `website/` is a small **static project overview**, separate from
the Next.js application at `src/app/`. It does not host sign-in, workspaces,
database connections, source data, live previews, a provider, or an API.
The architecture workbench is a fictional, interactive illustration, not a
live database, analyzer result or performance measurement.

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
320–390 px wide screens: navigation and section anchors; the Capture, Model
and Review buttons using mouse and keyboard; copy the setup commands; use
Escape to close the mobile menu. Check that reduced-motion settings suppress
animation and pointer tilt. The pages and diagram remain readable without
JavaScript. A browser network inspection should show only local assets before
the visitor follows an explicit GitHub link. Do not test against a real source
database.

## Artwork and typography

The database architecture illustration is original SVG projected from
orthographic coordinates. To change its geometry, edit
`scripts/website/render_model.py` and regenerate the inline source:

```sh
python scripts/website/render_model.py --inline
python scripts/website/check_site.py
```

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
