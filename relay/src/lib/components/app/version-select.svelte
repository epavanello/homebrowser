<script lang="ts" module>
	export type VersionOption = { version: number; label?: string };
</script>

<script lang="ts">
	import { NativeSelect, NativeSelectOption } from '#lib/components/ui/native-select/index.js';

	/** Picks one version of something; `onSelect` navigates or loads it */
	type Props = {
		versions: VersionOption[];
		value: number;
		onSelect: (version: number) => void;
		label?: string;
	};

	let { versions, value, onSelect, label = 'Version' }: Props = $props();
</script>

<NativeSelect
	size="sm"
	aria-label={label}
	{value}
	onchange={(e) => onSelect(Number(e.currentTarget.value))}
>
	{#each versions as v (v.version)}
		<NativeSelectOption value={v.version}>
			v{v.version}{v.label ? ` · ${v.label}` : ''}
		</NativeSelectOption>
	{/each}
</NativeSelect>
