# Contributing to Robota

Thank you for your interest in contributing. Robota is a TypeScript pnpm monorepo: the agent
libraries live under `packages/`, the apps under `apps/`, and the docs under `content/`. This guide
covers setting up the repository, the workflow a change follows, and what a pull request must pass.

Before you start, read [README.md](README.md) for what Robota is and
[ARCHITECTURE.md](ARCHITECTURE.md) for how the packages depend on each other. Participation is
governed by the [Code of Conduct](CODE_OF_CONDUCT.md). Report security vulnerabilities privately as
described in [SECURITY.md](SECURITY.md), never in a public issue.

## Setup

Requirements:

- **Node.js 22** — 22.23.5 or a later 22.x release (the root `engines` field; `.nvmrc` and Volta pin
  22.23.5).
- **pnpm 10.34.9** (the root `packageManager` field).

```bash
git clone __PROJECT_REPOSITORY_URL__
cd <checkout-directory>
pnpm install
pnpm build
```

`pnpm install` also installs the git hook (Husky): the pre-commit hook refuses a commit made
directly on `main`. Commit messages are not checked by a hook (see
[Commit messages](#commit-messages)).

## Checks

A pull request must pass all five checks. Run them before you push:

```bash
pnpm build       # build every package
pnpm typecheck   # TypeScript strict check
pnpm lint        # ESLint
pnpm test        # every workspace package's tests, plus the scripts' tests
pnpm deps:check  # dependency rules (dependency-cruiser), including no circular imports
```

CI runs these checks on every pull request into `develop` or `main`, limited to the packages the
change affects, plus a secret scan. The release checks on the packed packages run when a release is
published.

Other useful commands:

```bash
pnpm --filter @robota-sdk/<pkg> build   # one package
pnpm --filter @robota-sdk/<pkg> test
pnpm lint:fix                           # ESLint --fix, then Prettier over the repository
pnpm cli:dev                            # run the configured CLI from source, no build
pnpm cli:dev --workspace-sdk            # also run the SDK from this checkout
pnpm docs:dev                           # docs site dev server
```

Use `--workspace-sdk` to check SDK edits before publishing them. Install the dependencies of the SDK
packages you exercise in the checkout. `pnpm app:dev --workspace-sdk` uses the same mode for the
desktop app's Electron shell, renderer, and CLI sidecar. For an isolated desktop check, set
`PRODUCT_USER_STATE_DIR` to a temporary directory so the window starts a fresh daemon.

The CLI stores settings and sessions under its configured user state directory. A script or test that runs the CLI must
point `HOME` and `PRODUCT_USER_STATE_DIR` at temporary directories so it never touches your real
state. Shell commands in scripts must work on both macOS and Linux.

## Workflow

1. **Start from an issue.** Every change starts from a GitHub issue. Search the open issues first: if
   what you found belongs to an open issue, add it there instead of opening a new one. Otherwise open
   one with an issue form (bug report, feature request, or documentation).
2. **Branch from a freshly fetched `develop`.**

   ```bash
   git fetch origin
   git switch -c fix/123-short-description origin/develop
   ```

3. **Make the change, with a test.** A behavior change ships with a test that fails before the
   change and passes after it.
4. **Add a changeset** if you changed a published package (see [Changesets](#changesets)).
5. **Open a pull request into `develop`.** One issue per pull request. Describe what changed and how
   you verified it, and reference the issue (`Closes #<issue>`); a bug fix names the test that
   failed before the fix.
6. **Get CI green.** A pull request is merged only with CI green and after review. Nobody pushes to
   `develop` or `main` directly; maintainers promote `develop` to `main` through a pull request after a
   merge, apart from any release.

Issues labeled `good first issue` are a good place to start when there are open ones. For
questions and ideas, use [GitHub Discussions](__PROJECT_REPOSITORY_URL__/discussions).

## Commit messages

Commits follow [Conventional Commits](https://www.conventionalcommits.org/); no hook or CI check
enforces the format:

```
<type>(<optional scope>): <subject>
```

- `type` is one of `feat`, `fix`, `docs`, `refactor`, `test`, `perf`, `build`, `ci`, `chore`,
  `style`, `revert`.
- `scope` is usually the package or area, without the `@robota-sdk/` prefix.
- The subject does not end with a period.
- Write in English, in the present tense, and reference the issue.

```
feat(agent-core): add plugin lifecycle afterRun hook (#123)
fix(agent-cli): correct provider flag validation (#124)
docs(getting-started): add LM Studio local model path (#125)
```

## Changesets

Published packages are versioned independently with [Changesets](https://github.com/changesets/changesets).
An SDK package, every published package except the command line, names each sibling it needs in
`dependencies` as `workspace:*`, which publishes as exactly that sibling's version. Name the packages
you changed; the packages that depend on yours get their patch release by themselves. When your pull
request changes a published package, add a changeset in the same pull request:

```bash
pnpm changeset
```

It asks which packages changed and the bump type, and writes a file under `.changeset/`. Give each
package its own level. It is a `minor` when the change adds an exported name or an option of an export,
changes what an exported function or port promises (also when only its doc comment states the change),
removes or renames an export, or refuses a value that was accepted. It is a `patch` when the change
corrects behavior to what was already promised, changes nothing a caller can name, or changes
documents. A breaking change ships as a `minor` too. Describe the change for the people who use the
package: what it does now and what they need to do, if anything.
A change to an SDK package and to the command line takes two files, because each is released without the
other.
A pull request that touches only tests, docs, internal tooling, or private packages needs none, unless
it changes the desktop app and needs a new app version.
Maintainers apply the version bumps and publish; do not bump versions in your pull request.

## Code standards

- **Strict TypeScript.** `any` is a lint error in shipped source, and so are `@ts-ignore`-style
  comments. Use type-only imports (`import type`) for types.
- **No silent fallbacks.** A failure a caller depends on stays a failure; do not paper over it with an
  alternative path.
- **Validated tool input.** Tools declare their arguments with a zod schema
  (`createZodFunctionTool`), so arguments are validated before the tool runs.
- **One-way dependencies.** A package depends only on the layers below it, never on a package that
  depends on it. See [ARCHITECTURE.md](ARCHITECTURE.md) for the layers and the dependency rules.
- **Slash commands and skills.** A product slash command or skill you add or change carries a
  description written for the model (what it does, when to use it, what it returns) and a tested
  choice of whether the model may invoke it. Trust, credential and permission-widening actions stay
  user-only.
- **Follow the surrounding code**, including its naming (`I`-prefixed interfaces, `T`-prefixed type
  aliases).
- **Keep docs true.** A change users can see updates the package README or the guide under
  `content/` that describes it. A package's `docs/SPEC.md` holds its contract, invariants and design
  decisions; when you change the contract, rewrite the sentence that states it.

## License

The project is dual-licensed under AGPL-3.0 and a commercial license. Unless you state otherwise, your
contributions are provided under the same dual-license terms; see [LICENSING.md](LICENSING.md).
