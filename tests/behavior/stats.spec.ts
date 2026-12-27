import { expect, test } from '@playwright/test';
import type { HTMLPerspectiveViewerElement } from '@perspective-dev/viewer';

const downloadsUrl = /\/downloads\.csv\?v=[^&]+$/;

test('the stats page loads an interactive Perspective summary', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'stats', exact: true }).click();
  await expect(page).toHaveURL(/\/stats\/$/);
  await expect(page.getByRole('heading', { name: 'Package downloads' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Download CSV' })).toHaveAttribute('href', downloadsUrl);

  const viewer = page.locator('perspective-viewer');
  await expect(viewer).toBeVisible({ timeout: 30_000 });
  await expect(viewer.locator('perspective-viewer-summary')).toBeVisible();
  await expect(viewer.getByText('Daily downloads', { exact: true })).toBeVisible();
  const data = await viewer.evaluate(async (element: HTMLPerspectiveViewerElement) => {
    const table = await element.getTable();
    return { rows: await table.size(), config: await element.save() };
  });
  expect(data.rows).toBeGreaterThan(0);
  expect(data.config.plugin).toBe('Summary');
  expect(data.config.columns).toEqual([
    'Organizations',
    'Repositories',
    'Daily downloads',
    'Weekly downloads',
    'Monthly downloads'
  ]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.getByRole('link', { name: 'index', exact: true }).click();
  await page.getByRole('link', { name: 'stats', exact: true }).click();
  await expect(viewer).toBeVisible({ timeout: 30_000 });
  await expect(viewer.locator('perspective-viewer-summary')).toBeVisible();
  await page.getByLabel('View', { exact: true }).selectOption('history');
  await expect(viewer.locator('regular-table')).toBeVisible();
  await expect(viewer.getByRole('columnheader', { name: 'date' })).toBeVisible();
});

test('summary counts distinct sources and complete rolling daily download windows', async ({ page }) => {
  const csv = `date,repository,registry,package,metric,downloads,role
2026-11-10,org1/a,pypi,a,daily,1000,developer
2026-11-11,org1/a,pypi,a,daily,10,developer
2026-12-04,org1/a,pypi,a,daily,20,developer
2026-12-10,org1/a,pypi,a,daily,30,developer
2026-12-10,org1/a,npm,a,daily,5,developer
2026-12-10,org2/b,pypi,b,daily,7,maintainer
2026-12-11,org3/c,conda,conda-forge/c,total,999,steward
`;
  await page.route(downloadsUrl, (route) => route.fulfill({ contentType: 'text/csv', body: csv }));
  await page.goto('/stats/');
  const viewer = page.locator('perspective-viewer');
  await expect(viewer).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/ending 2026-12-10 UTC/)).toBeVisible();
  const totals = await viewer.evaluate(async (element: HTMLPerspectiveViewerElement) => {
    const view = await element.getView();
    return (await view.to_json())[0];
  });
  expect(totals).toMatchObject({
    Organizations: 3,
    Repositories: 3,
    'Daily downloads': 42,
    'Weekly downloads': 62,
    'Monthly downloads': 72
  });
  for (const value of ['42', '62', '72']) {
    await expect(viewer.getByText(value, { exact: true })).toBeVisible();
  }

  const selector = page.getByLabel('View', { exact: true });
  await selector.selectOption('packages');
  await expect(selector).toBeEnabled();
  const packages = await viewer.evaluate(async (element: HTMLPerspectiveViewerElement) => {
    const view = await element.getView();
    return await view.to_json();
  });
  expect(packages).toContainEqual(
    expect.objectContaining({
      __ROW_PATH__: ['a', 'pypi', 'org1/a'],
      role: 'developer',
      'Daily downloads': 30,
      'Weekly downloads': 50,
      'Monthly downloads': 60
    })
  );
  expect(packages.some((row) => JSON.stringify(row.__ROW_PATH__).includes('conda'))).toBe(false);

  await viewer.evaluate((element: HTMLPerspectiveViewerElement) =>
    element.restore({
      filter: [['registry', '==', 'pypi']],
      aggregates: { 'Daily downloads': 'avg' }
    })
  );
  await selector.selectOption('organizations');
  await expect(selector).toBeEnabled();
  const organizations = await viewer.evaluate(async (element: HTMLPerspectiveViewerElement) => {
    const view = await element.getView();
    return await view.to_json();
  });
  expect(organizations).toContainEqual(
    expect.objectContaining({
      __ROW_PATH__: ['org1'],
      role: 'developer',
      'Daily downloads': 35,
      'Weekly downloads': 55,
      'Monthly downloads': 65
    })
  );
  expect(organizations).toContainEqual(
    expect.objectContaining({ __ROW_PATH__: ['org2', 'org2/b'], role: 'maintainer' })
  );
  await selector.selectOption('history');
  await expect(selector).toBeEnabled();
  const history = await viewer.evaluate(async (element: HTMLPerspectiveViewerElement) => {
    const view = await element.getView();
    return await view.to_json();
  });
  expect(history).toContainEqual(
    expect.objectContaining({ registry: 'conda', metric: 'total', downloads: 999, role: 'steward' })
  );
  await selector.selectOption('summary');
  await expect(viewer.getByText('Daily downloads', { exact: true })).toBeVisible();
  await expect(viewer.getByText('42', { exact: true })).toBeVisible();
});

test('a dataset without daily observations reports an error', async ({ page }) => {
  const csv = `date,repository,registry,package,metric,downloads,role
2026-12-11,org/repo,conda,conda-forge/repo,total,999,steward
`;
  await page.route(downloadsUrl, (route) => route.fulfill({ contentType: 'text/csv', body: csv }));
  await page.goto('/stats/');
  await expect(page.getByRole('alert')).toContainText('Could not load the table');
});

test('the viewer follows the site theme', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('theme', 'light'));
  await page.goto('/stats/');
  const viewer = page.locator('perspective-viewer');
  await expect(viewer).toBeVisible({ timeout: 30_000 });
  const background = () =>
    viewer.evaluate((element) => getComputedStyle(element).getPropertyValue('--psp--background-color'));
  const light = await background();
  await page.getByTestId('theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(background).not.toBe(light);
});

test('a failed data request leaves a usable download link and an error', async ({ page }) => {
  await page.route(downloadsUrl, (route) => route.fulfill({ status: 503 }));
  await page.goto('/stats/');
  await expect(page.getByRole('alert')).toContainText('Could not load the table');
  await expect(page.getByRole('link', { name: 'Download CSV' })).toBeVisible();
  await expect(page.locator('perspective-viewer')).toBeHidden();
});
