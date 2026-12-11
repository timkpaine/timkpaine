<script lang="ts">
  import '../app.css';
  import { page } from '$app/state';
  import { CommandPalette, Footer, Nav } from '@timkpaine/ui';
  import { buildCommands } from '#lib/commands.ts';

  let { children } = $props();

  const commands = buildCommands();
  const links = [
    { href: '/', label: 'index' },
    { href: '/talks/', label: 'talks' },
    { href: '/writing/', label: 'writing' },
    { href: '/stats/', label: 'stats' }
  ];
</script>

<svelte:head>
  <link rel="alternate" type="application/rss+xml" title="Tim Paine — Writing" href="/writing/rss.xml" />
</svelte:head>

<CommandPalette {commands} placeholder="Go to a page, post, or talk…" />

<Nav {links} currentPath={page.url.pathname} />
<main>{@render children()}</main>
<Footer />

<style>
  @media (max-width: 560px) {
    :global(nav[aria-label='Primary']) {
      gap: 0.5rem;
    }

    :global(nav[aria-label='Primary'] > div) {
      gap: 0.4rem;
    }

    :global(nav[aria-label='Primary'] > a span) {
      display: none;
    }

    :global(nav[aria-label='Primary'] button) {
      padding-inline: 0.3rem;
    }
  }
</style>
