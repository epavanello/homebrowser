<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const promptStackVariants = tv({
		slots: {
			root: 'flex flex-col gap-4 rounded-2xl border bg-card/80 p-4 shadow-plate backdrop-blur sm:p-5',
			head: 'flex items-center gap-2 text-xs font-medium text-muted-foreground',
			/** Two bubbles on phones, all of them from `sm` up */
			list: 'flex flex-col gap-4 max-sm:[&>li:nth-child(n+3)]:hidden',
			item: 'flex flex-col gap-1.5',
			bubble:
				'ml-auto max-w-[88%] rounded-2xl rounded-br-sm bg-primary px-3.5 py-2 text-sm text-pretty text-primary-foreground shadow-sm',
			ran: 'flex min-w-0 items-center gap-2 text-xs text-muted-foreground',
			plugin: 'mono truncate text-foreground/80',
			done: 'ml-auto shrink-0 rounded-full bg-success/10 px-2 py-0.5 text-[11px] font-medium text-success'
		}
	});
</script>

<script lang="ts">
	import MessageCircle from '@lucide/svelte/icons/message-circle';
	import PluginTile from '#lib/components/app/plugin-tile.svelte';

	/** Things owners ask, each answered by a community plugin: a short conversation */
	type Props = { items: { prompt: string; name: string; accent: string | null }[] };

	let { items }: Props = $props();

	const styles = promptStackVariants();
</script>

<div class={styles.root()} data-slot="prompt-stack">
	<p class={styles.head()}>
		<MessageCircle class="size-3.5" aria-hidden="true" />Ask your agent
	</p>
	<ul class={styles.list()}>
		{#each items as item (item.prompt)}
			<li class={styles.item()}>
				<p class={styles.bubble()}>{item.prompt}</p>
				<p class={styles.ran()}>
					<PluginTile name={item.name} accent={item.accent} size="xs" />
					<span class={styles.plugin()}>{item.name}</span>
					<span class={styles.done()}>one call</span>
				</p>
			</li>
		{/each}
	</ul>
</div>
