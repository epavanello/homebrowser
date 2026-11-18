<script lang="ts">
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import { resolve } from '$app/paths';
	import { brand } from '#lib/brand.ts';
	import {
		ConnectPanel,
		Faq,
		FeatureGrid,
		Hero,
		ProductSketch,
		SiteSection,
		Steps
	} from '#lib/components/site/index.ts';
	import SeoHead from '#lib/components/seo/seo-head.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { connect, faq, features, hero, jsonLd, security, steps } from './content.ts';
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
	id="security"
	eyebrow="Security"
	title="Safe by design, not by prompt"
	description="What the agent may do is enforced on your machine, outside the model's reach."
>
	<FeatureGrid items={security} columns={2} />
</SiteSection>

<SiteSection
	id="connect"
	tone="muted"
	eyebrow="Connect"
	title="Connect your agent"
	description="Each relay belongs to one owner. Run your own, then add its MCP URL to your client."
>
	<ConnectPanel mcpUrl={connect.mcpUrl} command={connect.claudeCode} clients={connect.clients} />
</SiteSection>

<SiteSection id="faq" eyebrow="FAQ" title="Questions">
	<Faq items={faq} />
</SiteSection>
