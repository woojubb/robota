# Development

How to work on the Robota monorepo: set it up, run the checks, run the apps from source, find your way
around, and write the docs. The contribution workflow — issues, branches, commit messages and
changesets — is in [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Setup

```bash
git clone __PROJECT_REPOSITORY_URL__.git
cd robota
pnpm install
pnpm build
```

### Requirements

- **Node.js 22** — 22.23.5 or a later 22.x release (the root `engines` field; Volta and `.nvmrc` pin
  22.23.5)
- **pnpm 10.34.9** (the root `packageManager` field)
- **Module system**: ES modules only (`"type": "module"`)

## Checks

A pull request must pass all five:

```bash
pnpm build       # build every package
pnpm typecheck   # TypeScript strict check
pnpm lint        # ESLint, the repository-text, platform-neutrality and browser-runtime checks
pnpm test        # every workspace package's tests, plus the scripts' tests
pnpm deps:check  # dependency rules (dependency-cruiser)
```

For one package:

```bash
pnpm --filter @robota-sdk/<pkg> build
pnpm --filter @robota-sdk/<pkg> test
```

Running the CLI writes to `<user-state>/`. A script or test that runs it points `HOME` and
`PRODUCT_USER_STATE_DIR` at temporary directories.

## Run From Source

Each surface runs this checkout's code, not a `__PRODUCT_CLI_NAME__` installed on PATH:

```bash
pnpm cli:dev                # the terminal UI, from source — no build needed
pnpm gui:dev                # the GUI in a browser: page and CLI from source, hot reload, no build needed
pnpm gui:dev --scripted     # the same page with a deterministic sidecar: no model, no API key
pnpm app:dev                # the desktop app: builds the page and what it bundles, then opens the window
```

The CLI always runs through `scripts/dev/agent`, which starts `packages/agent-cli/src/bin.ts` with the
`product-source` export condition. `cli:dev` works in the repo root; the GUI and the desktop app serve the
directory the command was started from (or `PRODUCT_DEV_CWD`). In a folder not trusted yet, `cli:dev` asks at the
terminal whether to trust it (no starts Restricted); `gui:dev` asks the same at the terminal and
`app:dev` in its window, each with trust, start Restricted, or quit. `pnpm cli:trust` trusts the repo
root ahead of time. All of them use your own `<user-state>`.

The CLI and the desktop app build on the exact SDK versions their `package.json` files pin, so a change under an
SDK package such as `packages/agent-core` does not appear in these commands until the pin moves; their own
sources and their private product modules run from this checkout. [ARCHITECTURE.md](../../ARCHITECTURE.md) states the rule.

The desktop app reattaches to the workspace's running daemon when there is one. After changing CLI code, stop
it in the directory the app serves, so the next `app:dev` starts a daemon on the new code:

```bash
<repo>/scripts/dev/agent daemon stop
```

## Repository Layout

- `packages/` — the agent libraries (`agent-*`), their shared contracts (`agent-interface`), the
  product assembly (`agent-product`, whose `coding` subpath holds the coding capability pack) and
  `product-config`.
- `apps/` — deployable apps, none published to npm (listed below).
- `examples/` — runnable example projects. They are private workspace members for shared tooling, and
  each installs the published SDK from the registry, not the local packages.
- `content/` — the docs site's pages.
- `scripts/` — dev, docs, publish and repository-check scripts.

The [packages index](/packages/) lists every package with its summary and whether it is published on
npm. [ARCHITECTURE.md](../../ARCHITECTURE.md) explains how they depend on each other.

The apps:

| App                | What it is                                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `docs`             | The docs site, docs.__PROJECT_WEBSITE_HOST__ (Next.js static export)                                       |
| `www`              | The marketing site, __PROJECT_WEBSITE_HOST__                                                               |
| `blog`             | The blog, blog.__PROJECT_WEBSITE_HOST__ (Astro)                                                            |
| `agent-app`        | The Electron desktop app: starts or reuses the workspace's `__PRODUCT_CLI_NAME__` daemon and loads the GUI |
| `agent-web`        | Next.js host for the browser remote-control client (`/remote`)                                             |
| `remote-signaling` | WebRTC signaling relay for remote control                                                                  |
| `starter-nextjs`   | Next.js starter template with one chat API route                                                           |
| `action`           | GitHub Action that runs the CLI; not released (see [GitHub Actions](../integrations/github-action.md))     |

## Key Rules

- **TypeScript strict mode.** `any` is a lint error in production code (tests are exempt).
- **A behavior change ships with a test** that failed before the change.
- **Each package states its contract in `docs/SPEC.md`** — purpose, guarantees, invariants and
  non-goals; what the code already shows stays out of it.
- **Dependencies point one way.** `pnpm deps:check` enforces the dependency rules between packages,
  including no circular imports.
- **Conventional commits** — `feat:`, `fix:`, `docs:`, `refactor:`, `chore:`, …

[CONTRIBUTING.md](../../CONTRIBUTING.md) has the full workflow, and
[AGENTS.md](../../AGENTS.md) the working rules for coding agents in this repository.

## Writing Docs

Where each kind of doc lives:

- `content/**` — guides, examples and these pages. The docs site at docs.__PROJECT_WEBSITE_HOST__ serves them at
  `/{en,ko}/<path without .md>/` (a `README.md` is its folder's page). A Korean page comes from
  `content/ko/` when that file exists; otherwise the English page is shown.
- `packages/<pkg>/docs/*.md` — the package's pages on the site, at `/{en,ko}/packages/<pkg>/` (English
  only). `docs/README.md` opens with a one-paragraph summary, which the packages index shows.
- `packages/<pkg>/docs/SPEC.md` — the package contract.
- `packages/<pkg>/README.md` — the package page on npm and GitHub (not rendered on the site).
- The site's home page (`/en/`, `/ko/`) comes from the `home` keys in
  `apps/docs/src/messages/{en,ko}.json`. `content/README.md` is the `content/` folder's page on GitHub;
  its frontmatter `description` is the home page's meta description.

When package behavior changes, update the package README, its docs pages and the guides that describe
it in the same pull request.

**Links.** Link to another doc with a path relative to the file you are editing, pointing at the real
`.md` file — for example `../guide/cli.md` or `../../packages/agent-core/docs/SPEC.md`. Such links work
on GitHub as written. The site resolves them against the source file: a page it renders becomes that
page in the reader's locale, and any other file in the repository becomes a GitHub link on `main`. Do
not hand-write site URLs. The one exception is the generated packages index, which has no source file:
link to it as `/packages/` (the site adds the locale; GitHub opens the `packages/` folder).

The sidebar sections and the order of the guides are set in `apps/docs/src/lib/sidebar.ts`.

## Building and Deploying the Docs

```bash
pnpm docs:dev     # dev server at http://localhost:3020
pnpm docs:build   # static export to apps/docs/out, then the Pagefind search index
```

The docs site deploys itself: its Cloudflare Pages project is connected to the GitHub repository, a
push to `main` updates docs.__PROJECT_WEBSITE_HOST__. Other branches get no usable preview, so check a docs change
locally with `pnpm docs:dev` (see [apps/docs/docs/README.md](../../apps/docs/docs/README.md) for
serving a production build). The marketing site (`apps/www`, __PROJECT_WEBSITE_HOST__) and the blog
(`apps/blog`, blog.__PROJECT_WEBSITE_HOST__) deploy the same way from their own projects. See
[apps/docs/docs/README.md](../../apps/docs/docs/README.md) for the details.

## Publishing

Every package that is not `private` is published to npm under `@robota-sdk/`, each at its own version. A
published SDK package names every sibling it needs as a regular dependency at exactly the version it was built
and tested with. Private packages and the apps are never published to npm.

Releases publish from GitHub Actions. Run the **Publish to npm** workflow (`.github/workflows/publish.yml`) on
`main` with the release `tag` and the `component` (`sdk` or `cli`), then approve the `npm-publish` environment.
The tag must already exist and point at the same commit as `main`: `sdk-` and the first 12 hex digits of that
commit for the SDK packages (`sdk-0123456789ab`), `v<version>` for the CLI (`v4.4.0`). One run:

1. builds, packs and checks every package of the component;
2. retains the SDK packages whose version npm does not have yet, or the CLI. With no such SDK package the run
   ends here, green, and asks for no approval;
3. waits for one approval, then publishes those exact tarballs with npm trusted publishing (OIDC), so no npm token
   is stored anywhere and every package carries a provenance attestation. A package is uploaded only after the
   packages it depends on, and the run stops at the first failure;
4. writes a receipt of every uploaded version with its integrity to a GitHub release, whose notes list the version
   of every SDK package at that commit.

Packages are published under `latest` only, and a published version is never replaced. When a run stops half-way,
rerun its failed job while `main` is still the tagged commit: it uploads what is still missing. After `main` has
moved, tag its new commit and start a new run, which publishes the versions npm still lacks.

To run the same check without publishing anything, use a
[generated product workspace](../../packages/product-config/README.md#product-builds-and-release-workflows): the
package manifests of the source checkout name no repository, so the check refuses them there.

```bash
pnpm release:check
```

It requires `PRODUCT_PACKAGE_SCOPE`, `PROJECT_REPOSITORY_URL` and `PROJECT_NPM_REGISTRY_URL` in the environment,
taken from the selected product's configuration, and checks the SDK packages, or the CLI with
`RELEASE_COMPONENT=cli`. The packed files must be all packages of the component and name each other at exactly
their versions. For the SDK it reads which versions npm has, without a login, and lists the packages the release
would upload; those must load together with npm's own tarballs of the published siblings they name.

Before the first release of a package, the owner [stages a setup draft](https://docs.npmjs.com/staged-publishing/)
with npm 11.15 or later. In a temporary directory containing only a `package.json` with the public
package name and version `0.0.0-bootstrap.0`, run `npm stage publish --access public --tag stage`.
npm creates its reserved `0.0.0-stage` placeholder automatically. Direct publication of that version
is rejected. Leave the empty draft unapproved. Only the release workflow publishes the working package.

From the checkout, run `bash scripts/publish/configure-trusted-publishers.sh <package>` with the product
variables above. Check `npm trust list <package>` and wait for `npm view <package> versions` to include
the placeholder. A lookup by version can succeed while the full history still returns 404.

If npm authentication fails, run `npm login --registry https://registry.npmjs.org/`.
