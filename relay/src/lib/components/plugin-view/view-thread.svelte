<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	/**
	 * A List with `children`: a thread. Replies hang under a rail (a click on it folds the
	 * branch, like a forum), a pill says how many replies a folded branch hides, and the
	 * highlighted item stands out with every branch above it open.
	 */
	export const viewThreadVariants = tv({
		slots: {
			list: 'flex min-w-0 flex-col',
			node: 'relative min-w-0 rounded-lg transition-colors duration-300',
			// A thread is denser than a feed: the item's own column packs tighter
			body: 'min-w-0 [&>[data-slot=view-column]]:gap-1.5',
			replies: 'mt-1 flex min-w-0 gap-2',
			rail: 'group/rail relative w-3 shrink-0 cursor-pointer outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
			railLine:
				'absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-border transition-colors duration-200 group-hover/rail:bg-primary/60',
			toggle:
				'mt-1 inline-flex w-fit items-center gap-1 rounded-full bg-muted/60 px-2.5 py-0.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:bg-primary/10 hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50',
			chevron: 'size-3.5 transition-transform duration-200'
		},
		variants: {
			top: {
				true: { list: 'gap-3', node: 'border-t pt-3 first:border-t-0 first:pt-0' },
				false: { list: 'gap-2.5' }
			},
			highlighted: {
				true: {
					node: 'bg-primary/5 p-2.5 ring-2 ring-primary/40 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95 motion-safe:duration-500'
				},
				false: {}
			},
			open: { true: { chevron: 'rotate-90' }, false: {} }
		},
		defaultVariants: { top: false, highlighted: false, open: false }
	});

	export const MAX_DEPTH = 10;
</script>

<script lang="ts">
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import { SvelteSet } from 'svelte/reactivity';
	import { readPath, type Block } from '#lib/plugin-view/spec.ts';
	import ViewBlock from './view-block.svelte';
	import Self from './view-thread.svelte';

	type Props = {
		block: Extract<Block, { type: 'List' }>;
		items: unknown[];
		depth?: number;
		images: Record<string, string>;
		openLink: (url: string) => void;
	};

	let { block, items, depth = 0, images, openLink }: Props = $props();

	const fold = $derived(block.fold ?? 3);
	const repliesOf = (item: unknown): unknown[] => {
		if (!block.children) return [];
		const found = readPath(item, block.children);
		return Array.isArray(found) ? found.slice(0, 200) : [];
	};
	const isHighlighted = (item: unknown) =>
		block.highlight ? readPath(item, block.highlight) === true : false;
	/** The highlighted item is below: its branch opens */
	const leadsToHighlight = (item: unknown, level = 0): boolean =>
		level < MAX_DEPTH &&
		repliesOf(item).some((reply) => isHighlighted(reply) || leadsToHighlight(reply, level + 1));
	const countAll = (item: unknown, level = 0): number =>
		level >= MAX_DEPTH
			? 0
			: repliesOf(item).reduce((sum: number, reply) => sum + 1 + countAll(reply, level + 1), 0);

	/** Branches the owner toggled, away from their default (open above `fold`, or on the way) */
	const toggled = new SvelteSet<number>();
	const isOpen = (item: unknown, index: number) => {
		const byDefault = depth + 1 < fold || leadsToHighlight(item);
		return toggled.has(index) ? !byDefault : byDefault;
	};
	const flip = (index: number) => {
		if (toggled.has(index)) toggled.delete(index);
		else toggled.add(index);
	};
	const styles = $derived(viewThreadVariants({ top: depth === 0 }));
</script>

<div class={styles.list()} data-slot="view-thread">
	{#each items as item, index (index)}
		{@const replies = depth < MAX_DEPTH ? repliesOf(item) : []}
		{@const open = isOpen(item, index)}
		{@const parts = viewThreadVariants({
			top: depth === 0,
			highlighted: isHighlighted(item),
			open
		})}
		<div class={parts.node()} data-highlighted={isHighlighted(item) || undefined}>
			<div class={parts.body()}>
				<ViewBlock block={block.item} data={item} {images} {openLink} />
			</div>
			{#if replies.length > 0}
				{#if open}
					<div class={parts.replies()}>
						<button
							type="button"
							class={parts.rail()}
							aria-label="Fold {countAll(item)} replies"
							aria-expanded="true"
							onclick={() => flip(index)}><span class={parts.railLine()}></span></button
						>
						<div class="min-w-0 flex-1">
							<Self {block} items={replies} depth={depth + 1} {images} {openLink} />
						</div>
					</div>
				{:else}
					{@const hidden = countAll(item)}
					<button
						type="button"
						class={parts.toggle()}
						aria-expanded="false"
						onclick={() => flip(index)}
					>
						<ChevronRight class={parts.chevron()} />
						{hidden}
						{hidden === 1 ? 'reply' : 'replies'}
					</button>
				{/if}
			{/if}
		</div>
	{/each}
</div>
