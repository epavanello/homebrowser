<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	export const itemListVariants = tv({
		slots: {
			list: 'divide-y text-sm',
			row: 'flex items-center gap-3',
			// Two lines on phones, one line from `sm` up: title, description, then the meta
			body: 'flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-3',
			title: 'truncate font-medium sm:max-w-[45%] sm:shrink-0',
			description: 'truncate text-muted-foreground sm:min-w-0 sm:flex-1',
			meta: 'flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground sm:ml-auto sm:shrink-0 sm:flex-nowrap',
			empty: 'text-sm text-muted-foreground'
		},
		variants: {
			/** `inset`: rows padded to the edges of a `flush` section. `plain`: inside a card body */
			variant: {
				inset: { row: 'px-4 py-2.5', empty: 'p-4' },
				plain: { row: 'py-2.5 first:pt-0 last:pb-0' }
			},
			link: { true: { row: 'hover:bg-muted/50' } }
		},
		defaultVariants: { variant: 'plain' }
	});

	export type ItemListVariant = VariantProps<typeof itemListVariants>['variant'];

	export type ListItem = {
		id: string;
		title: string;
		/** One line under the title, truncated */
		description?: string;
		/** When, first on the meta line */
		time?: Date | number | null;
		/** Short facts on the meta line (machine, client) */
		details?: (string | null | undefined)[];
		/** The whole row links there */
		href?: string;
		/** A raw status value, rendered as a badge */
		status?: string;
		/** One button at the end of the row */
		action?: { label: string; run: () => unknown };
		/** A second button before it (e.g. a sign-in link next to Remove) */
		secondary?: { label: string; run: () => unknown };
	};
</script>

<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.js';
	import RelativeTime from './relative-time.svelte';
	import StatusBadge from './status-badge.svelte';

	/**
	 * Rows of things (approvals, activity, passkeys, clients): title, an optional description,
	 * a meta line (time · facts), then a status and one action at the end. Stacked on phones,
	 * so nothing wraps into a mess; one line on wider screens.
	 */
	type Props = { items: ListItem[]; empty: string; variant?: ItemListVariant; label?: string };

	let { items, empty, variant, label }: Props = $props();

	const styles = $derived(itemListVariants({ variant }));
	const linkRow = $derived(itemListVariants({ variant, link: true }).row());
</script>

{#snippet content(item: ListItem)}
	{@const details = (item.details ?? []).filter(Boolean)}
	<div class={styles.body()}>
		<span class={styles.title()} title={item.title}>{item.title}</span>
		{#if item.description}
			<span class={styles.description()} title={item.description}>{item.description}</span>
		{/if}
		{#if item.time !== undefined || details.length > 0}
			<span class={styles.meta()}>
				{#if item.time !== undefined}<RelativeTime
						value={item.time}
						interactive={!item.href}
					/>{/if}
				{#each details as detail, index (index)}
					{#if index > 0 || item.time !== undefined}<span aria-hidden="true">·</span>{/if}
					<span>{detail}</span>
				{/each}
			</span>
		{/if}
	</div>
	{#if item.status}<StatusBadge status={item.status} />{/if}
	{#if item.secondary}
		<Button variant="ghost" size="sm" onclick={() => item.secondary!.run()}
			>{item.secondary.label}</Button
		>
	{/if}
	{#if item.action}
		<Button variant="ghost" size="sm" onclick={() => item.action!.run()}>{item.action.label}</Button
		>
	{/if}
{/snippet}

{#if items.length === 0}
	<p class={styles.empty()}>{empty}</p>
{:else}
	<ul class={styles.list()} aria-label={label} data-slot="item-list">
		{#each items as item (item.id)}
			<li>
				{#if item.href}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- callers pass resolved hrefs -->
					<a href={item.href} class={linkRow}>{@render content(item)}</a>
				{:else}
					<div class={styles.row()}>{@render content(item)}</div>
				{/if}
			</li>
		{/each}
	</ul>
{/if}
