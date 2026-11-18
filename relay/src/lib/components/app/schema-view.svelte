<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const schemaViewVariants = tv({
		slots: {
			root: 'flex min-w-0 flex-col gap-2',
			tree: 'flex min-w-0 flex-col divide-y rounded-md border bg-card [&>[data-slot=schema-field]]:px-3 [&>[data-slot=schema-field]]:py-2',
			row: 'flex min-w-0 flex-col gap-1 py-1.5',
			head: 'flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1',
			name: 'mono text-[13px] font-medium break-all',
			type: 'mono rounded bg-muted px-1.5 py-0.5 text-xs text-foreground/80',
			flag: 'text-xs',
			chip: 'mono rounded border px-1.5 py-0.5 text-[11px] leading-none text-muted-foreground',
			value: 'mono rounded bg-primary/10 px-1.5 py-0.5 text-[11px] leading-none text-primary',
			meta: 'text-xs text-muted-foreground',
			desc: 'max-w-prose text-sm text-pretty text-muted-foreground',
			nested: 'ml-1 flex min-w-0 flex-col border-l pl-2',
			label: 'text-xs font-medium text-muted-foreground',
			raw: 'mono max-h-48 overflow-auto rounded border bg-muted/40 p-2 text-xs',
			toggle: 'flex cursor-pointer list-none items-center gap-1 [&::-webkit-details-marker]:hidden',
			chevron:
				'size-3.5 shrink-0 text-muted-foreground transition-transform [details[open]>summary>&]:rotate-90',
			count: 'text-xs whitespace-nowrap text-muted-foreground before:mr-1 before:content-["·"]'
		},
		variants: {
			/** Required fields read as plain text; optional ones are quieter */
			required: {
				true: { flag: 'font-medium text-foreground/70' },
				false: { flag: 'text-muted-foreground' }
			}
		}
	});
</script>

<script lang="ts">
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import { contentOf, parseSchema, typeLabel, type SchemaNode } from './schema-view.ts';
	import CodeBlock from './code-block.svelte';
	import Disclosure from './disclosure.svelte';

	/**
	 * A JSON Schema as a readable field tree (name, type, required, default, constraints,
	 * description), with the original JSON folded away underneath. Nested objects, lists and
	 * alternatives start folded: the first level reads at a glance, details open on demand.
	 */
	type Props = {
		schema: unknown;
		/** The pretty-printed JSON for the "Raw JSON" disclosure; defaults to `JSON.stringify` */
		raw?: string;
		/** Highlighted HTML of the raw JSON, when the server made it */
		rawHtml?: string | null;
		label?: string;
	};

	let { schema, raw, rawHtml, label = 'Schema' }: Props = $props();

	const root = $derived(parseSchema(schema));
	const rawJson = $derived(raw ?? JSON.stringify(schema, null, 2));
	// An object's fields are the tree; any other root is one row
	const rows = $derived(root.type === 'object' && !root.raw ? root.children : [root]);
	const styles = $derived(schemaViewVariants());
</script>

{#snippet field(node: SchemaNode, isRoot: boolean, level: number)}
	{@const s = schemaViewVariants({ required: node.required })}
	{@const content = contentOf(node)}
	{@const inner = content.children.length + content.variants.length}
	{@const folds = inner > 0 || node.raw !== undefined}
	{#if folds}
		<details class="group {s.row()}" open={level === 0} data-slot="schema-field">
			<summary class={s.toggle()}>
				<ChevronRight class={s.chevron()} aria-hidden="true" />
				{@render head(node, isRoot, s)}
				{#if inner}<span class={s.count()}
						>{content.children.length
							? `${content.children.length} ${content.children.length === 1 ? 'field' : 'fields'}`
							: `${content.variants.length} options`}</span
					>{/if}
			</summary>
			{@render body(node, content, s, level)}
		</details>
	{:else}
		<div class={s.row()} data-slot="schema-field">
			{@render head(node, isRoot, s)}
			{@render body(node, content, s, level)}
		</div>
	{/if}
{/snippet}

{#snippet head(node: SchemaNode, isRoot: boolean, s: ReturnType<typeof schemaViewVariants>)}
	<div class={s.head()}>
		{#if node.name}
			<span class={s.name()}>{node.name}</span>
		{:else if node.key}
			<span class="{s.name()} text-muted-foreground">{node.key}</span>
		{:else if isRoot}
			<span class="{s.name()} text-muted-foreground">value</span>
		{/if}
		<span class={s.type()}>{typeLabel(node)}</span>
		{#if node.name}
			<span class={s.flag()}>{node.required ? 'required' : 'optional'}</span>
		{/if}
		{#each node.constraints as c (c)}<span class={s.chip()}>{c}</span>{/each}
		{#if node.defaultValue !== undefined}
			<span class={s.meta()}>default <span class={s.chip()}>{node.defaultValue}</span></span>
		{/if}
	</div>
{/snippet}

{#snippet body(
	node: SchemaNode,
	content: ReturnType<typeof contentOf>,
	s: ReturnType<typeof schemaViewVariants>,
	level: number
)}
	{#if node.values.length}
		<div class="flex flex-wrap items-center gap-1">
			{#each node.values as v (v)}<span class={s.value()}>{v}</span>{/each}
		</div>
	{/if}
	{#if node.description}<p class={s.desc()}>{node.description}</p>{/if}
	{#if node.raw !== undefined}
		<pre class={s.raw()}>{JSON.stringify(node.raw, null, 2)}</pre>
	{/if}
	{#if content.variants.length}
		<div class={s.nested()}>
			{#each content.variants as v, i (i)}
				<span class="{s.label()} pt-1">Option {i + 1}</span>
				{@render field(v, false, level + 1)}
			{/each}
		</div>
	{/if}
	{#if content.children.length}
		<div class={s.nested()}>
			{#each content.children as child, i (child.name ?? child.key ?? i)}
				{@render field(child, false, level + 1)}
			{/each}
		</div>
	{/if}
{/snippet}

<div class={styles.root()} data-slot="schema-view">
	{#if root.description}<p class={styles.desc()}>{root.description}</p>{/if}
	{#if rows.length}
		<div class={styles.tree()} role="group" aria-label={label}>
			{#each rows as row, i (row.name ?? row.key ?? i)}
				{@render field(row, rows.length === 1 && row === root, 0)}
			{/each}
		</div>
	{:else}
		<p class={styles.meta()}>No fields.</p>
	{/if}
	<Disclosure title="Raw JSON">
		<CodeBlock code={rawJson} html={rawHtml} {label} />
	</Disclosure>
</div>
