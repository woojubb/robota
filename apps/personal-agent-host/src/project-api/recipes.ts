import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { HostError } from '../errors.js';
import { ensurePrivateDir, isNotFound, writeFileAtomic } from '../fs-util.js';
import { type IAgentRelease, parseRelease } from '../releases.js';

const NAME = /^([a-z][a-z0-9-]{0,16})@([a-z0-9][a-z0-9.-]{0,63})$/u;
const PUBLISHED = /^(proj-[0-9a-f]{24})-[a-z][a-z0-9-]{0,16}@[a-z0-9][a-z0-9.-]{0,63}$/u;
interface IPublished {
  project: string;
  template: string;
  release: IAgentRelease;
}

function namespace(project: string): string {
  return 'proj-' + createHash('sha256').update(project).digest('hex').slice(0, 24);
}

async function readPublished(state: string, id: string): Promise<IPublished | undefined> {
  const match = PUBLISHED.exec(id);
  if (!match) return undefined;
  try {
    const file = join(state, 'project-recipes', match[1], id + '.json');
    const data = JSON.parse(await readFile(file, 'utf8')) as IPublished;
    if (
      typeof data.project !== 'string' ||
      namespace(data.project) !== match[1] ||
      typeof data.template !== 'string' ||
      data.release?.id !== id
    )
      throw new Error('Invalid recipe record');
    return { ...data, release: parseRelease(data.release) };
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw new HostError('store-corrupt', 'Cannot read published project recipe');
  }
}

export async function getProjectRecipe(
  state: string,
  project: string,
  name: string,
  templates: string[],
) {
  const record = NAME.test(name) && (await readPublished(state, namespace(project) + '-' + name));
  if (!record || record.project !== project || !templates.includes(record.template))
    throw new HostError('not-found', 'No such project recipe');
  return { release: record.release.id, template: record.template, recipe: record.release.recipe };
}

export async function loadPublishedRelease(
  state: string,
  id: string,
): Promise<IAgentRelease | undefined> {
  if (typeof id !== 'string') return undefined;
  return (await readPublished(state, id))?.release;
}

export async function canUsePublished(
  state: string,
  id: string,
  project: string,
  templates: string[],
): Promise<boolean> {
  if (!id.startsWith(namespace(project) + '-')) return false;
  const record = await readPublished(state, id);
  return !!record && record.project === project && templates.includes(record.template);
}

interface IConnectorDecl {
  id: string;
  url: string;
  tools: string[];
}
function connectors(release: IAgentRelease): IConnectorDecl[] {
  return (release.recipe?.connectors ?? []) as IConnectorDecl[];
}

/** The active host owns the state directory. Its single project API serializes publications and quota checks. */
export function projectPublisher(state: string, catalog: IAgentRelease[]) {
  let pending: Promise<unknown> = Promise.resolve();
  return (project: string, name: string, templateId: string, recipe: unknown) => {
    const publish = async () => {
      if (!NAME.test(name) || !recipe || typeof recipe !== 'object' || Array.isArray(recipe))
        throw new HostError('invalid-input', 'Invalid recipe');
      const template = catalog.find((r) => r.id === templateId && r.contract === 'basic-v1');
      if (!template) throw new HostError('refused', 'Template is unavailable');
      const prefix = namespace(project);
      const id = prefix + '-' + name;
      let release: IAgentRelease;
      try {
        release = parseRelease({ ...template, id, recipe });
      } catch {
        throw new HostError('invalid-input', 'Invalid recipe contents');
      }
      for (const selected of connectors(release)) {
        const allowed = connectors(template).find(
          (c) => c.id === selected.id && c.url === selected.url,
        );
        if (!allowed || selected.tools.some((t) => !allowed.tools.includes(t)))
          throw new HostError('refused', 'Connector outside approved template');
      }
      const record: IPublished = { project, template: templateId, release };
      const existing = await readPublished(state, id);
      if (existing) {
        if (!isDeepStrictEqual(record, existing))
          throw new HostError('conflict', 'Recipe version is already published');
        return { release: id, template: templateId };
      }
      const dir = join(state, 'project-recipes', prefix);
      await ensurePrivateDir(dir);
      if ((await readdir(dir)).filter((f) => f.endsWith('.json')).length >= 256)
        throw new HostError('refused', 'Project release limit reached');
      await writeFileAtomic(join(dir, id + '.json'), JSON.stringify(record) + '\n');
      return { release: id, template: templateId };
    };
    const work = pending.then(publish, publish);
    pending = work.catch(() => undefined);
    return work;
  };
}
