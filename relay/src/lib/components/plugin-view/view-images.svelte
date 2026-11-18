<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	/**
	 * Images are never cropped: the whole picture, scaled to fit the width and the size's height
	 * cap. One image keeps its own width; several make a carousel of pictures of equal height.
	 */
	export const viewImagesVariants = tv({
		slots: {
			frame:
				'group/image relative block w-fit max-w-full shrink-0 cursor-zoom-in overflow-hidden rounded-xl bg-muted ring-1 ring-border/70 transition-[box-shadow,ring-color] duration-300 outline-none hover:shadow-lg hover:ring-foreground/20 focus-visible:ring-3 focus-visible:ring-ring/50',
			image:
				'block h-auto w-auto max-w-full object-contain transition-[opacity,filter] duration-500 ease-out group-hover/image:brightness-[1.04]',
			play: 'pointer-events-none absolute inset-0 grid place-items-center',
			playButton:
				'grid size-12 place-items-center rounded-full bg-foreground/60 text-background shadow-lg ring-2 ring-background/70 backdrop-blur transition-transform duration-300 group-hover/image:scale-110',
			open: 'pointer-events-none absolute top-2 right-2 grid size-7 place-items-center rounded-full bg-background/80 text-foreground opacity-0 shadow-sm ring-1 ring-border/60 backdrop-blur transition-all duration-300 group-hover/image:opacity-100 motion-safe:translate-y-1 motion-safe:group-hover/image:translate-y-0',
			carousel: 'group/carousel relative min-w-0',
			track:
				'relative flex items-center snap-x snap-mandatory scroll-px-0.5 gap-2 overflow-x-auto scroll-smooth px-0.5 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
			arrow:
				'absolute top-1/2 z-10 grid size-8 -translate-y-1/2 place-items-center rounded-full bg-background/85 text-foreground shadow-md ring-1 ring-border/60 backdrop-blur transition-all duration-300 outline-none hover:scale-105 hover:bg-background focus-visible:opacity-100 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:!opacity-0 opacity-0 group-hover/carousel:opacity-100',
			counter:
				'pointer-events-none absolute top-2.5 left-2.5 z-10 rounded-full bg-foreground/70 px-2 py-0.5 text-[11px] font-medium text-background tabular-nums backdrop-blur',
			dots: 'mt-2 flex items-center justify-center gap-1.5'
		},
		variants: {
			size: { sm: {}, md: {}, lg: {} },
			many: { true: { frame: 'snap-start' }, false: {} },
			video: { true: { frame: 'cursor-pointer' }, false: {} },
			loaded: {
				true: {},
				false: { frame: 'motion-safe:animate-pulse', image: 'opacity-0' }
			}
		},
		compoundVariants: [
			{ many: false, size: 'sm', class: { image: 'max-h-32' } },
			{ many: false, size: 'md', class: { image: 'max-h-72' } },
			{ many: false, size: 'lg', class: { image: 'max-h-[28rem]' } },
			{ many: false, loaded: false, class: { frame: 'h-40 w-64' } },
			{ many: true, size: 'sm', class: { image: 'max-h-32' } },
			{ many: true, size: 'md', class: { image: 'max-h-56' } },
			{ many: true, size: 'lg', class: { image: 'max-h-80' } },
			{ many: true, class: { frame: 'max-w-[85%]' } },
			{ many: true, loaded: false, class: { image: 'h-40 w-48' } }
		],
		defaultVariants: { size: 'md', many: false, video: false, loaded: false }
	});

	const dotVariants = tv({
		base: 'h-1.5 rounded-full transition-all duration-300 outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
		variants: {
			active: {
				true: 'w-4 bg-primary',
				false: 'w-1.5 bg-muted-foreground/30 hover:bg-muted-foreground/60'
			}
		}
	});
</script>

<script lang="ts">
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Play from '@lucide/svelte/icons/play';
	import { SvelteSet } from 'svelte/reactivity';

	/**
	 * An Images block. Each entry is one of the plugin's image URLs (`images` maps it to the
	 * relay's signed copy, which is what the panel loads), whether it is a video's poster (a play
	 * button: videos play on the site, through `link`) and what a click opens (default: the image).
	 */
	export type MediaEntry = { url: string; video: boolean; link?: string };

	type Props = {
		entries: MediaEntry[];
		images: Record<string, string>;
		size?: 'sm' | 'md' | 'lg';
		openLink: (url: string) => void;
	};

	let { entries, images, size, openLink }: Props = $props();

	const loaded = new SvelteSet<string>();
	const failed = new SvelteSet<string>();
	const shown = $derived(entries.filter((entry) => !failed.has(entry.url)));
	const many = $derived(shown.length > 1);
	const styles = $derived(viewImagesVariants({ size, many }));

	let track = $state<HTMLDivElement>();
	let active = $state(0);
	let atStart = $state(true);
	let atEnd = $state(false);

	const update = () => {
		if (!track) return;
		const { scrollLeft, clientWidth, scrollWidth } = track;
		atStart = scrollLeft <= 2;
		atEnd = scrollLeft + clientWidth >= scrollWidth - 2;
		const frames = [...track.children] as HTMLElement[];
		if (atEnd) {
			active = frames.length - 1;
			return;
		}
		const distance = (frame: HTMLElement) => Math.abs(offset(frame) - scrollLeft);
		active = frames.reduce(
			(best, frame, index) => (distance(frame) < distance(frames[best]!) ? index : best),
			0
		);
	};

	/** Where a picture starts in the track (the track is its offset parent) */
	const offset = (frame: HTMLElement) =>
		frame.offsetLeft - (track!.firstElementChild as HTMLElement).offsetLeft;

	const go = (index: number) => {
		const frame = track?.children[Math.max(0, Math.min(index, shown.length - 1))] as
			HTMLElement | undefined;
		if (track && frame) track.scrollTo({ left: offset(frame) });
	};

	const watch = (node: HTMLDivElement) => {
		const observer = new ResizeObserver(update);
		observer.observe(node);
		return () => observer.disconnect();
	};

	/**
	 * Marks a picture loaded (or failed), also when it finished before hydration: server-rendered
	 * pages load images early, and an inline `onload` replay would be blocked by the CSP.
	 */
	const watchLoad = (url: string) => (node: HTMLImageElement) => {
		const settle = () => {
			if (node.naturalWidth > 0) {
				loaded.add(url);
				update();
			} else failed.add(url);
		};
		if (node.complete && node.src) settle();
		node.addEventListener('load', settle);
		node.addEventListener('error', settle);
		return () => {
			node.removeEventListener('load', settle);
			node.removeEventListener('error', settle);
		};
	};

	const open = (event: MouseEvent, url: string) => {
		event.preventDefault();
		if (/^https?:\/\//i.test(url)) openLink(url);
	};
</script>

{#snippet picture(entry: MediaEntry, index: number)}
	{@const url = entry.url}
	{@const target = entry.link || url}
	{@const parts = viewImagesVariants({ size, many, video: entry.video, loaded: loaded.has(url) })}
	{@const what = entry.video ? 'Play video' : 'Open image'}
	<a
		class={parts.frame()}
		href={target}
		onclick={(event) => open(event, target)}
		aria-label={many ? `${what} ${index + 1} of ${shown.length}` : what}
	>
		<img
			class={parts.image()}
			src={images[url]}
			alt=""
			loading="lazy"
			decoding="async"
			{@attach watchLoad(url)}
		/>
		{#if entry.video}
			<span class={parts.play()}>
				<span class={parts.playButton()}><Play class="ml-0.5 size-5 fill-current" /></span>
			</span>
		{:else}
			<span class={parts.open()}><ArrowUpRight class="size-3.5" /></span>
		{/if}
	</a>
{/snippet}

{#if shown.length === 1}
	{@render picture(shown[0]!, 0)}
{:else if many}
	<div class={styles.carousel()} role="group" aria-roledescription="carousel">
		<div class={styles.track()} bind:this={track} onscroll={update} {@attach watch}>
			{#each shown as entry, index (entry.url)}
				{@render picture(entry, index)}
			{/each}
		</div>
		<span class={styles.counter()}>{active + 1} / {shown.length}</span>
		<button
			type="button"
			class="{styles.arrow()} left-2"
			aria-label="Previous image"
			disabled={atStart}
			onclick={() => go(active - 1)}><ChevronLeft class="size-4" /></button
		>
		<button
			type="button"
			class="{styles.arrow()} right-2"
			aria-label="Next image"
			disabled={atEnd}
			onclick={() => go(active + 1)}><ChevronRight class="size-4" /></button
		>
		<div class={styles.dots()}>
			{#each shown as entry, index (entry.url)}
				<button
					type="button"
					class={dotVariants({ active: index === active })}
					aria-label="Show image {index + 1}"
					aria-current={index === active}
					onclick={() => go(index)}
				></button>
			{/each}
		</div>
	</div>
{/if}
