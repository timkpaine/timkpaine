import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';

/** @typedef {{repository: string, registry: string, name: string, role: string}} Package */
/** @typedef {{date: string, repository: string, registry: string, package: string, metric: string, downloads: number}} Row */
/** @typedef {{date: string, downloads: number, category?: string}} DailyRecord */
/** @typedef {{full_name?: string, ndownloads?: number, package?: string, data?: DailyRecord[], downloads?: {day: string, downloads: number}[], version_downloads?: DailyRecord[], meta?: {extra_downloads?: DailyRecord[]}}} ResponseData */

const OLD_HEADER = 'date,repository,registry,package,metric,downloads';
const HEADER = `${OLD_HEADER},role`;
const REGISTRIES = ['pypi', 'npm', 'crates', 'conda'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NAME = /^[a-zA-Z0-9@._/-]+$/;
const USER_AGENT = 'timkpaine-download-stats (https://github.com/timkpaine/timkpaine)';
/** @param {string} name */
const normalizePyPI = (name) => name.toLowerCase().replace(/[-_.]+/g, '-');

/** @param {unknown} condition
 * @param {string} message
 * @returns {asserts condition}
 */
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** @param {unknown} date */
function validDate(date) {
  return (
    typeof date === 'string' &&
    DATE.test(date) &&
    !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) &&
    new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date
  );
}

/** @param {string} date
 * @param {string} repository
 * @param {string} registry
 * @param {string} name
 * @param {string} metric
 * @param {unknown} downloads
 * @returns {Row}
 */
function row(date, repository, registry, name, metric, downloads) {
  assert(validDate(date), `Invalid date: ${date}`);
  assert(
    typeof downloads === 'number' && Number.isSafeInteger(downloads) && downloads >= 0,
    `Invalid downloads: ${downloads}`
  );
  return { date, repository, registry, package: name, metric, downloads };
}

/** @param {{packages: Array<{repository: string, [key: string]: string | string[]}>}} config
 * @param {{owners: Record<string, {repositories: string[], role?: string}>}} inventory
 * @returns {Package[]}
 */
export function validatePackages(config, inventory) {
  assert(Array.isArray(config?.packages), 'Expected a packages list');
  const packages = [];
  const seen = new Set();
  for (const entry of config.packages) {
    assert(typeof entry.repository === 'string', 'Missing repository');
    const [owner, repo, extra] = entry.repository.split('/');
    assert(
      !extra && inventory.owners?.[owner]?.repositories?.includes(repo),
      `Repository is not in inventory: ${entry.repository}`
    );
    const role = inventory.owners[owner].role ?? 'developer';
    assert(['developer', 'maintainer', 'steward'].includes(role), `Invalid role: ${role}`);
    for (const registry of Object.keys(entry)) {
      if (registry === 'repository') continue;
      assert(REGISTRIES.includes(registry), `Unknown registry: ${registry}`);
      const names = entry[registry];
      assert(Array.isArray(names) && names.length, `Invalid ${registry} list`);
      for (const name of names) {
        assert(typeof name === 'string' && NAME.test(name), `Invalid ${registry} package: ${name}`);
        if (registry === 'conda') {
          assert(/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(name), `Invalid conda package: ${name}`);
        } else if (registry === 'npm') {
          assert(/^(?:@[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9._-]+$/.test(name), `Invalid npm package: ${name}`);
        } else {
          assert(/^[a-zA-Z0-9._-]+$/.test(name), `Invalid ${registry} package: ${name}`);
        }
        const normalized = registry === 'pypi' ? normalizePyPI(name) : name.toLowerCase();
        const key = `${registry}:${normalized}`;
        assert(!seen.has(key), `Duplicate package: ${key}`);
        seen.add(key);
        packages.push({ repository: entry.repository, registry, name, role });
      }
    }
  }
  assert(packages.length > 0, 'No packages configured');
  return packages;
}

/** @param {Package} item
 * @param {ResponseData} data
 * @param {string} today
 * @returns {Row[]}
 */
export function parseMetrics(item, data, today) {
  const { repository, registry, name } = item;
  assert(validDate(today), `Invalid collection date: ${today}`);
  if (registry === 'conda') {
    assert(data.full_name?.toLowerCase() === name.toLowerCase(), `Unexpected conda package: ${name}`);
    return [row(today, repository, registry, name, 'total', data.ndownloads)];
  }

  /** @type {DailyRecord[]} */
  let records;
  if (registry === 'pypi') {
    assert(
      typeof data.package === 'string' && normalizePyPI(data.package) === normalizePyPI(name),
      `Unexpected PyPI package: ${name}`
    );
    assert(Array.isArray(data.data), `Invalid PyPI response: ${name}`);
    records = data.data.filter((entry) => entry.category === 'without_mirrors');
    assert(records.length === data.data.length, `Unexpected PyPI categories: ${name}`);
  } else if (registry === 'npm') {
    assert(data.package?.toLowerCase() === name.toLowerCase(), `Unexpected npm package: ${name}`);
    assert(Array.isArray(data.downloads), `Invalid npm response: ${name}`);
    records = data.downloads.map(({ day, downloads }) => ({ date: day, downloads }));
  } else if (registry === 'crates') {
    assert(
      Array.isArray(data.version_downloads) && Array.isArray(data.meta?.extra_downloads),
      `Invalid crates.io response: ${name}`
    );
    records = [...data.version_downloads, ...data.meta.extra_downloads];
  } else {
    throw new Error(`Unknown registry: ${registry}`);
  }
  const days = new Map();
  for (const record of records) {
    const value = row(record.date, repository, registry, name, 'daily', record.downloads);
    if (value.date >= today) continue;
    if (registry !== 'crates') assert(!days.has(value.date), `Duplicate date for ${name}: ${value.date}`);
    days.set(value.date, (days.get(value.date) ?? 0) + value.downloads);
    assert(Number.isSafeInteger(days.get(value.date)), `Download count overflow: ${name}`);
  }
  return [...days].map(([date, downloads]) => row(date, repository, registry, name, 'daily', downloads));
}

/** @param {Package} item
 * @param {string} today
 */
export function urlFor(item, today) {
  const name = encodeURIComponent(item.name);
  if (item.registry === 'pypi') return `https://pypistats.org/api/packages/${name}/overall?mirrors=false`;
  if (item.registry === 'npm') {
    const end = new Date(`${today}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() - 1);
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - 89);
    return `https://api.npmjs.org/downloads/range/${start.toISOString().slice(0, 10)}:${end.toISOString().slice(0, 10)}/${name}`;
  }
  if (item.registry === 'crates') return `https://crates.io/api/v1/crates/${name}/downloads`;
  if (item.registry === 'conda') {
    return `https://api.anaconda.org/package/${item.name.split('/').map(encodeURIComponent).join('/')}`;
  }
  throw new Error(`Unknown registry: ${item.registry}`);
}

/** @param {string} previous
 * @param {Package[]} packages
 * @param {Row[]} fresh
 */
export function mergeCsv(previous, packages, fresh) {
  const allowed = new Map();
  for (const { repository, registry, name, role } of packages) {
    const wrapper = repository === `dau-dev/${name}-python` || repository === `dau-dev/${name}-pypi`;
    const label = registry === 'pypi' && wrapper ? repository.split('/')[1] : name;
    const item = { label, role };
    allowed.set(`${repository},${registry},${name}`, item);
    if (label !== name) allowed.set(`${repository},${registry},${label}`, item);
  }
  const rows = new Map();
  /** @param {Row} value */
  function add(value, replace = false) {
    const item = allowed.get(`${value.repository},${value.registry},${value.package}`);
    if (!item) return;
    const key = [value.date, value.repository, value.registry, item.label, value.metric].join(',');
    assert(replace || !rows.has(key), `Duplicate CSV row: ${key}`);
    rows.set(key, `${key},${value.downloads},${item.role}`);
  }
  if (previous) {
    const lines = previous.trimEnd().split('\n');
    const header = lines.shift();
    assert(header === HEADER || header === OLD_HEADER, 'Unexpected CSV header');
    for (const line of lines) {
      const fields = line.split(',');
      assert(fields.length === (header === HEADER ? 7 : 6) && /^\d+$/.test(fields[5]), `Invalid CSV row: ${line}`);
      const [date, repository, registry, name, metric, downloads] = fields;
      assert(
        NAME.test(repository) &&
          NAME.test(name) &&
          REGISTRIES.includes(registry) &&
          (metric === 'daily' || metric === 'total'),
        `Invalid CSV row: ${line}`
      );
      add(row(date, repository, registry, name, metric, Number(downloads)));
    }
  }
  for (const value of fresh) add(value, true);
  const sorted = [...rows.values()].sort((a, b) => a.localeCompare(b));
  return `${HEADER}\n${sorted.join('\n')}\n`;
}

/** @param {string} url
 * @returns {Promise<ResponseData>}
 */
async function getJson(url) {
  for (let attempt = 0; attempt < 4; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(30000)
      });
    } catch (error) {
      if (attempt === 3) throw new Error(`Failed to fetch ${url}`, { cause: error });
      console.warn(`Failed to fetch ${url}, retrying: ${String(error)}`);
      await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 5000));
      continue;
    }
    if (response.ok) return response.json();
    if ((response.status === 429 || response.status >= 500) && attempt < 3) {
      const retryAfter = response.headers.get('retry-after');
      const seconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : (attempt + 1) * 5;
      console.warn(`${url}: HTTP ${response.status}, retrying in ${seconds}s`);
      await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
      continue;
    }
    throw new Error(`${url}: HTTP ${response.status}`);
  }
  throw new Error(`Failed to fetch ${url} after retries`);
}

async function main() {
  const inventory = parse(await readFile('data/package-repositories.yaml', 'utf8'));
  const config = parse(await readFile('data/packages.yaml', 'utf8'));
  const packages = validatePackages(config, inventory);
  const today = new Date().toISOString().slice(0, 10);
  const fresh = [];
  for (const item of packages) {
    console.log(`Collecting ${item.registry}: ${item.name}`);
    const data = await getJson(urlFor(item, today));
    fresh.push(...parseMetrics(item, data, today));
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const output = 'static/downloads.csv';
  let previous;
  try {
    previous = await readFile(output, 'utf8');
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    previous = '';
  }
  const csv = mergeCsv(previous, packages, fresh);
  const temporary = `${output}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, csv);
    await rename(temporary, output);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(`Wrote ${fresh.length} observations to ${output}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
