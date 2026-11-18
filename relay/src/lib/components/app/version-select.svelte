<script lang="ts" module>
	/** `value`: what `onSelect` gets back (`3`, `community`); `label`: what the menu shows */
	export type VersionOption = { value: string; label: string };
</script>

<script lang="ts">
	import { NativeSelect, NativeSelectOption } from '#lib/components/ui/native-select/index.js';

	/** Picks one version of something; `onSelect` navigates or loads it */
	type Props = {
		versions: VersionOption[];
		value: string;
		onSelect: (value: string) => void;
		label?: string;
	};

	let { versions, value, onSelect, label = 'Version' }: Props = $props();
</script>

<NativeSelect
	size="sm"
	aria-label={label}
	{value}
	onchange={(e) => onSelect(e.currentTarget.value)}
>
	{#each versions as v (v.value)}
		<NativeSelectOption value={v.value}>{v.label}</NativeSelectOption>
	{/each}
</NativeSelect>
