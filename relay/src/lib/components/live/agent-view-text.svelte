<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const agentViewTextVariants = tv({
		slots: {
			root: 'min-h-0 overflow-auto overscroll-contain rounded-md border bg-muted/40 p-2 font-mono text-[11px] leading-4',
			line: 'rounded-sm px-1 break-words whitespace-pre-wrap',
			ref: 'cursor-pointer rounded-sm px-0.5 text-primary underline decoration-dotted underline-offset-2 hover:bg-primary/15 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'
		},
		variants: {
			marked: { true: { line: 'bg-primary/10 ring-1 ring-primary/40' } },
			picked: { true: { ref: 'bg-primary/20 no-underline' } },
			/** The frame around the website's content (headers the relay adds) */
			chrome: { true: { line: 'text-muted-foreground' } }
		}
	});
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { parseLine, type RefKind } from '#lib/live/agent-view.ts';

	/**
	 * A page view in the agent's exact text, small and monospace, with its refs as buttons:
	 * hovering one shows it on the live view, picking one marks its line and opens its actions
	 * (`actions`) under it.
	 */
	type Props = {
		lines: string[];
		selected: string | null;
		hover: (ref: string | null) => void;
		pick: (ref: string) => void;
		actions: Snippet<[string, RefKind]>;
		class?: string;
	};

	let { lines, selected, hover, pick, actions, class: className }: Props = $props();

	const styles = agentViewTextVariants();
	const parsed = $derived(lines.map(parseLine));
	const isChrome = (line: string) =>
		/^(Tab t\d+ \(active\)|URL: |Other tabs: |Closed idle tabs: |--- |Above this view: |More below: )/.test(
			line
		);

	let root = $state<HTMLDivElement | null>(null);

	/** The picked line (from inspect, or a click) is scrolled into the panel's view */
	$effect(() => {
		if (!selected || !root) return;
		const line = root.querySelector(`[data-refs~="${selected}"]`);
		line?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
	});
</script>

<div
	bind:this={root}
	class={styles.root({ class: className })}
	data-slot="agent-view-text"
	role="list"
	aria-label="Page view as the agent gets it"
>
	{#each parsed as parts, index (index)}
		{@const refs = parts.flatMap((part) => ('ref' in part ? [part.ref] : []))}
		{@const marked = selected !== null && refs.includes(selected)}
		<div
			class={styles.line({ marked, chrome: refs.length === 0 && isChrome(lines[index]!) })}
			data-refs={refs.join(' ')}
			role="listitem"
		>
			{#each parts as part, at (at)}{#if 'ref' in part}<button
						type="button"
						class={styles.ref({ picked: part.ref === selected })}
						title="{part.target.kind === 'field'
							? 'Type into'
							: part.target.kind === 'select'
								? 'Choose in'
								: 'Act on'} {part.ref}"
						onmouseenter={() => hover(part.ref)}
						onmouseleave={() => hover(null)}
						onfocus={() => hover(part.ref)}
						onblur={() => hover(null)}
						onclick={() => pick(part.ref)}>{part.text}</button
					>{:else}{part.text}{/if}{/each}
			{#if marked}
				{@const part = parts.find((item) => 'ref' in item && item.ref === selected)}
				{#if part && 'ref' in part}{@render actions(part.ref, part.target)}{/if}
			{/if}
		</div>
	{/each}
</div>
