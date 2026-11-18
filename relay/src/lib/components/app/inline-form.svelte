<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';

	/**
	 * One text input and its button on a line (rename): stacks on narrow screens. The input
	 * clears once `onSubmit` resolves to true.
	 */
	type Props = {
		label: string;
		submitLabel: string;
		placeholder?: string;
		maxlength?: number;
		onSubmit: (value: string) => Promise<boolean>;
	};

	let { label, submitLabel, placeholder, maxlength, onSubmit }: Props = $props();
	let value = $state('');

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (await onSubmit(value.trim())) value = '';
	}
</script>

<form class="flex flex-col gap-2 sm:flex-row" onsubmit={submit} data-slot="inline-form">
	<Input bind:value {placeholder} {maxlength} aria-label={label} class="sm:max-w-sm" />
	<Button type="submit" variant="outline" disabled={!value.trim()}>{submitLabel}</Button>
</form>
