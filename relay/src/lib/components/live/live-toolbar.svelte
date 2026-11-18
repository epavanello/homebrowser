<script lang="ts" module>
	import type { Component } from 'svelte';

	/** One control: a toggle when `pressed` is set, a plain button otherwise */
	export type LiveControl = {
		/** Stable key (the label may change with the state) */
		id: string;
		label: string;
		icon: Component;
		run: () => unknown;
		pressed?: boolean;
		disabled?: boolean;
	};
</script>

<script lang="ts">
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import Minus from '@lucide/svelte/icons/minus';
	import Plus from '@lucide/svelte/icons/plus';
	import { ZOOM_LEVELS } from 'protocol';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as ButtonGroup from '#lib/components/ui/button-group/index.js';
	import { Toggle } from '#lib/components/ui/toggle/index.js';
	import * as Tooltip from '#lib/components/ui/tooltip/index.js';
	import type { ExtraKey } from '#lib/live/input.ts';

	/**
	 * The live view's controls, sized for fingers: groups of icon buttons (input, zoom, view)
	 * with tooltips on desktop, and a second row with the less common ones: keys phones lack
	 * and the page zoom of the machine's browser. Pressing a control never takes the focus:
	 * the device keyboard stays open while you use them.
	 */
	type Props = {
		groups: { label: string; controls: LiveControl[] }[];
		/** Shows the second row */
		more: boolean;
		onKey: (key: ExtraKey) => void;
		/** Page zoom of the machine's browser (1 = 100%) */
		pageZoom: number;
		onPageZoom: (step: -1 | 0 | 1) => void;
	};

	let { groups, more, onKey, pageZoom, onPageZoom }: Props = $props();

	const KEYS: { key: ExtraKey; label: string; text?: string; icon?: Component }[] = [
		{ key: 'Escape', label: 'Escape', text: 'Esc' },
		{ key: 'Tab', label: 'Tab', text: 'Tab' },
		{ key: 'Enter', label: 'Enter', text: 'Enter' },
		{ key: 'ArrowLeft', label: 'Arrow left', icon: ArrowLeft },
		{ key: 'ArrowUp', label: 'Arrow up', icon: ArrowUp },
		{ key: 'ArrowDown', label: 'Arrow down', icon: ArrowDown },
		{ key: 'ArrowRight', label: 'Arrow right', icon: ArrowRight }
	];

	const keepFocus = (event: MouseEvent) => event.preventDefault();
</script>

{#snippet control(item: LiveControl)}
	<Tooltip.Root>
		<Tooltip.Trigger>
			{#snippet child({ props })}
				{#if item.pressed !== undefined}
					<Toggle
						{...props}
						variant="outline"
						size="sm"
						aria-label={item.label}
						pressed={item.pressed}
						onPressedChange={() => item.run()}
						disabled={item.disabled}
					>
						<item.icon />
					</Toggle>
				{:else}
					<Button
						{...props}
						variant="outline"
						size="icon-sm"
						aria-label={item.label}
						icon={item.icon}
						disabled={item.disabled}
						onclick={() => item.run()}
					/>
				{/if}
			{/snippet}
		</Tooltip.Trigger>
		<Tooltip.Content>{item.label}</Tooltip.Content>
	</Tooltip.Root>
{/snippet}

<div
	class="flex flex-col gap-2"
	role="toolbar"
	aria-label="View controls"
	tabindex="-1"
	onmousedown={keepFocus}
	data-slot="live-toolbar"
>
	<div class="flex flex-wrap items-center gap-2">
		{#each groups as group (group.label)}
			<ButtonGroup.Root aria-label={group.label}>
				{#each group.controls as item (item.id)}{@render control(item)}{/each}
			</ButtonGroup.Root>
		{/each}
	</div>
	{#if more}
		<div class="flex flex-wrap items-center gap-2">
			<ButtonGroup.Root aria-label="Keys">
				{#each KEYS as item (item.key)}
					<Button
						variant="outline"
						size={item.icon ? 'icon-sm' : 'sm'}
						aria-label={item.label}
						icon={item.icon}
						onclick={() => onKey(item.key)}>{item.text}</Button
					>
				{/each}
			</ButtonGroup.Root>
			<ButtonGroup.Root aria-label="Page zoom">
				{@render control({
					id: 'page-zoom-out',
					label: 'Page zoom out',
					icon: Minus,
					disabled: pageZoom <= ZOOM_LEVELS[0],
					run: () => onPageZoom(-1)
				})}
				<Button
					variant="outline"
					size="sm"
					class="min-w-14 tabular-nums"
					aria-label="Reset page zoom"
					onclick={() => onPageZoom(0)}>{Math.round(pageZoom * 100)}%</Button
				>
				{@render control({
					id: 'page-zoom-in',
					label: 'Page zoom in',
					icon: Plus,
					disabled: pageZoom >= ZOOM_LEVELS.at(-1)!,
					run: () => onPageZoom(1)
				})}
			</ButtonGroup.Root>
		</div>
	{/if}
</div>
