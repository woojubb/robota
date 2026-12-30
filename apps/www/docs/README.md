# apps/www — robota-www

Public marketing website for the Robota project (configured by `PROJECT_HOMEPAGE_URL`), in English and Korean, deployed to
Cloudflare Pages. Documentation is not served here; it lives at `__PROJECT_DOCS_URL__` (`apps/docs`).

## Package

`robota-www` · private · Next.js 15 (static export) · Tailwind CSS v4 · next-intl

## Development

```bash
pnpm --filter robota-www dev       # start dev server on port 3010
pnpm --filter robota-www build     # static export → out/
pnpm --filter robota-www typecheck # TypeScript check (no emit)
pnpm --filter robota-www lint      # ESLint
```

## Deploy

Configure product selection and the generated-site build command as described in the [product configuration guide](../../../packages/product-config/README.md#public-site-builds). Direct neutral-source builds are for development and must not be published.

The Cloudflare Pages project `robota-www` is connected to the GitHub repository: a push to `main` deploys
production (`__PROJECT_WEBSITE_HOST__`, `www.__PROJECT_WEBSITE_HOST__`). Other branches get no usable preview, so check a change
locally with `pnpm --filter robota-www dev`, or build and serve the static export (with `_redirects`)
via `pnpm --filter robota-www build && pnpm --filter robota-www exec wrangler pages dev out --compatibility-date=2026-08-01`.

For a manual fallback, generate the product build before uploading it. This needs a Wrangler login:

```bash
PRODUCT_CONFIG_FILE=/absolute/path/product.env pnpm --filter robota-www run deploy
```

## Legacy documentation redirects

[`public/_redirects`](../public/_redirects) forwards legacy documentation URLs on `__PROJECT_WEBSITE_HOST__`
(`/guide/...`, `/examples/...`, `/getting-started/...`, `/packages/...` and similar, including `.html` pages)
to the matching English page on `docs.__PROJECT_WEBSITE_HOST__` with a permanent (301) redirect.
When a docs route is renamed, update the matching rule there.

## Spec

See [SPEC.md](./SPEC.md) for the full architectural contract.

## Homepage analytics

Set `SERVICE_ANALYTICS_MEASUREMENT_ID` in this Pages project's `PRODUCT_BUILD_ENV` to its GA4 web stream ID (`G-...`). The generated public configuration supplies it to the shared English/Korean document. An absent ID disables analytics and its consent controls. Do not put a measurement ID in neutral source or reuse the blog's separate stream ID.

Visitors must accept the optional analytics cookies before the Google tag loads. The footer's analytics settings allow rejection or withdrawal; the choice persists locally. Advertising storage, Google signals and ad personalization stay disabled. We send one explicit `page_view` on entry and on Next.js pathname changes, without URL query strings or fragments. Keep enhanced measurement's automatic history page views **off** for this stream to avoid duplicate page views.

After deployment, verify a fresh browser visit has no Google tag before acceptance; acceptance loads one tag; reload preserves the choice; internal navigation sends one view; rejection stops collection. In the matching GA property, check Realtime for the deployed page titles and paths. A script element or a successful deployment alone does not prove GA received events.

## Search and answer engine readiness

The twelve canonical marketing pages are exported as complete HTML. Page metadata owns the canonical, English/Korean alternatives, social previews and descriptions. The sitemap uses the same route catalog and language alternatives. Shared JSON-LD links the website, localized page, application and actual source repository. Child pages include visible breadcrumbs matching their structured data. Do not invent reviews, prices, corporate identities, credentials or update dates to qualify for search features.

`/llms.txt` is generated from the selected product identity and canonical page catalog. It points to the existing documentation indexes rather than duplicating the documentation. It is an optional discovery aid; Google does not require it or a special AI schema. Search and training crawlers are different: the existing wildcard robots permission allows both, and this change does not introduce a new training policy.

`pnpm build` runs the static search-output gate after Next.js exports the site. It checks the actual HTML, metadata, structured data, sitemap, robots, discovery index and local links/assets before publication. Public builds must use the product generator; the neutral development profile has no public canonical origin. Cloudflare's primary `pages.dev` alias receives a host-specific `noindex` header; the canonical domain remains indexable.

After a deploy, verify canonical URLs, headers, language changes and navigation in the browser. Check the sitemap and URL Inspection in the owner's Google Search Console property. Indexing, rankings, AI citations and field Core Web Vitals require external observations; a successful build is not evidence of those outcomes. Google references: [AI features](https://developers.google.com/search/docs/appearance/ai-features), [sitemaps](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap). Crawler reference: [OpenAI](https://developers.openai.com/api/docs/bots).

## Roadmap evidence

The roadmap answers two different questions. Product priorities explain why a change would matter and how to judge it. The activity strip shows which parts of that work have changed on the production branch. A change can be a fix, a removal or a revert. It does not prove that tests passed, an experiment succeeded or a capability is available.

Each production Pages build selects its exact main revision. The site builder reads up to 60 first-parent changes ending there. Each position on a card represents one change, oldest on the left. A merge is compared to its first parent once, even when it contains many commits. The initial tree or a shallow history boundary is never treated as new work. The latest related code and test links point to the revisions that introduced their respective changes. Dates use the committer's UTC date.

[The path rules](../scripts/roadmap-history.mjs) map implementation and test files to the product surfaces behind each question. A single change can touch several surfaces. Within a card it counts once. Documentation, the website, translations and unrelated files do not create activity. Test helpers in test directories count as test changes. The chart measures neither effort nor completion. No matching changes means the selected window was quiet for the tracked paths.

If local history is too short, the build tries a bounded public fetch of the same revision into a disposable repository. It uses no credentials or visitor requests. A shorter usable history shows its actual length. When no comparison is possible, the site labels the history unavailable and retains the priorities and sources. Preview and neutral builds do not publish branch activity.

Each direction has a stable link shared by both languages. The same identifier connects the topic to its history rules. Keep it when moving a topic between horizons. Source links show the existing foundation each proposal would build on.

Only change the priority text and review date when the strategy changes. When moving a tracked area, update its path rule and test alongside the move. Routine development needs no progress edits, commit tags or issue labels.
