<script lang="ts">
	import Ban from '@lucide/svelte/icons/ban';
	import CircleCheck from '@lucide/svelte/icons/circle-check';
	import GitFork from '@lucide/svelte/icons/git-fork';
	import LayoutTemplate from '@lucide/svelte/icons/layout-template';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Undo2 from '@lucide/svelte/icons/undo-2';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import {
		Boundary,
		Callout,
		ChipList,
		ClampedText,
		CodeBlock,
		ConfirmDialog,
		CopyButton,
		Disclosure,
		ItemList,
		KeyValueList,
		Page,
		PluginHero,
		PluginOptions,
		PluginPreview,
		PromptList,
		SchemaView,
		Section,
		StatusBadge,
		VersionSelect
	} from '#lib/components/app/index.ts';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { attempt } from '#lib/core/attempt.ts';
	import {
		activatePlugin,
		deletePlugin,
		editPlugin,
		getPlugin,
		setPluginDisabled
	} from '#lib/functions/plugins.remote.ts';

	type Ref = number | 'community';

	const name = $derived(page.params.name!);
	const version = $derived.by((): Ref | undefined => {
		const raw = page.url.searchParams.get('v');
		if (raw === 'community') return raw;
		return Number(raw) || undefined;
	});
	let confirmDelete = $state(false);
	let editing = $state(false);
	let code = $state('');
	let description = $state('');
	let note = $state('');

	const versionHref = (v: Ref) => `${resolve('/(app)/plugins/[name]', { name })}?v=${v}` as const;
	const refLabel = (v: Ref) => (v === 'community' ? 'the community version' : `v${v}`);

	const args = $derived(version ? { name, version } : { name });
	const reload = () => getPlugin(args).refresh();

	const activate = (v: Ref) =>
		attempt(activatePlugin({ name, version: v }).then(reload), `${refLabel(v)} runs now`);
	const toggle = (disabled: boolean) =>
		attempt(setPluginDisabled({ name, disabled }).then(reload), disabled ? 'Disabled' : 'Enabled');
	const remove = (fork: boolean) =>
		attempt(
			deletePlugin(name).then(() =>
				fork
					? goto(resolve('/(app)/plugins/[name]', { name }), { replaceState: true })
					: goto(resolve('/(app)/plugins'))
			),
			fork ? 'Back to the community version' : 'Plugin deleted'
		);
	const save = (base: Ref) =>
		attempt(
			editPlugin({ name, base, code, description, note }).then(() => {
				editing = false;
				// The new version is the active one, which the page shows without ?v=
				return goto(resolve('/(app)/plugins/[name]', { name }), { replaceState: true });
			}),
			'Saved as a new active version'
		);

	const lines = (text: string) => {
		const count = text.split('\n').length;
		return `${count} ${count === 1 ? 'line' : 'lines'}`;
	};

	const forkPrompt = (pluginName: string) =>
		`Fork the Homebrowser plugin ${pluginName}: read it with plugin_describe, change it so that <what you want different>, try the new code with script_run, then save it with plugin_save under the same name.`;
</script>

<Boundary>
	{@const plugin = await getPlugin(args)}
	{@const shown = plugin.shown}
	{@const community = plugin.community}
	{@const runsThis = shown.ref === plugin.runnable}
	{@const prompts = community?.prompts.length
		? community.prompts
		: [`Run the ${plugin.name} plugin and show me the result`]}
	<Page
		variant="detail"
		title={plugin.name}
		back={{ href: resolve('/(app)/plugins'), label: 'Plugins' }}
	>
		{#snippet hero()}
			<PluginHero
				name={plugin.name}
				title={shown.title}
				accent={community?.accent}
				facts={[
					plugin.source === 'community'
						? `Community, by ${community!.author.name}`
						: plugin.source === 'fork'
							? `Your fork of community v${community!.version}`
							: 'Yours',
					// a fork's page already names the community version it comes from
					...(plugin.source === 'fork' && shown.ref === 'community' ? [] : [shown.label]),
					...(community?.category ? [community.category] : [])
				]}
			>
				{#snippet badges()}
					{#if plugin.draft}<StatusBadge status="draft" label="Draft" />{/if}
					<StatusBadge status={plugin.state} />
				{/snippet}
			</PluginHero>
		{/snippet}
		{#snippet actions()}
			{#if !runsThis}
				<Button icon={CircleCheck} onclick={() => activate(shown.ref)}>
					Use {shown.label}
				</Button>
			{/if}
			<Button variant="outline" icon={Ban} onclick={() => toggle(!plugin.disabled)}>
				{plugin.disabled ? 'Enable' : 'Disable'}
			</Button>
		{/snippet}

		{#if plugin.draft}
			<Callout
				tone="warning"
				title="Draft community plugin"
				description={plugin.disabled
					? 'Published to be tried, not yet tested end to end. It stays off until you enable it; test it with a test account first.'
					: 'Published to be tried, not yet tested end to end. Agents can run it now; disable it if it misbehaves.'}
			/>
		{/if}
		{#if plugin.state === 'review'}
			<Callout
				tone="pending"
				title="v{plugin.latestVersion} waits for your review"
				description="Agents keep running {plugin.activeVersion
					? `v${plugin.activeVersion}`
					: 'the community version'} until you use the new one."
			>
				{#snippet action()}
					{#if shown.ref !== plugin.latestVersion}
						<Button variant="outline" size="sm" href={versionHref(plugin.latestVersion)}>
							Review v{plugin.latestVersion}
						</Button>
					{/if}
				{/snippet}
			</Callout>
		{:else if plugin.state === 'draft'}
			<Callout
				tone="warning"
				title="Not reviewed yet"
				description="Agents run the latest draft until you activate a version."
			/>
		{:else if plugin.source === 'fork' && plugin.runnable !== 'community'}
			<Callout
				tone="info"
				title="Your fork runs instead of the community version"
				description="Agents use v{plugin.runnable}. Community v{community!
					.version} stays one click away."
			>
				{#snippet action()}
					{#if shown.ref !== 'community'}
						<Button variant="outline" size="sm" icon={Undo2} onclick={() => activate('community')}>
							Use community v{community!.version}
						</Button>
					{/if}
				{/snippet}
			</Callout>
		{/if}
		{#if !runsThis}
			<p class="text-sm text-muted-foreground">
				You are looking at {shown.label}; agents run {plugin.runnable === 'community'
					? 'the community version'
					: `v${plugin.runnable}`}.
				<a class="font-medium text-primary hover:underline" href={versionHref(plugin.runnable)}>
					Show it
				</a>
			</p>
		{/if}

		<div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
			<div class="flex min-w-0 flex-col gap-3">
				{#if shown.preview}
					<PluginPreview
						name={plugin.name}
						title={shown.title}
						versionLabel={shown.label}
						view={shown.preview.view}
						data={shown.preview.data}
						images={shown.preview.images}
						sample={shown.preview.sample}
					/>
				{:else}
					<div
						class="flex flex-col items-center gap-2 rounded-2xl border border-dashed px-6 py-12 text-center"
					>
						<LayoutTemplate class="size-6 text-muted-foreground" aria-hidden="true" />
						<p class="text-sm font-medium">No cards for this plugin</p>
						<p class="max-w-sm text-sm text-pretty text-muted-foreground">
							Its result goes to the agent as JSON. Ask your agent to add a view (and an example)
							with plugin_save to see it as cards in the chat.
						</p>
					</div>
				{/if}
			</div>

			<aside class="flex min-w-0 flex-col gap-4">
				<Section title="About">
					<div class="flex flex-col gap-3 text-sm leading-relaxed">
						<ClampedText text={shown.description} threshold={320} />
						<ChipList items={shown.hosts} label="Hosts" />
					</div>
				</Section>
				<Section title="Ask your agent" description="With Homebrowser connected, say:">
					<PromptList {prompts} />
				</Section>
				<Section title="Options" description="What an agent can pass.">
					<PluginOptions schema={shown.inputSchemaValue} />
				</Section>
				<Section title="Make it yours">
					<div class="flex flex-col gap-3">
						<p class="text-sm text-pretty text-muted-foreground">
							{plugin.source === 'own'
								? 'Edit the code below, or ask your agent for a new version: you review it before it runs.'
								: 'Fork it: edit the code below, or ask your agent to change it. Your version is kept apart, and the community one stays available.'}
						</p>
						<div class="flex flex-wrap gap-2">
							<CopyButton
								value={forkPrompt(plugin.name)}
								label="Copy a prompt for your agent"
								text="Copy a prompt for your agent"
								showLabel
								variant="outline"
							/>
							<Button
								variant="outline"
								size="xs"
								icon={plugin.source === 'community' ? GitFork : Pencil}
								href="#code"
								onclick={() => {
									code = shown.code;
									description = shown.description;
									note = '';
									editing = true;
								}}
							>
								{plugin.source === 'community' ? 'Fork and edit' : 'Edit'}
							</Button>
						</div>
					</div>
				</Section>
			</aside>
		</div>

		<Section
			id="code"
			title="Code"
			description="{lines(
				shown.code
			)} of TypeScript. Runs in a sandbox; every browser call goes through the guard."
		>
			{#snippet actions()}
				<VersionSelect
					value={String(shown.ref)}
					versions={plugin.versions.map((v) => ({
						value: String(v.ref),
						label:
							v.label +
							(v.ref === plugin.runnable
								? ' · runs'
								: v.ref === plugin.latestVersion
									? ' · latest'
									: '')
					}))}
					onSelect={(v) =>
						// versionHref is already resolved against the app base path
						// eslint-disable-next-line svelte/no-navigation-without-resolve
						goto(versionHref(v === 'community' ? v : Number(v)))}
				/>
			{/snippet}
			{#if editing}
				<div class="flex flex-col gap-3">
					{#if shown.ref === 'community'}
						<p class="text-sm text-muted-foreground">
							Saving makes your fork: it runs instead of community v{community?.version}, which you
							can switch back to at any time.
						</p>
					{/if}
					<Textarea class="min-h-96 mono text-xs" bind:value={code} aria-label="Code" />
					<Textarea bind:value={description} aria-label="Description" />
					<Textarea bind:value={note} placeholder="What changed (optional)" aria-label="Note" />
					<div class="flex gap-2">
						<Button onclick={() => save(shown.ref)}>Save as active version</Button>
						<Button variant="ghost" onclick={() => (editing = false)}>Cancel</Button>
					</div>
				</div>
			{:else}
				<CodeBlock code={shown.code} html={shown.codeHtml} label="Code" />
			{/if}
		</Section>

		<Disclosure
			title="For developers"
			description="Input and output schemas, the view and the example as JSON"
		>
			<div class="flex flex-col gap-1">
				<h3 class="text-sm font-semibold">Input</h3>
				<p class="text-sm text-muted-foreground">
					What an agent passes to plugin_run, typed in the script as
					<code class="mono text-xs">{shown.inputType}</code>.
				</p>
			</div>
			<SchemaView
				schema={shown.inputSchemaValue}
				raw={shown.inputSchema}
				rawHtml={shown.inputSchemaHtml}
				label="Input schema"
			/>
			{#if shown.outputSchemaValue}
				<h3 class="pt-2 text-sm font-semibold">Output</h3>
				<SchemaView
					schema={shown.outputSchemaValue}
					raw={shown.outputSchema ?? undefined}
					rawHtml={shown.outputSchemaHtml}
					label="Output schema"
				/>
			{/if}
			{#if shown.view}
				<h3 class="pt-2 text-sm font-semibold">View</h3>
				<CodeBlock code={shown.view} html={shown.viewHtml} label="View" />
			{/if}
			{#if shown.example}
				<h3 class="pt-2 text-sm font-semibold">Example</h3>
				<CodeBlock code={shown.example} html={shown.exampleHtml} label="Example" />
			{/if}
			<h3 class="pt-2 text-sm font-semibold">Runs</h3>
			<KeyValueList
				columns={2}
				items={[
					{ label: 'Runs', value: `${plugin.stats.runCount} (${plugin.stats.failCount} failed)` },
					{ label: 'Last run', value: plugin.stats.lastRunAt, type: 'datetime' },
					{
						label: 'This version',
						value:
							shown.author === 'community'
								? `Community, by ${shown.authorName}`
								: shown.author === 'owner'
									? 'Written by you'
									: `Saved by ${shown.authorName ?? 'an agent'}`
					},
					...(shown.createdAt
						? [{ label: 'Saved', value: shown.createdAt, type: 'datetime' as const }]
						: []),
					...(shown.basedOn ? [{ label: 'Based on', value: shown.basedOn }] : []),
					...(shown.note ? [{ label: 'Note', value: shown.note }] : []),
					...(plugin.stats.lastError
						? [{ label: 'Last error', value: plugin.stats.lastError }]
						: [])
				]}
			/>
		</Disclosure>

		<Disclosure title="Versions" description="{plugin.versions.length} available">
			<ItemList
				variant="inset"
				label="Versions"
				empty="No versions."
				items={plugin.versions.map((v) => ({
					id: String(v.ref),
					title: v.label,
					description: v.note ?? undefined,
					time: v.createdAt ?? undefined,
					details: [
						v.author === 'owner' ? 'you' : (v.authorName ?? v.author),
						...(v.basedOn ? [`from ${v.basedOn}`] : [])
					],
					status: v.ref === plugin.runnable ? 'active' : undefined,
					href: versionHref(v.ref)
				}))}
			/>
		</Disclosure>

		{#if plugin.source !== 'community'}
			<Section
				title={plugin.source === 'fork' ? 'Delete your fork' : 'Delete'}
				tone="danger"
				description={plugin.source === 'fork'
					? 'Deletes your versions; agents go back to the community version.'
					: 'Removes the plugin and all its versions. Agents can save it again.'}
			>
				<Button
					variant="destructive"
					size="sm"
					icon={Trash2}
					onclick={() => (confirmDelete = true)}
				>
					{plugin.source === 'fork' ? 'Delete my versions' : `Delete ${plugin.name}`}
				</Button>
			</Section>

			<ConfirmDialog
				bind:open={confirmDelete}
				title={plugin.source === 'fork' ? 'Delete your fork?' : `Delete ${plugin.name}?`}
				description={plugin.source === 'fork'
					? 'Your versions are deleted; the community version runs again.'
					: 'All its versions are deleted.'}
				confirmLabel="Delete"
				onConfirm={() => remove(plugin.source === 'fork')}
			/>
		{/if}
	</Page>
</Boundary>
