<script lang="ts">
	import Ban from '@lucide/svelte/icons/ban';
	import CircleCheck from '@lucide/svelte/icons/circle-check';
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
		Disclosure,
		ItemList,
		KeyValueList,
		Page,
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

	const name = $derived(page.params.name!);
	const version = $derived(Number(page.url.searchParams.get('v')) || undefined);
	let confirmDelete = $state(false);
	let editing = $state(false);
	let code = $state('');
	let description = $state('');
	let note = $state('');

	const versionHref = (v: number) =>
		`${resolve('/(app)/plugins/[name]', { name })}?v=${v}` as const;

	const args = $derived(version ? { name, version } : { name });
	const reload = () => getPlugin(args).refresh();

	const activate = (v: number) =>
		attempt(activatePlugin({ name, version: v }).then(reload), `v${v} is active`);
	const toggle = (disabled: boolean) =>
		attempt(setPluginDisabled({ name, disabled }).then(reload), disabled ? 'Disabled' : 'Enabled');
	const remove = () =>
		attempt(
			deletePlugin(name).then(() => goto(resolve('/(app)/plugins'))),
			'Plugin deleted'
		);
	const save = (baseVersion: number) =>
		attempt(
			editPlugin({ name, baseVersion, code, description, note }).then(() => {
				editing = false;
				// The new version is the active one, which the page shows without ?v=
				return goto(resolve('/(app)/plugins/[name]', { name }), { replaceState: true });
			}),
			'Saved as a new active version'
		);
</script>

<Boundary>
	{@const plugin = await getPlugin(args)}
	{@const shown = plugin.shown}
	<Page
		variant="detail"
		title={plugin.name}
		description={shown.title}
		back={{ href: resolve('/(app)/plugins'), label: 'Plugins' }}
	>
		{#snippet meta()}<StatusBadge status={plugin.state} />{/snippet}
		{#snippet actions()}
			{#if plugin.activeVersion !== shown.version}
				<Button icon={CircleCheck} onclick={() => activate(shown.version)}>
					Activate v{shown.version}
				</Button>
			{/if}
			<Button variant="outline" icon={Ban} onclick={() => toggle(!plugin.disabled)}>
				{plugin.disabled ? 'Enable' : 'Disable'}
			</Button>
		{/snippet}

		{#if plugin.state === 'review'}
			<Callout
				tone="pending"
				title="v{plugin.latestVersion} waits for your review"
				description="Agents keep running v{plugin.activeVersion} until you activate the new one."
			>
				{#snippet action()}
					{#if shown.version !== plugin.latestVersion}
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
		{/if}

		<div class="flex flex-wrap items-center gap-x-4 gap-y-2">
			<VersionSelect
				value={shown.version}
				versions={plugin.versions.map((v) => ({
					version: v.version,
					label:
						v.version === plugin.activeVersion
							? 'active'
							: v.version === plugin.latestVersion
								? 'latest'
								: undefined
				}))}
				onSelect={(v) =>
					// versionHref is already resolved against the app base path
					// eslint-disable-next-line svelte/no-navigation-without-resolve
					goto(versionHref(v))}
			/>
			<ChipList items={shown.hosts} label="Hosts" />
		</div>

		{#if shown.description}<ClampedText text={shown.description} />{/if}

		<Section title="Input" description="What an agent passes to plugin_run.">
			<SchemaView
				schema={shown.inputSchemaValue}
				raw={shown.inputSchema}
				rawHtml={shown.inputSchemaHtml}
				label="Input schema"
			/>
		</Section>
		{#if shown.outputSchemaValue}
			<Section title="Output" description="What the plugin returns.">
				<SchemaView
					schema={shown.outputSchemaValue}
					raw={shown.outputSchema ?? undefined}
					rawHtml={shown.outputSchemaHtml}
					label="Output schema"
				/>
			</Section>
		{/if}

		<Section title="Details">
			<KeyValueList
				columns={2}
				items={[
					{
						label: 'Status',
						value:
							shown.version === plugin.runnableVersion
								? 'Runs with plugin_run'
								: 'Not used by plugin_run'
					},
					{
						label: 'Written by',
						value: shown.author === 'owner' ? 'You' : (shown.clientName ?? 'An agent')
					},
					{ label: 'Saved', value: shown.createdAt, type: 'datetime' },
					{ label: 'Runs', value: `${plugin.runCount} (${plugin.failCount} failed)` },
					{ label: 'Last run', value: plugin.lastRunAt, type: 'datetime' },
					...(shown.note ? [{ label: 'Note', value: shown.note }] : []),
					...(plugin.lastError ? [{ label: 'Last error', value: plugin.lastError }] : [])
				]}
			/>
		</Section>

		<Disclosure
			title="Code"
			description="{shown.code.split('\n')
				.length} lines. Runs in a sandbox; each browser call goes through the guard."
		>
			{#if editing}
				<div class="flex flex-col gap-3">
					<Textarea class="min-h-80 mono text-xs" bind:value={code} aria-label="Code" />
					<Textarea bind:value={description} aria-label="Description" />
					<Textarea bind:value={note} placeholder="What changed (optional)" aria-label="Note" />
					<div class="flex gap-2">
						<Button onclick={() => save(shown.version)}>Save as active version</Button>
						<Button variant="ghost" onclick={() => (editing = false)}>Cancel</Button>
					</div>
				</div>
			{:else}
				<CodeBlock code={shown.code} html={shown.codeHtml} label="Code" />
				<div>
					<Button
						variant="outline"
						size="sm"
						onclick={() => {
							code = shown.code;
							description = shown.description;
							note = '';
							editing = true;
						}}>Edit</Button
					>
				</div>
			{/if}
		</Disclosure>

		{#if shown.view}
			<Disclosure
				title="View"
				description="How plugin_run shows the result in the chat, checked against the output schema."
			>
				<CodeBlock code={shown.view} html={shown.viewHtml} label="View" />
			</Disclosure>
		{:else}
			<p class="text-sm text-muted-foreground">
				No view: the result is only returned to the agent. A view is optional.
			</p>
		{/if}

		<Disclosure
			title="Versions"
			description="{plugin.versions.length} saved{plugin.activeVersion
				? `, v${plugin.activeVersion} active`
				: ''}"
		>
			<ItemList
				variant="inset"
				label="Versions"
				empty="No versions."
				items={plugin.versions.map((v) => ({
					id: String(v.version),
					title: `v${v.version}`,
					description: v.note ?? undefined,
					time: v.createdAt,
					details: [v.author === 'owner' ? 'you' : (v.clientName ?? 'agent')],
					status:
						v.version === plugin.activeVersion
							? 'active'
							: v.version === plugin.runnableVersion
								? 'draft'
								: undefined,
					href: versionHref(v.version)
				}))}
			/>
		</Disclosure>

		<Section
			title="Delete"
			tone="danger"
			description="Removes the plugin and all its versions. Agents can save it again."
		>
			<Button variant="destructive" size="sm" icon={Trash2} onclick={() => (confirmDelete = true)}>
				Delete {plugin.name}
			</Button>
		</Section>

		<ConfirmDialog
			bind:open={confirmDelete}
			title="Delete {plugin.name}?"
			description="All its versions are deleted."
			confirmLabel="Delete"
			onConfirm={remove}
		/>
	</Page>
</Boundary>
