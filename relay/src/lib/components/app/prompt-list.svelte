<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const promptListVariants = tv({
		slots: {
			root: 'flex flex-col gap-2',
			item: [
				'group/prompt flex min-w-0 items-center gap-2 rounded-2xl rounded-br-sm border bg-primary/5 py-1.5 pr-1.5 pl-3.5',
				'transition-colors hover:border-primary/30 hover:bg-primary/10'
			],
			text: 'min-w-0 flex-1 text-sm text-pretty',
			copy: 'opacity-60 transition-opacity group-hover/prompt:opacity-100'
		}
	});
</script>

<script lang="ts">
	import CopyButton from './copy-button.svelte';

	/** Things to say to an agent, as chat bubbles you can copy */
	type Props = { prompts: string[]; label?: string };

	let { prompts, label = 'Prompts' }: Props = $props();

	const styles = promptListVariants();
</script>

<ul class={styles.root()} aria-label={label} data-slot="prompt-list">
	{#each prompts as prompt (prompt)}
		<li class={styles.item()}>
			<span class={styles.text()}>“{prompt}”</span>
			<span class={styles.copy()}><CopyButton value={prompt} label="Copy prompt" /></span>
		</li>
	{/each}
</ul>
