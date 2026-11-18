<script lang="ts">
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import GitPullRequest from '@lucide/svelte/icons/git-pull-request';
	import LayoutGrid from '@lucide/svelte/icons/layout-grid';
	import { resolve } from '$app/paths';
	import { brand } from '#lib/brand.ts';
	import {
		ConnectPanel,
		Faq,
		FeatureGrid,
		Hero,
		PluginShowcase,
		ProductSketch,
		SiteSection,
		Steps
	} from '#lib/components/site/index.ts';
	import SeoHead from '#lib/components/seo/seo-head.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { connect, faq, features, hero, jsonLd, plugins, security, steps } from './content.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<SeoHead
	title="{brand.name}: a real browser for your AI agent, on your own computers"
	exactTitle
	description={brand.description}
	origin={data.origin}
	path="/"
	jsonLd={jsonLd(data.origin)}
/>

<Hero eyebrow={hero.eyebrow} title={hero.title} description={hero.description} note={hero.note}>
	{#snippet actions()}
		<Button size="lg" icon={ArrowDown} href="#connect">How to connect</Button>
		<Button size="lg" variant="outline" href={resolve('/(auth)/login')}>Sign in</Button>
	{/snippet}
	{#snippet aside()}<ProductSketch />{/snippet}
</Hero>

<SiteSection
	id="how"
	eyebrow="How it works"
	title="Two pieces, both yours"
	description="A relay on your server speaks MCP to the agent. A daemon on each of your computers runs the browser."
>
	<Steps items={steps} />
</SiteSection>

<SiteSection
	id="features"
	tone="muted"
	eyebrow="Features"
	title="The agent works alone. You stay in charge."
>
	<FeatureGrid items={features} />
</SiteSection>

<SiteSection
	id="plugins"
	eyebrow={plugins.eyebrow}
	title={plugins.title}
	description={plugins.description}
>
	<PluginShowcase
		plugins={data.plugins}
		hrefOf={(name) => resolve('/(site)/directory/[name]', { name })}
	/>
	<div class="flex flex-col gap-3 border-t pt-6 sm:flex-row sm:items-center sm:justify-between">
		<p class="text-sm text-pretty text-muted-foreground">
			Free and open source. Your agent finds them with <span class="mono">plugin_search</span>; you
			can disable or fork any of them.
		</p>
		<div class="flex shrink-0 flex-wrap gap-2">
			<Button icon={LayoutGrid} href={resolve('/(site)/directory')}>
				Browse {data.pluginCount === 1 ? 'the plugin' : `all ${data.pluginCount} plugins`}
			</Button>
			<Button variant="outline" icon={GitPullRequest} href={plugins.publish.guide}>
				Publish your plugin
			</Button>
		</div>
	</div>
</SiteSection>

<SiteSection
	id="security"
	tone="muted"
	eyebrow="Security"
	title="Safe by design, not by prompt"
	description="What the agent may do is enforced on your machine, outside the model's reach."
>
	<FeatureGrid items={security} columns={2} />
</SiteSection>

<SiteSection
	id="connect"
	eyebrow="Connect"
	title="Connect your agent"
	description="Each relay belongs to one owner. Run your own, then add its MCP URL to your client."
>
	<ConnectPanel mcpUrl={connect.mcpUrl} command={connect.claudeCode} clients={connect.clients} />
</SiteSection>

<SiteSection id="faq" tone="muted" eyebrow="FAQ" title="Questions">
	<Faq items={faq} />
</SiteSection>
