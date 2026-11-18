<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const pluginOptionsVariants = tv({
		slots: {
			root: 'flex flex-col divide-y',
			row: 'flex min-w-0 flex-col gap-1 py-2.5 first:pt-0 last:pb-0',
			head: 'flex flex-wrap items-baseline gap-x-2 gap-y-1',
			name: 'mono text-[13px] font-medium',
			flag: 'text-xs text-muted-foreground',
			desc: 'text-sm text-pretty text-muted-foreground',
			chips: 'flex flex-wrap gap-1',
			chip: 'rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground',
			choice: 'mono rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] text-primary',
			none: 'text-sm text-muted-foreground'
		}
	});
</script>

<script lang="ts">
	import { contentOf, parseSchema } from './schema-view.ts';

	/**
	 * A plugin's input as options a person reads: name, what it does, default and choices. The
	 * full schema stays in the developer section.
	 */
	type Props = { schema: unknown };

	let { schema }: Props = $props();

	const styles = pluginOptionsVariants();
	const options = $derived(contentOf(parseSchema(schema)).children);
	const plain = (json: string) => json.replace(/^"(.*)"$/, '$1');
</script>

{#if options.length}
	<ul class={styles.root()} data-slot="plugin-options">
		{#each options as option (option.name)}
			<li class={styles.row()}>
				<div class={styles.head()}>
					<span class={styles.name()}>{option.name}</span>
					<span class={styles.flag()}>{option.required ? 'required' : 'optional'}</span>
				</div>
				{#if option.description}<p class={styles.desc()}>{option.description}</p>{/if}
				{#if option.values.length || option.defaultValue !== undefined || option.constraints.length}
					<div class={styles.chips()}>
						{#each option.values as value (value)}
							<span class={styles.choice()}>{plain(value)}</span>
						{/each}
						{#if option.defaultValue !== undefined}
							<span class={styles.chip()}>default {plain(option.defaultValue)}</span>
						{/if}
						{#each option.constraints as constraint (constraint)}
							<span class={styles.chip()}>{constraint}</span>
						{/each}
					</div>
				{/if}
			</li>
		{/each}
	</ul>
{:else}
	<p class={styles.none()}>No options: it runs as is.</p>
{/if}
