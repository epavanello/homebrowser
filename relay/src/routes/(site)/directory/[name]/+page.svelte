<script lang="ts">
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import GitFork from '@lucide/svelte/icons/git-fork';
	import GitPullRequest from '@lucide/svelte/icons/git-pull-request';
	import { resolve } from '$app/paths';
	import { repo } from '#lib/brand.ts';
	import {
		ChipList,
		ClampedText,
		CodeBlock,
		Disclosure,
		EmptyState,
		PluginOptions,
		PluginPreview,
		PromptList,
		SchemaView,
		Section
	} from '#lib/components/app/index.ts';
	import { CtaPanel, PluginHeader, SiteSection } from '#lib/components/site/index.ts';
	import SeoHead from '#lib/components/seo/seo-head.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { categoryLabels, GET_STARTED, pluginJsonLd, plugins } from '../../content.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const plugin = $derived(data.plugin);
	const author = $derived(plugin.author);
	const lines = $derived(plugin.code.split('\n').length);
	const prompts = $derived(
		plugin.prompts.length
			? plugin.prompts
			: [`Run the ${plugin.name} plugin and show me the result`]
	);
</script>

<SeoHead
	title="{plugin.name}: {plugin.title}"
	description={plugin.description.length > 300
		? `${plugin.description.slice(0, 297).trimEnd()}…`
		: plugin.description}
	origin={data.origin}
	path="/directory/{plugin.name}"
	jsonLd={pluginJsonLd(data.origin, plugin)}
/>

<PluginHeader
	name={plugin.name}
	title={plugin.title}
	accent={plugin.accent}
	facts={[categoryLabels[plugin.category], `v${plugin.version}`, `by ${author.name}`]}
	back={{ href: resolve('/(site)/directory'), label: 'All plugins' }}
>
	{#snippet actions()}
		<Button size="lg" icon={ArrowRight} iconAtEnd href={GET_STARTED}>Get Homebrowser</Button>
		<Button size="lg" variant="outline" icon={GitFork} href={repo.plugin(plugin.name)}>
			Fork it on GitHub
		</Button>
	{/snippet}
</PluginHeader>

<SiteSection>
	<div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
		<div class="flex min-w-0 flex-col lg:sticky lg:top-20 lg:self-start">
			{#if plugin.preview}
				<PluginPreview
					name={plugin.name}
					title={plugin.title}
					versionLabel="v{plugin.version}"
					view={plugin.preview.view}
					data={plugin.preview.data}
					images={plugin.preview.images}
					prompt={prompts[0]}
				/>
			{:else}
				<div class="rounded-2xl border border-dashed">
					<EmptyState
						title="No preview"
						description="This plugin returns JSON to the agent, without cards in the chat."
					/>
				</div>
			{/if}
		</div>

		<aside class="flex min-w-0 flex-col gap-4">
			<Section title="About">
				<div class="flex flex-col gap-3 text-sm leading-relaxed">
					<ClampedText text={plugin.description} threshold={320} />
					<ChipList items={plugin.hosts} label="Sites" />
				</div>
			</Section>
			<Section title="Ask your agent" description="With Homebrowser connected, say:">
				<PromptList {prompts} />
			</Section>
			<Section title="Options" description="What your agent can pass.">
				<PluginOptions schema={plugin.inputSchemaValue} />
			</Section>
			<Section title="Author">
				<p class="text-sm">
					{author.name}
					{#if author.github}
						<a
							class="text-muted-foreground hover:text-foreground hover:underline"
							href={repo.profile(author.github)}
							rel="author">@{author.github}</a
						>
					{/if}
				</p>
			</Section>
		</aside>
	</div>
</SiteSection>

<SiteSection
	id="code"
	tone="muted"
	eyebrow="Open source"
	title="Read every line before it runs"
	description="{lines} lines of TypeScript. It runs in a sandbox with no network; every browser call goes through the guard on your machine."
>
	<CodeBlock code={plugin.code} html={plugin.codeHtml} label="Code" />
	<Disclosure title="For developers" description="Input and output schemas, and the example">
		<p class="text-sm text-muted-foreground">
			Input, typed in the script as <code class="mono text-xs">{plugin.inputType}</code>.
		</p>
		<SchemaView
			schema={plugin.inputSchemaValue}
			raw={plugin.inputSchema}
			rawHtml={plugin.inputSchemaHtml}
			label="Input schema"
		/>
		{#if plugin.outputSchemaValue}
			<h3 class="pt-2 text-sm font-semibold">Output</h3>
			<SchemaView
				schema={plugin.outputSchemaValue}
				raw={plugin.outputSchema ?? undefined}
				rawHtml={plugin.outputSchemaHtml}
				label="Output schema"
			/>
		{/if}
		{#if plugin.example}
			<h3 class="pt-2 text-sm font-semibold">Example</h3>
			<CodeBlock code={plugin.example} html={plugin.exampleHtml} label="Example" />
		{/if}
	</Disclosure>
</SiteSection>

<SiteSection>
	<CtaPanel tone="accent" title={plugins.install.title} description={plugins.install.description}>
		{#snippet actions()}
			<Button size="lg" icon={ArrowRight} iconAtEnd href={GET_STARTED}>Get Homebrowser</Button>
			<Button size="lg" variant="outline" icon={GitPullRequest} href={plugins.publish.guide}>
				Publish your own
			</Button>
		{/snippet}
	</CtaPanel>
</SiteSection>
