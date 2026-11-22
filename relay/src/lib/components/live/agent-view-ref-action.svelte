<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import Crosshair from '@lucide/svelte/icons/crosshair';
	import MousePointerClick from '@lucide/svelte/icons/mouse-pointer-click';
	import TextCursorInput from '@lucide/svelte/icons/text-cursor-input';
	import X from '@lucide/svelte/icons/x';
	import type { DebugAction } from 'protocol';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { NativeSelect, NativeSelectOption } from '#lib/components/ui/native-select/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import type { RefKind } from '#lib/live/agent-view.ts';

	/**
	 * What the owner can do with a ref of the agent view: exactly the agent's action for that
	 * kind of element (click, type with Enter after, choose an option, toggle), plus showing it
	 * on the live view (scrolls the page there).
	 */
	type Props = {
		ref: string;
		target: RefKind;
		act: (action: DebugAction) => Promise<void>;
		reveal: () => Promise<void>;
		close: () => void;
	};

	let { ref, target, act, reveal, close }: Props = $props();

	let text = $state('');
	let submit = $state(false);
	let choice = $state('');
	let busy = $state(false);

	const run = async (action: DebugAction) => {
		busy = true;
		try {
			await act(action);
		} finally {
			busy = false;
		}
	};

	function type(event: SubmitEvent) {
		event.preventDefault();
		void run({ kind: 'type', ref, text, submit });
	}
</script>

<div
	class="my-1 flex flex-col gap-2 rounded-md border bg-background p-2 font-sans text-xs"
	data-slot="agent-view-ref-action"
>
	{#if target.kind === 'field'}
		{#if target.secret}
			<p class="text-muted-foreground">
				Passwords never go through the agent's path: type them on the live view.
			</p>
		{:else}
			<form class="flex flex-wrap items-center gap-2" onsubmit={type}>
				<Input
					bind:value={text}
					class="h-8 min-w-40 flex-1 text-xs"
					placeholder="Text to type into {ref}"
					aria-label="Text to type into {ref}"
					autocomplete="off"
					spellcheck={false}
				/>
				<Label class="text-xs font-normal">
					<Switch size="sm" bind:checked={submit} />Enter after
				</Label>
				<Button type="submit" size="sm" icon={TextCursorInput} loading={busy}>Type</Button>
			</form>
		{/if}
	{:else if target.kind === 'select'}
		<div class="flex flex-wrap items-center gap-2">
			<NativeSelect size="sm" bind:value={choice} aria-label="Option for {ref}" class="min-w-40">
				<NativeSelectOption value="" disabled>Choose an option</NativeSelectOption>
				{#each target.options as option (option)}
					<NativeSelectOption value={option}>{option}</NativeSelectOption>
				{/each}
			</NativeSelect>
			<Button
				size="sm"
				icon={Check}
				disabled={!choice}
				loading={busy}
				onclick={() => run({ kind: 'select', ref, values: [choice] })}>Choose</Button
			>
		</div>
	{/if}
	<div class="flex flex-wrap items-center gap-1">
		{#if target.kind === 'click'}
			<Button
				size="xs"
				icon={MousePointerClick}
				loading={busy}
				onclick={() => run({ kind: 'click', ref })}>Click {ref}</Button
			>
		{:else if target.kind === 'toggle'}
			<Button size="xs" icon={Check} loading={busy} onclick={() => run({ kind: 'click', ref })}
				>{target.checked ? 'Uncheck' : 'Check'} {ref}</Button
			>
		{/if}
		<Button variant="ghost" size="xs" icon={Crosshair} onclick={reveal}>Show on screen</Button>
		<Button
			variant="ghost"
			size="icon-xs"
			class="ml-auto"
			icon={X}
			aria-label="Close"
			onclick={close}
		/>
	</div>
</div>
