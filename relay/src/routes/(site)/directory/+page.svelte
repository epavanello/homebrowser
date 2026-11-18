<script lang="ts">
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import BookOpen from '@lucide/svelte/icons/book-open';
	import GitPullRequest from '@lucide/svelte/icons/git-pull-request';
	import { resolve } from '$app/paths';
	import {
		CtaPanel,
		DirectoryBrowser,
		FeatureGrid,
		Hero,
		PromptStack,
		SiteSection
	} from '#lib/components/site/index.ts';
	import SeoHead from '#lib/components/seo/seo-head.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { categoryLabels, directoryJsonLd, GET_STARTED, plugins } from '../content.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const copy = plugins.directory;
	/** One prompt per plugin first, then the others: four bubbles at most */
	const asks = $derived(
		[0, 1, 2]
			.flatMap((index) =>
				data.plugins.flatMap((plugin) =>
					plugin.prompts[index]
						? [{ prompt: plugin.prompts[index], name: plugin.name, accent: plugin.accent }]
						: []
				)
			)
			.slice(0, 4)
	);
</script>

<SeoHead
	title={copy.seoTitle}
	description={copy.seoDescription}
	origin={data.origin}
	path="/directory"
	jsonLd={directoryJsonLd(data.origin, data.plugins)}
/>

<Hero eyebrow={copy.eyebrow} title={copy.title} description={copy.description}>
	{#snippet actions()}
		<Button size="lg" icon={ArrowRight} iconAtEnd href={GET_STARTED}>Get Homebrowser</Button>
		<Button size="lg" variant="outline" icon={GitPullRequest} href="#publish">Publish yours</Button>
	{/snippet}
	{#snippet aside()}<PromptStack items={asks} />{/snippet}
</Hero>

<SiteSection id="plugins">
	<DirectoryBrowser
		plugins={data.plugins}
		categories={categoryLabels}
		hrefOf={(name) => resolve('/(site)/directory/[name]', { name })}
		publishHref={plugins.publish.guide}
	/>
</SiteSection>

<SiteSection
	id="safety"
	tone="muted"
	eyebrow="Safe by design"
	title="A plugin can do less than your agent, never more"
	description="Plugins drive your browser through the same daemon, the same guard and the same redaction as the agent's own clicks."
>
	<FeatureGrid items={plugins.safety} columns={4} />
</SiteSection>

<SiteSection id="publish">
	<CtaPanel
		tone="accent"
		title={plugins.publish.title}
		description={plugins.publish.description}
		steps={plugins.publish.steps}
	>
		{#snippet actions()}
			<Button size="lg" icon={BookOpen} href={plugins.publish.guide}>Read the guide</Button>
			<Button size="lg" variant="outline" icon={GitPullRequest} href={plugins.publish.folder}>
				See plugins/ on GitHub
			</Button>
		{/snippet}
	</CtaPanel>
</SiteSection>
