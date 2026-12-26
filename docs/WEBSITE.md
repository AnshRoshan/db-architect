# Public project site

The source in `website/` is a small **static project overview**, separate from
the Next.js application at `src/app/`. It does not host sign-in, workspaces,
database connections, source data, live previews, a provider, or an API.
The architecture workbench is a fictional, interactive illustration, not a
live database, analyzer result or performance measurement. The workbench uses
a fixed commerce schema with four entities, three declared references and one
separate inferred mapping.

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
320–390 px wide screens: navigation and section anchors; select a table in the
Schema map or entity picker; step through Impact and Review using mouse and
keyboard; copy the setup commands; use Escape to close the mobile menu.
Check that reduced-motion settings suppress transitions. The pages and
diagram remain readable without JavaScript. A browser network inspection
should show only local assets before the visitor follows an explicit GitHub
link. Do not test against a real source database.

An optional browser smoke test (using the project's existing Playwright
development dependency and locally installed Chromium) exercises every
fictional entity and both path directions, keyboard tabs, mobile layout and
menu, copy commands, offline-only requests and the no-JavaScript fallback:

```sh
node scripts/website/check_workbench.mjs
```

If your environment already supplies Chromium, set `CHROMIUM_EXECUTABLE`
to its local executable. The test hosts only `website/` on loopback under
the real project subpath and never calls the application or a provider.

## Workbench and typography

The product-like preview is original HTML/CSS with an inline SVG for the
table-level relationship arrows. Its fixed graph is defined in
`website/index.html`. `website/site.js` reads that fixture, shows one shortest
declared path per reached entity in either direction, and keeps inferred
mappings out of traversal. Review illustrates a hypothetical field rename
and the selected table's captured neighborhood; it is not an actual
analyzer result, field-specific dependency assessment, migration or query.
Keep the exact synthetic relationships in both website checks synchronized
when intentionally changing the fixture. Do not introduce any real schema,
credentials, runtime lineage or measured data.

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
