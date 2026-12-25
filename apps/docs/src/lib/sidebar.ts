import fs from 'fs';
import path from 'path';
import matter from 'gray-matter';

import { MONOREPO_ROOT } from './content';

const EXCLUDED_DIRS = new Set(['ko']);

export interface SidebarItem {
  title: string;
  href: string;
  children?: SidebarItem[];
}

const GUIDE_ORDER = [
  'README',
  'architecture',
  'building-agents',
  'sdk',
  'cli',
  'sessions-and-daemon',
  'gui',
  'keybindings',
  'local-llm',
  'providers',
  'mcp',
  'hosted-platform',
  'embedding',
  'permissions-and-hooks',
  'devices-and-remote',
  'context-management',
  'error-handling',
  'plugins',
  'deployment',
  'migration',
];

/** Read the title from a markdown file (frontmatter > first H1 > filename). */
function readTitle(filePath: string, fallback: string): string {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const { data, content } = matter(raw);
    if (data.title) return data.title as string;
    const h1 = content.match(/^#\s+(.+)$/m);
    if (h1) return h1[1].trim();
  } catch {
    // ignore
  }
  return fallback;
}

/**
 * Read title with locale fallback: try ko/ first, then en.
 */
function readTitleLocaleAware(
  root: string,
  contentPath: string,
  locale: string,
  fallback: string,
  subPath: string,
): string {
  if (locale === 'ko') {
    const koPath = path.join(root, 'content', 'ko', subPath);
    if (fs.existsSync(koPath)) return readTitle(koPath, fallback);
  }
  return readTitle(contentPath, fallback);
}

/** List markdown files in a directory (non-recursive, returns stems). */
function listMarkdownStems(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => e.name.replace(/\.md$/, ''));
}

/** Build items for a flat section directory. README.md becomes the section index. */
function buildSectionItems(
  root: string,
  dir: string,
  prefix: string,
  locale: string,
  order?: string[],
): SidebarItem[] {
  const stems = listMarkdownStems(dir);

  let sorted: string[];
  if (order) {
    const ordered = order.filter((s) => stems.includes(s));
    const rest = stems.filter((s) => !order.includes(s)).sort();
    sorted = [...ordered, ...rest];
  } else {
    sorted = stems.sort();
  }

  const items: SidebarItem[] = [];
  for (const stem of sorted) {
    if (stem === 'README') continue;
    const filePath = path.join(dir, stem + '.md');
    const sectionName = path.basename(dir);
    const title = readTitleLocaleAware(root, filePath, locale, stem, `${sectionName}/${stem}.md`);
    items.push({ title, href: `${prefix}/${stem}` });
  }
  return items;
}

/** Build sidebar section for a content/ subdirectory. */
function buildSection(
  root: string,
  name: string,
  title: string,
  hrefPrefix: string,
  locale: string,
  order?: string[],
): SidebarItem {
  const dir = path.join(root, 'content', name);
  const readmePath = path.join(dir, 'README.md');
  const sectionTitle = readTitleLocaleAware(root, readmePath, locale, title, `${name}/README.md`);
  const children = buildSectionItems(root, dir, hrefPrefix, locale, order);
  return {
    title: sectionTitle,
    href: hrefPrefix,
    ...(children.length > 0 ? { children } : {}),
  };
}

/** Build package sidebar items from packages pkg docs dirs */
function buildPackagesSection(root: string, locale: string): SidebarItem {
  const packagesDir = path.join(root, 'packages');
  const children: SidebarItem[] = [];
  const packagesHref = `/${locale}/packages`;

  if (!fs.existsSync(packagesDir)) {
    return { title: 'Packages', href: packagesHref };
  }

  const pkgDirs = fs
    .readdirSync(packagesDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !EXCLUDED_DIRS.has(e.name))
    .map((e) => e.name)
    .sort();

  for (const pkg of pkgDirs) {
    const docsDir = path.join(packagesDir, pkg, 'docs');
    if (!fs.existsSync(docsDir)) continue;

    const readmePath = path.join(docsDir, 'README.md');
    const title = readTitle(readmePath, pkg);
    const pkgHref = `${packagesHref}/${pkg}`;

    const stems = listMarkdownStems(docsDir)
      .filter((s) => s !== 'README')
      .sort();
    const pkgChildren: SidebarItem[] = stems.map((stem) => {
      const filePath = path.join(docsDir, stem + '.md');
      const itemTitle = readTitle(filePath, stem);
      return { title: itemTitle, href: `${pkgHref}/${stem}` };
    });

    children.push({
      title,
      href: pkgHref,
      ...(pkgChildren.length > 0 ? { children: pkgChildren } : {}),
    });
  }

  return { title: 'Packages', href: packagesHref, children };
}

/**
 * Build the full sidebar tree, locale-aware.
 *
 * Hrefs are locale-prefixed (`/en/guide`, `/ko/guide`, …): the site is a static export
 * whose pages only exist under `/<locale>/…`, so locale-less hrefs 404.
 */
export function buildSidebar(locale: string = 'en', root: string = MONOREPO_ROOT): SidebarItem[] {
  return [
    buildSection(root, 'getting-started', 'Getting Started', `/${locale}/getting-started`, locale),
    buildSection(root, 'guide', 'Guide', `/${locale}/guide`, locale, GUIDE_ORDER),
    buildSection(root, 'examples', 'Examples', `/${locale}/examples`, locale),
    buildPackagesSection(root, locale),
    buildSection(root, 'changelog', 'Changelog', `/${locale}/changelog`, locale),
    buildSection(root, 'development', 'Development', `/${locale}/development`, locale),
    buildSection(root, 'plugins', 'Plugins', `/${locale}/plugins`, locale),
  ];
}
