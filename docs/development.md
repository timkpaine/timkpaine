# Site development

The website is built with SvelteKit, Vite, and Tailwind CSS. SvelteKit prerenders static files for
GitHub Pages.

## Local development

Requires Node.js 22 or newer.

```bash
pnpm install
pnpm dev --open
```

Quality checks and automatic formatting:

```bash
pnpm check
pnpm lint
pnpm fix
pnpm test
```

Production preview:

```bash
pnpm build
pnpm preview
```

## Structure

- `src/routes/` contains site pages.
- `src/lib/data/site.ts` contains organization, talk, and experience content.
- `src/lib/posts.ts` indexes posts and is the single source for the index, feed, and sitemap.
- `plugins/` holds the build-time markdown extensions described under Writing posts.
- `static/talks/` contains legacy slide decks and demos. Its paths are intentionally preserved.
- `static/static/`, `static/rsc/`, and `static/.well-known/` preserve existing public URLs.

## Package downloads

`data/package-repositories.yaml` records the public source repositories in scope. Owners marked
`all` are in scope for future discovery; owners marked `selected` include only the listed
repositories. The inventory excludes private repositories and obvious non-packages. It includes
archived repositories and the two rebooted projects under `tkp-forks`. Each owner's `role` defaults
to `developer` for projects where Tim is the primary contributor. Use `maintainer` for shared work
on projects he didn't originate on his own and `steward` for projects he joined after their founding.

`data/packages.yaml` explicitly maps repositories to their published PyPI, npm, crates.io, and
Anaconda.org package names. It supports multiple packages per repository, scoped npm names, and
conda channel/name pairs. Add newly discovered packages manually; discovery is not automatic. The
initial mappings were matched using registry source metadata and are not an exhaustive catalog.
For toolchain projects such as `capnproto`, `flatc`, `verilator`, and `systemc`, the PyPI mappings
refer to the Python wrapper or distribution, not the original upstream project. Do not map upstream
registry packages to these repositories merely because their names match. The CSV and stats page
use the `dau-dev` wrapper repository names (such as `verilator-python`) while the collector queries
PyPI by distribution name (`verilator`).

Run `pnpm downloads` to update `static/downloads.csv`, and `pnpm test:downloads` to test the
collector. The weekly GitHub Action also updates the CSV and triggers the Pages deployment when it
changes. It requires the existing `UI_REPO_TOKEN` and workflow permissions to push to `main` and
dispatch the deploy workflow.

The `/stats/` page opens with a Perspective Summary of distinct repository owners and repositories
represented in the CSV, plus downloads over the latest 1, 7, and 30 days ending on its latest daily
observation (UTC). These rolling totals exclude conda snapshots. Preset views show totals grouped
by package or organization, or the raw history including conda snapshots. Choosing a preset resets
the current filters and grouping; Perspective's controls remain available for further exploration.
The page also offers a CSV download and follows the site's themes.

Each CSV row contains `date`, `repository`, `registry`, `package`, `metric`, `downloads`, and `role`.
The current role applies to the full history of each repository. Rows
with `metric=daily` can be aggregated into daily, weekly, or monthly views in Perspective. PyPI
excludes mirrors and supplies up to 180 days of history; npm is fetched for 90 days and crates.io
provides its recent daily history. The current UTC day is excluded because it may be incomplete.
Older observations are retained and overlapping dates are refreshed.

Anaconda.org supplies a cumulative package download count, stored as `metric=total` on the date
sampled. It is not a daily count: do not sum these snapshots across dates or combine them directly
with daily rows. The collector does not infer daily conda downloads from weekly snapshots. Historical
conda data, when needed, is available separately from
[Anaconda's package download dataset](https://github.com/anaconda/anaconda-package-data), whose
coverage and update schedule differ.

All configured requests must succeed before the CSV is replaced. Removing a package mapping removes
its historical rows on the next successful update.

## Writing posts

Each post is a directory under `src/routes/writing/` holding a `+page.svx` file, with its images
alongside it. The directory name becomes the URL. `src/routes/writing/example-post/` is a permanent
draft that demonstrates every feature and backs the tests in `tests/behavior/writing.spec.ts`.

```
src/routes/writing/my-post/
  +page.svx
  diagram.png
```

Frontmatter drives the page, the index, the feed, and the sitemap:

```yaml
---
title: Post title
description: One or two sentences, used for meta description and the index.
date: 2026-09-01
tags: [optional, list]
draft: true
---
```

`title`, `description`, and `date` are required. `updated` adds `dateModified` and the sitemap
`lastmod`, and `image` overrides the social card.

`draft: true` keeps a post local. It is listed and readable under `pnpm dev`, marked with a Draft
badge, but a production build lists no drafts — so nothing links to one, and it is never prerendered.
There is no published URL to stumble on. Drafts are kept out of the feed and sitemap even locally, and
`deploy.yml` re-checks the built output before publishing.

Because the build only prerenders what it can reach from `/` and `/sitemap.xml`, a page that nothing
links to will not be built. That is what keeps drafts unpublished, but it also means a genuinely
unreachable page is a build error rather than a silent omission. Add such a page to `prerender.entries`
in `svelte.config.js`.

To preview the site exactly as deployed, run `pnpm build && pnpm preview`; the drafts disappear. The
end-to-end tests opt back in with `VITE_INCLUDE_DRAFTS=true` so they can exercise a draft.

Ordinary markdown works. A few things are wired up on top of it:

- **Images.** Relative markdown images become responsive AVIF/WebP with intrinsic dimensions. Import
  with `?enhanced` and use `Figure` when a caption or a wider layout is wanted. Do not hand-write
  `enhanced:img` tags — the markdown form and `Figure` cover both cases.
- **Footnotes.** `[^name]` in prose with `[^name]: text` at the end. Markers are renumbered to match
  the list, so names can be meaningful and reordering is safe.
- **Headings.** `h2`–`h4` get ids and anchor links automatically.
- **Code.** Fenced blocks are highlighted with Prism and are keyboard scrollable.

Social cards are generated with the browser Playwright already installs:

```bash
node scripts/og.mjs           # default card -> static/og.png
node scripts/og.mjs --posts   # per-post cards -> static/og/<slug>.png
```

Point a post at its own card with `image: /og/<slug>.png`.

## Deployment

Pushes to `main` run checks, build the static site, and deploy it through GitHub Pages. The repository
must use **GitHub Actions** as its Pages source. `static/CNAME` preserves the `tim.paine.nyc` custom
domain.
