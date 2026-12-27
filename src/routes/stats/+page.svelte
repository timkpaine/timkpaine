<script lang="ts">
  import { onMount } from 'svelte';
  import { version } from '$app/env';
  import type { HTMLPerspectiveViewerElement, ViewerConfigUpdate } from '@perspective-dev/viewer';
  import '@perspective-dev/viewer/dist/css/pro.css';
  import Seo from '#lib/components/Seo.svelte';

  const downloadsUrl = `/downloads.csv?v=${version}`;
  let container: HTMLDivElement;
  let status = $state<'loading' | 'ready' | 'error'>('loading');
  let latestDate = $state('');
  let selectedView = $state('summary');
  let switching = $state(false);
  let viewError = $state(false);
  let viewer: HTMLPerspectiveViewerElement | undefined;
  let viewChange = Promise.resolve();
  let expressions: Record<string, string> = {};

  function configFor(view: string): ViewerConfigUpdate {
    const config: ViewerConfigUpdate = {
      table: 'downloads',
      expressions,
      aggregates: {
        Organizations: 'distinct count',
        Repositories: 'distinct count',
        role: 'unique',
        'Daily downloads': 'sum',
        'Weekly downloads': 'sum',
        'Monthly downloads': 'sum'
      },
      columns_config: {
        'Daily downloads': { number_format: { minimumFractionDigits: 0, maximumFractionDigits: 0 } },
        'Weekly downloads': { number_format: { minimumFractionDigits: 0, maximumFractionDigits: 0 } },
        'Monthly downloads': { number_format: { minimumFractionDigits: 0, maximumFractionDigits: 0 } }
      },
      filter: [],
      filter_op: 'and',
      group_by: [],
      split_by: [],
      split_rollup_mode: 'flat',
      sort: []
    };
    const totals = ['Daily downloads', 'Weekly downloads', 'Monthly downloads'];
    switch (view) {
      case 'summary':
        return {
          ...config,
          plugin: 'Summary',
          group_rollup_mode: 'total',
          columns: ['Organizations', 'Repositories', ...totals]
        };
      case 'packages':
        return {
          ...config,
          plugin: 'Datagrid',
          group_rollup_mode: 'rollup',
          group_by: ['package', 'registry', 'repository'],
          group_by_depth: 3,
          filter: [['metric', '==', 'daily']],
          columns: ['role', ...totals],
          sort: [['Monthly downloads', 'desc']]
        };
      case 'organizations':
        return {
          ...config,
          plugin: 'Datagrid',
          group_rollup_mode: 'rollup',
          group_by: ['Organizations', 'repository'],
          group_by_depth: 2,
          filter: [['metric', '==', 'daily']],
          columns: ['role', ...totals],
          sort: [['Monthly downloads', 'desc']]
        };
      case 'history':
        return {
          ...config,
          plugin: 'Datagrid',
          group_rollup_mode: 'rollup',
          columns: ['date', 'downloads', 'metric', 'registry', 'package', 'repository', 'role'],
          sort: [['date', 'desc']]
        };
      default:
        throw new Error(`Unknown statistics view: ${view}`);
    }
  }

  function selectView(select: HTMLSelectElement) {
    const next = select.value;
    if (!viewer || switching || next === selectedView) return;
    switching = true;
    viewError = false;
    viewChange = viewer
      .restore(configFor(next))
      .then(() => {
        selectedView = next;
      })
      .catch((error: unknown) => {
        console.error('Unable to change statistics view:', error);
        select.value = selectedView;
        viewError = true;
      })
      .finally(() => {
        switching = false;
      });
  }

  onMount(() => {
    let disposed = false;
    let client: Awaited<ReturnType<typeof import('@perspective-dev/client').worker>> | undefined;
    let table: Awaited<ReturnType<NonNullable<typeof client>['table']>> | undefined;
    const observer = new MutationObserver(() => {
      if (status === 'ready' && viewer) void viewer.restyleElement().catch(console.error);
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    const setup = async () => {
      const [{ default: perspective }, { default: perspectiveViewer }, serverWasm, viewerWasm] = await Promise.all([
        import('@perspective-dev/client'),
        import('@perspective-dev/viewer'),
        import('@perspective-dev/server/dist/wasm/perspective-server.wasm?url'),
        import('@perspective-dev/viewer/dist/wasm/perspective-viewer.wasm?url')
      ]);
      await Promise.all([import('@perspective-dev/viewer-datagrid'), import('@perspective-dev/viewer-summary')]);
      await perspectiveViewer.init({ server: fetch(serverWasm.default), viewer: fetch(viewerWasm.default) });
      if (disposed) return;

      viewer = document.createElement('perspective-viewer');
      viewer.setAttribute('theme', 'Pro');
      viewer.setAttribute('aria-label', 'Package download statistics');
      container.appendChild(viewer);

      const response = await fetch(downloadsUrl);
      if (!response.ok) throw new Error(`Download data: HTTP ${response.status}`);
      const csv = await response.text();
      if (disposed) return;
      client = await perspective.worker();
      table = await client.table(csv, { name: 'downloads' });
      if (disposed) return;

      const dailyDates = await table.view({
        columns: ['date'],
        filter: [['metric', '==', 'daily']],
        sort: [['date', 'desc']]
      });
      let latest: unknown;
      try {
        latest = (await dailyDates.to_json({ end_row: 1 }))[0]?.date;
      } finally {
        await dailyDates.delete();
      }
      if (typeof latest !== 'number' || !Number.isFinite(latest)) {
        throw new Error('Download data has no valid daily observations');
      }
      latestDate = new Date(latest).toISOString().slice(0, 10);
      const since = (days: number) => {
        const date = new Date(latest - (days - 1) * 86_400_000);
        return `date(${date.getUTCFullYear()}, ${date.getUTCMonth() + 1}, ${date.getUTCDate()})`;
      };
      const downloads = (days: number) =>
        `("metric" == 'daily' and "date" >= ${since(days)} and "date" <= ${since(1)}) ? float("downloads") : 0`;
      expressions = {
        Organizations: `search("repository", '^([^/]+)/')`,
        Repositories: '"repository"',
        'Daily downloads': downloads(1),
        'Weekly downloads': downloads(7),
        'Monthly downloads': downloads(30)
      };
      if (disposed) return;
      await viewer.load(client);
      await viewer.restore(configFor('summary'));
      if (!disposed) status = 'ready';
    };

    const ready = setup().catch((error: unknown) => {
      console.error('Unable to load download statistics:', error);
      if (!disposed) status = 'error';
    });

    return () => {
      disposed = true;
      observer.disconnect();
      void ready
        .then(() => viewChange)
        .then(async () => {
          await viewer?.delete();
          await table?.delete();
          await client?.terminate();
        })
        .catch((error: unknown) => console.error('Unable to clean up download statistics:', error));
    };
  });
</script>

<Seo
  title="Package downloads — Tim Paine"
  description="Explore download statistics for open-source packages across PyPI, npm, crates.io, and conda."
/>

<section class="page">
  <header>
    <h1>Package downloads</h1>
    <p class="tp-dim">Explore downloads across PyPI, npm, crates.io, and conda. Updated weekly.</p>
  </header>

  <div class="table-heading">
    <h2>Download statistics</h2>
    <a class="tp-link-line" href={downloadsUrl} download>Download CSV</a>
  </div>

  <p class="note">
    Organizations and repositories are counted from all recorded packages. Download totals cover the latest 1, 7, and 30
    days{#if latestDate}, ending {latestDate} UTC{/if}, and exclude conda's cumulative snapshots. Raw history includes
    conda totals separately.
  </p>

  <div class="view-selector">
    <label for="stats-view">View</label>
    <select
      id="stats-view"
      value={selectedView}
      disabled={status !== 'ready' || switching}
      onchange={(event) => selectView(event.currentTarget)}
    >
      <option value="summary">Summary</option>
      <option value="packages">Downloads by package</option>
      <option value="organizations">Downloads by organization</option>
      <option value="history">Raw history</option>
    </select>
    <span>Choosing a view resets filters and grouping.</span>
  </div>
  {#if viewError}
    <p class="status" role="alert">Could not change the view. Please try again.</p>
  {/if}

  {#if status === 'loading'}
    <p class="status" role="status">Loading download data…</p>
  {:else if status === 'error'}
    <p class="status" role="alert">Could not load the table. You can still download the CSV above.</p>
  {/if}
  <div
    bind:this={container}
    class="viewer-container"
    class:loading={status !== 'ready'}
    class:grouped={selectedView === 'packages' || selectedView === 'organizations'}
  ></div>
</section>

<style>
  .page {
    display: grid;
    gap: 1rem;
    width: min(calc(100% - 2.5rem), var(--tp-content-width));
    margin: 0 auto;
    padding: 3rem 0 5rem;
  }

  header {
    margin-bottom: 1.25rem;
  }

  h1 {
    margin: 0 0 0.4rem;
    font-size: 1.5rem;
    font-weight: 600;
  }

  header p,
  .note,
  .status {
    margin: 0;
    font-size: 0.8rem;
    line-height: 1.6;
  }

  .table-heading {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
  }

  h2 {
    margin: 0;
    font-size: 0.8rem;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  a {
    color: var(--tp-fg);
    font-size: 0.75rem;
    white-space: nowrap;
  }

  .note {
    color: var(--tp-fg-dim);
  }

  .view-selector {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.6rem;
    font-size: 0.75rem;
  }

  .view-selector select {
    max-width: 100%;
    padding: 0.35rem 0.5rem;
    color: var(--tp-fg);
    background: var(--tp-bg-raised);
    border: var(--tp-border-width) solid var(--tp-rule);
    font: inherit;
  }

  .view-selector span {
    color: var(--tp-fg-dim);
  }

  .viewer-container.grouped {
    overflow-x: auto;
  }

  .viewer-container.grouped :global(perspective-viewer) {
    min-width: 56rem;
  }

  .viewer-container.grouped :global(perspective-viewer-datagrid::part(regular-table)) {
    overscroll-behavior-x: auto;
  }

  .viewer-container :global(perspective-viewer) {
    display: block;
    width: 100%;
    height: min(70vh, 48rem);
    min-height: 24rem;
    border: var(--tp-border-width) solid var(--tp-rule);
  }

  .viewer-container.loading {
    display: none;
  }

  :global(perspective-viewer[theme='Pro']) {
    --psp--background-color: var(--tp-bg-raised);
    --psp--color: var(--tp-fg);
    --psp-sidebar--background: var(--tp-bg);
    --psp-active--background: var(--tp-select);
    --psp-active--color: var(--tp-on-select-fg);
    --psp-inactive--color: var(--tp-fg-dim);
    --psp-inactive--border-color: var(--tp-rule);
    --psp-datagrid--border-color: var(--tp-rule);
    --psp-datagrid--zebra--color: var(--tp-bg-zebra);
    --psp-interface-monospace--font-family: var(--tp-font-mono);
  }

  @media (min-width: 640px) {
    .page {
      width: min(calc(100% - 4rem), var(--tp-content-width));
    }
  }

  @media (min-width: 1024px) {
    .page {
      width: min(calc(100% - 6rem), var(--tp-content-width));
    }
  }
</style>
