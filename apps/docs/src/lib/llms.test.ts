import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MONOREPO_ROOT } from './content';
import { generateLlmDocuments, publishedDocs, rewriteLlmMarkdown } from './llms';

const identity = {
  displayName: 'Fixture',
  docsUrl: 'https://docs.example.test/reference/',
  repositoryUrl: 'https://github.com/example/project.git',
};
const DOCS = 'https://docs.example.test/reference/en';
const REPOSITORY = 'https://github.com/example/project';

/** A documentation tree with one case of each rule. */
const TREE: Record<string, string> = {
  'llms.txt': `# Project interfaces

> [VISION.md](VISION.md) owns the direction.

## Capabilities

- [packages/alpha/README.md](packages/alpha/README.md): the alpha package
- [content/guide/providers.md](content/guide/providers.md): every provider
- [examples/express](examples/express): an example folder
`,
  'VISION.md': '# Vision\n',
  'examples/express/index.ts': '',
  'packages/alpha/README.md': '# Alpha\n',
  'packages/alpha/docs/README.md': '# Alpha documentation\n',
  'packages/alpha/docs/SPEC.md': '# Alpha contract\n',
  'content/README.md': '# Home\n\nStart here or see the [packages](/packages/).\n',
  'content/quickstart.md': '# Quickstart\n\nIn no sidebar section.\n',
  'content/integrations/ci.md': '# Continuous integration\n\nIn no sidebar section either.\n',
  'content/getting-started/README.md': '# Getting started\n\nFirst steps.\n',
  'content/guide/README.md': '# Guide\n\nAll guides.\n',
  'content/guide/accounts.md': '# Accounts\n\nNot in the curated guide order.\n',
  'content/guide/architecture.md': '# Architecture\n\nHow it fits together.\n',
  'content/guide/providers.md':
    '---\ndescription: All supported providers.\n---\n\n# Providers\n\nEvery provider, and [how to start](../getting-started/README.md#first-step).\n',
  'content/ko/guide/providers.md': '# Localized providers\n',
};
/** The sidebar's own order, then what the sidebar leaves out, by name. */
const ROUTES = [
  '',
  'getting-started/',
  'guide/',
  'guide/architecture/',
  'guide/providers/',
  'guide/accounts/',
  'integrations/ci/',
  'quickstart/',
];

function englishContentFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'ko' ? [] : englishContentFiles(target);
    }
    return entry.name.endsWith('.md') ? [target] : [];
  });
}

/** The pages the index lists, in order. */
function listedUrls(index: string): string[] {
  const docsSection = index.split('\n## Docs\n')[1].split('\n## Optional\n')[0];
  return [...docsSection.matchAll(/^- \[.*?\]\((.*?)\)/gmu)].map((match) => match[1]);
}

/** The pages the full document includes, in order. */
function sourceUrls(full: string): string[] {
  return [...full.matchAll(/^Source: <(.*)>$/gmu)].map((match) => match[1]);
}

describe('generated agent documentation', () => {
  let root: string;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-docs-'));
    for (const [file, text] of Object.entries(TREE)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    }
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('keeps the curated map, rewrites its links and lists every English page once', async () => {
    const { index } = (await generateLlmDocuments(identity, root))!;
    expect(index).toMatch(/^# Project interfaces\n/u);
    expect(index).toContain('\n## Capabilities\n');
    expect(index).toContain(`[VISION.md](${REPOSITORY}/blob/HEAD/VISION.md)`);
    expect(index).toContain(`(${REPOSITORY}/blob/HEAD/packages/alpha/README.md): the alpha`);
    expect(index).toContain(`(${REPOSITORY}/tree/HEAD/examples/express): an example folder`);
    expect(index).toContain(`(${DOCS}/guide/providers/): every provider`);
    expect(index).toContain('(https://docs.example.test/reference/llms-full.txt)');

    expect(listedUrls(index)).toEqual(ROUTES.map((route) => `${DOCS}/${route}`));
    expect(index).toContain(`- [Providers](${DOCS}/guide/providers/): All supported providers.\n`);
    expect(index).toContain(`- [Accounts](${DOCS}/guide/accounts/): Not in the curated guide`);
  });

  it('includes complete page bodies and source URLs in sidebar order without package or Korean pages', async () => {
    const { full } = (await generateLlmDocuments(identity, root))!;
    expect(sourceUrls(full)).toEqual(ROUTES.map((route) => `${DOCS}/${route}`));
    expect(full).toContain(
      `## Providers\n\nSource: <${DOCS}/guide/providers/>\n\n# Providers\n\nEvery provider, and [how to start](${DOCS}/getting-started/#first-step).\n`,
    );
    expect(full).toContain(`see the [packages](${DOCS}/packages/)`);
    expect(full).not.toMatch(/Localized|Alpha/u);
  });

  it('rewrites reference links and directory indexes while retaining external URLs, fragments and code', () => {
    const markdown =
      '# Links\n\n[Guide][guide], [directory](../getting-started/), [repo](../../VISION.md#direction), [external](https://example.test/a?q=1#b), [anchor](#local).\n\n[guide]: ../getting-started/README.md#first-step\n\n```md\n[sample](../../not-a-real-file.md)\n```\n';
    const output = rewriteLlmMarkdown(
      markdown,
      path.join(root, 'content/guide/providers.md'),
      identity,
      true,
      publishedDocs(root),
    );
    expect(output).toContain(`${DOCS}/getting-started/#first-step`);
    expect(output).toContain(`[directory](${DOCS}/getting-started/)`);
    expect(output).toContain(`${REPOSITORY}/blob/HEAD/VISION.md#direction`);
    expect(output).toContain('https://example.test/a?q=1#b');
    expect(output).toContain('[anchor](#local)');
    expect(output).toContain('[sample](../../not-a-real-file.md)');
  });

  it('refuses drift in curated repository links', () => {
    const curated = (markdown: string) =>
      rewriteLlmMarkdown(
        markdown,
        path.join(root, 'llms.txt'),
        identity,
        true,
        publishedDocs(root),
      );
    expect(() => curated('[missing](packages/missing/README.md)')).toThrow(/does not exist/u);
    expect(() => curated('[outside](../elsewhere.md)')).toThrow(/escapes the repository/u);
  });

  it('omits repository hyperlinks when that optional identity is absent', async () => {
    const docsOnly = { displayName: 'Fixture', docsUrl: identity.docsUrl };
    const { index } = (await generateLlmDocuments(docsOnly, root))!;
    expect(index).toContain('* packages/alpha/README.md: the alpha package\n');
    expect(index).not.toContain('github.com');
    expect(index).toContain(`${DOCS}/guide/providers/`);
    const rewritten = rewriteLlmMarkdown(
      '[direct](VISION.md) and [reference][owner]\n\n[owner]: VISION.md\n',
      path.join(root, 'llms.txt'),
      docsOnly,
      true,
      publishedDocs(root),
    );
    expect(rewritten.trim()).toBe('direct and reference');
  });

  it('has no documents without a documentation URL', async () => {
    expect(await generateLlmDocuments({ displayName: 'Fixture' }, root)).toBeNull();
  });
});

describe('the agent documentation of this repository', () => {
  let documents: NonNullable<Awaited<ReturnType<typeof generateLlmDocuments>>>;
  // The generator refuses a curated link whose target is gone, so this also proves the map's links.
  beforeAll(async () => {
    documents = (await generateLlmDocuments(identity))!;
  });

  it('covers every English page once, in the index and in the full document', () => {
    const files = englishContentFiles(path.join(MONOREPO_ROOT, 'content')).sort();
    expect(documents.pages.map((page) => page.filePath).sort()).toEqual(files);
    const urls = documents.pages.map((page) => page.url);
    expect(new Set(urls).size).toBe(files.length);
    expect(listedUrls(documents.index)).toEqual(urls);
    expect(sourceUrls(documents.full)).toEqual(urls);
  });

  it('keeps every section of the curated map and leaves no repository path as a link', () => {
    const curated = fs.readFileSync(path.join(MONOREPO_ROOT, 'llms.txt'), 'utf8');
    for (const heading of curated.match(/^##? .+$/gmu)!) {
      expect(documents.index).toContain(`${heading}\n`);
    }
    expect(documents.index).not.toMatch(/\]\((?:content|packages|examples)\//u);
  });
});
