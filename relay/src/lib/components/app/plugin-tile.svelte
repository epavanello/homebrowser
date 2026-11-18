<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	export const pluginTileVariants = tv({
		base: [
			'relative grid shrink-0 place-items-center overflow-hidden font-semibold text-white select-none',
			'bg-linear-to-br from-(--tile-from) to-(--tile-to) shadow-sm ring-1 ring-black/5 ring-inset dark:ring-white/15',
			// a soft highlight, so flat brand colors still read as a tile
			'after:absolute after:inset-0 after:bg-linear-to-b after:from-white/20 after:to-transparent'
		],
		variants: {
			size: {
				xs: 'size-5 rounded-md text-[10px]',
				sm: 'size-9 rounded-lg text-sm',
				md: 'size-11 rounded-xl text-base',
				lg: 'size-16 rounded-2xl text-2xl',
				xl: 'size-16 rounded-2xl text-2xl sm:size-20 sm:rounded-3xl sm:text-3xl'
			}
		},
		defaultVariants: { size: 'md' }
	});

	export type PluginTileSize = VariantProps<typeof pluginTileVariants>['size'];

	/** Same name, same colors: a hue from the name when the plugin has no accent */
	export function tileColors(name: string, accent: string | null | undefined) {
		if (accent) return { from: accent, to: `color-mix(in oklab, ${accent} 70%, black)` };
		let hash = 0;
		for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
		const hue = hash % 360;
		return { from: `oklch(0.68 0.16 ${hue})`, to: `oklch(0.5 0.17 ${(hue + 40) % 360})` };
	}
</script>

<script lang="ts">
	/** A plugin's tile: the site's initial on its brand color (no third-party logo is loaded) */
	type Props = { name: string; accent?: string | null; size?: PluginTileSize };

	let { name, accent, size }: Props = $props();

	const colors = $derived(tileColors(name, accent));
	const initial = $derived((name.split(/[._-]/)[0] ?? name).charAt(0).toUpperCase());
</script>

<span
	class={pluginTileVariants({ size })}
	style:--tile-from={colors.from}
	style:--tile-to={colors.to}
	aria-hidden="true"
	data-slot="plugin-tile"><span class="relative">{initial}</span></span
>
