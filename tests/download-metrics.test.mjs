import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeCsv, parseMetrics, urlFor, validatePackages } from '../scripts/download-metrics.mjs';

const inventory = { owners: { example: { repositories: ['project'] } } };
const repository = 'example/project';

test('validates explicit mappings and rejects duplicate normalized PyPI names', () => {
  const config = {
    packages: [{ repository, pypi: ['project-python'], npm: ['@example/project'], conda: ['conda-forge/project'] }]
  };
  const packages = validatePackages(config, inventory);
  assert.deepEqual(
    packages.map((item) => item.role),
    ['developer', 'developer', 'developer']
  );
  const owner = { repositories: ['project'], role: 'maintainer' };
  assert.equal(validatePackages(config, { owners: { example: owner } })[0].role, 'maintainer');
  assert.throws(() => validatePackages(config, { owners: { example: { ...owner, role: 'other' } } }), /Invalid role/);
  assert.throws(
    () => validatePackages({ packages: [{ repository, pypi: ['foo-bar', 'foo_bar'] }] }, inventory),
    /Duplicate package/
  );
  assert.throws(() => validatePackages({ packages: [{ repository: 'other/project', pypi: ['foo'] }] }, inventory));
  assert.throws(() => validatePackages({ packages: [{ repository, conda: ['project'] }] }, inventory));
});

test('uses complete PyPI days and excludes mirrored downloads', () => {
  const item = { repository, role: 'developer', registry: 'pypi', name: 'project-python' };
  const rows = parseMetrics(
    item,
    {
      package: 'project_python',
      data: [
        { category: 'without_mirrors', date: '2026-01-01', downloads: 4 },
        { category: 'without_mirrors', date: '2026-01-02', downloads: 9 }
      ]
    },
    '2026-01-02'
  );
  assert.deepEqual(
    rows.map(({ date, downloads }) => [date, downloads]),
    [['2026-01-01', 4]]
  );
  assert.throws(
    () =>
      parseMetrics(
        item,
        { package: 'project-python', data: [{ category: 'with_mirrors', date: '2026-01-01', downloads: 4 }] },
        '2026-01-02'
      ),
    /categories/
  );
});

test('encodes scoped npm names and reads daily counts', () => {
  const item = { repository, role: 'developer', registry: 'npm', name: '@example/project' };
  assert.match(urlFor(item, '2026-01-10'), /%40example%2Fproject$/);
  const rows = parseMetrics(
    item,
    { package: '@example/project', downloads: [{ day: '2026-01-09', downloads: 12 }] },
    '2026-01-10'
  );
  assert.equal(rows[0].downloads, 12);
  assert.throws(
    () => parseMetrics(item, { package: '@example/other', downloads: [] }, '2026-01-10'),
    /Unexpected npm package/
  );
});

test('sums all crate versions and extra downloads for each day', () => {
  const item = { repository, role: 'developer', registry: 'crates', name: 'project' };
  const rows = parseMetrics(
    item,
    {
      version_downloads: [
        { date: '2026-01-01', downloads: 3 },
        { date: '2026-01-01', downloads: 5 }
      ],
      meta: { extra_downloads: [{ date: '2026-01-01', downloads: 7 }] }
    },
    '2026-01-02'
  );
  assert.equal(rows[0].downloads, 15);
});

test('records conda totals separately from daily counts', () => {
  const item = { repository, role: 'developer', registry: 'conda', name: 'conda-forge/project' };
  const rows = parseMetrics(item, { full_name: 'conda-forge/project', ndownloads: 123 }, '2026-01-02');
  assert.equal(rows[0].metric, 'total');
  assert.equal(rows[0].downloads, 123);
  assert.throws(() => parseMetrics(item, { full_name: 'conda-forge/project' }, '2026-01-02'), /Invalid downloads/);
});

test('preserves old history, replaces revised days and removes unconfigured packages', () => {
  const packages = [{ repository, registry: 'pypi', name: 'project', role: 'steward' }];
  const previous = [
    'date,repository,registry,package,metric,downloads',
    '2025-01-01,example/project,pypi,project,daily,3',
    '2026-01-01,example/project,pypi,project,daily,4',
    '2026-01-01,example/project,pypi,removed,daily,5',
    ''
  ].join('\n');
  const fresh = [
    { date: '2026-01-01', repository, registry: 'pypi', package: 'project', metric: 'daily', downloads: 8 }
  ];
  const result = mergeCsv(previous, packages, fresh);
  assert.match(result, /2025-01-01,example\/project,pypi,project,daily,3,steward/);
  assert.match(result, /2026-01-01,example\/project,pypi,project,daily,8,steward/);
  assert.doesNotMatch(result, /removed/);
  assert.equal(mergeCsv(result, packages, fresh), result);
  assert.throws(() => mergeCsv('wrong,header\n', packages, fresh), /header/);
});

test('labels historic and fresh wrapper downloads with the repository name while querying PyPI by distribution', () => {
  const item = { repository: 'dau-dev/verilator-python', registry: 'pypi', name: 'verilator', role: 'developer' };
  assert.match(urlFor(item, '2026-01-03'), /packages\/verilator\/overall/);
  const previous =
    'date,repository,registry,package,metric,downloads\n2026-01-01,dau-dev/verilator-python,pypi,verilator,daily,7\n';
  const fresh = parseMetrics(
    item,
    {
      package: 'verilator',
      data: [{ category: 'without_mirrors', date: '2026-01-02', downloads: 8 }]
    },
    '2026-01-03'
  );
  const result = mergeCsv(previous, [item], fresh);
  assert.equal(
    result,
    [
      'date,repository,registry,package,metric,downloads,role',
      '2026-01-01,dau-dev/verilator-python,pypi,verilator-python,daily,7,developer',
      '2026-01-02,dau-dev/verilator-python,pypi,verilator-python,daily,8,developer',
      ''
    ].join('\n')
  );
  assert.equal(mergeCsv(result, [item], fresh), result);
});
