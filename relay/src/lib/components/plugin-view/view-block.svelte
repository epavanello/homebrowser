<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const viewBlockVariants = tv({
		slots: {
			stack: 'flex min-w-0 flex-col gap-3',
			row: 'flex min-w-0 flex-wrap items-center gap-2',
			list: 'flex min-w-0 flex-col gap-3',
			empty: 'text-sm text-muted-foreground',
			card: 'flex min-w-0 flex-col gap-2.5 rounded-lg border bg-card p-3 text-card-foreground',
			inset: 'flex min-w-0 flex-col gap-2 rounded-md border bg-muted/40 p-2.5 text-card-foreground',
			header: 'flex min-w-0 items-center gap-2.5',
			avatar: 'size-9 shrink-0 rounded-full bg-muted object-cover',
			headerText: 'flex min-w-0 flex-1 flex-col',
			title: 'truncate text-sm font-semibold',
			subtitle: 'truncate text-xs text-muted-foreground',
			time: 'shrink-0 text-xs text-muted-foreground',
			strip:
				'-mx-0.5 flex snap-x snap-mandatory gap-1.5 overflow-x-auto px-0.5 pb-1 [scrollbar-width:thin]',
			stats: 'flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground',
			statValue: 'font-medium text-foreground tabular-nums',
			fields: 'grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm',
			fieldLabel: 'text-muted-foreground',
			table: 'w-full text-left text-sm',
			th: 'border-b px-2 py-1.5 text-xs font-medium text-muted-foreground',
			td: 'border-b px-2 py-1.5 align-top',
			badge:
				'inline-flex h-5 w-fit items-center rounded-sm bg-muted px-1.5 text-xs font-medium text-muted-foreground',
			link: 'text-sm text-primary underline-offset-2 hover:underline'
		}
	});

	const textVariants = tv({
		base: 'text-sm break-words whitespace-pre-line',
		variants: {
			tone: { default: '', muted: 'text-muted-foreground', strong: 'font-semibold' }
		},
		defaultVariants: { tone: 'default' }
	});

	/** One image: its height capped, its width following; several: a strip that scrolls sideways */
	const imageVariants = tv({
		base: 'block shrink-0 snap-start rounded-md border bg-muted object-cover',
		variants: {
			size: { sm: 'max-h-32', md: 'max-h-60', lg: 'max-h-96' },
			many: { true: 'aspect-[4/3] w-auto', false: 'w-auto max-w-full' }
		},
		compoundVariants: [
			{ many: true, size: 'sm', class: 'h-32' },
			{ many: true, size: 'md', class: 'h-48' },
			{ many: true, size: 'lg', class: 'h-72' }
		],
		defaultVariants: { size: 'md', many: false }
	});

	export { imageVariants, textVariants };
</script>

<script lang="ts">
	import { readPath, readText, type Block } from '#lib/plugin-view/spec.ts';
	import Self from './view-block.svelte';

	/**
	 * One block of a plugin view, bound to `data` (the current scope: the result, or one element
	 * of a List). Images are shown only when the relay signed them (`images`).
	 */
	type Props = {
		block: Block;
		data: unknown;
		images: Record<string, string>;
		openLink: (url: string) => void;
	};

	let { block, data, images, openLink }: Props = $props();

	const styles = viewBlockVariants();
	const MAX_ITEMS = 200;

	const text = (raw: string | undefined) => (raw ? readText(data, raw) : '');
	const isWebLink = (url: string) => /^https?:\/\//i.test(url);
	const list = (path: string) => {
		const found = readPath(data, path);
		return Array.isArray(found) ? found.slice(0, MAX_ITEMS) : [];
	};
	const imageList = (path: string) => {
		const found = readPath(data, path);
		const urls = Array.isArray(found) ? found : [found];
		return urls.filter((url): url is string => typeof url === 'string' && url in images);
	};
	const number = new Intl.NumberFormat(undefined, {
		notation: 'compact',
		maximumFractionDigits: 1
	});
	const stat = (raw: string) => {
		const shown = text(raw);
		return shown !== '' && Number.isFinite(Number(shown)) ? number.format(Number(shown)) : shown;
	};
	const when = (raw: string | undefined) => {
		const shown = text(raw);
		const date = /^\d{4}-\d{2}-\d{2}/.test(shown) ? new Date(shown) : null;
		return date && !Number.isNaN(date.getTime())
			? date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
			: shown;
	};
	const follow = (event: MouseEvent, url: string) => {
		event.preventDefault();
		if (isWebLink(url)) openLink(url);
	};
</script>

{#if block.type === 'Stack'}
	<div class={block.direction === 'row' ? styles.row() : styles.stack()}>
		{#each block.children as child, index (index)}
			<Self block={child} {data} {images} {openLink} />
		{/each}
	</div>
{:else if block.type === 'List'}
	{@const items = list(block.items)}
	{#if items.length === 0}
		<p class={styles.empty()}>{block.empty ?? 'Nothing to show.'}</p>
	{:else}
		<div class={styles.list()}>
			{#each items as item, index (index)}
				<Self block={block.item} data={item} {images} {openLink} />
			{/each}
		</div>
	{/if}
{:else if block.type === 'With'}
	{@const inner = readPath(data, block.value)}
	{#if inner !== null && inner !== undefined && typeof inner === 'object'}
		<Self block={block.child} data={inner} {images} {openLink} />
	{/if}
{:else if block.type === 'Card'}
	<article class={block.variant === 'inset' ? styles.inset() : styles.card()}>
		{#each block.children as child, index (index)}
			<Self block={child} {data} {images} {openLink} />
		{/each}
	</article>
{:else if block.type === 'Header'}
	{@const avatar = block.image ? imageList(block.image)[0] : undefined}
	{@const href = text(block.link)}
	<header class={styles.header()}>
		{#if avatar}<img class={styles.avatar()} src={images[avatar]} alt="" loading="lazy" />{/if}
		<div class={styles.headerText()}>
			{#if href && isWebLink(href)}
				<a class={styles.title()} {href} onclick={(event) => follow(event, href)}
					>{text(block.title)}</a
				>
			{:else}
				<span class={styles.title()}>{text(block.title)}</span>
			{/if}
			{#if block.subtitle}<span class={styles.subtitle()}>{text(block.subtitle)}</span>{/if}
		</div>
		{#if block.time}<time class={styles.time()}>{when(block.time)}</time>{/if}
	</header>
{:else if block.type === 'Text'}
	{@const shown = text(block.value)}
	{#if shown}<p class={textVariants({ tone: block.tone })}>{shown}</p>{/if}
{:else if block.type === 'Images'}
	{@const urls = imageList(block.src).slice(0, 20)}
	{#if urls.length === 1}
		<img class={imageVariants({ size: block.size })} src={images[urls[0]!]} alt="" loading="lazy" />
	{:else if urls.length > 1}
		<div class={styles.strip()} role="group" aria-label="{urls.length} images">
			{#each urls as url (url)}
				<img
					class={imageVariants({ size: block.size, many: true })}
					src={images[url]}
					alt=""
					loading="lazy"
				/>
			{/each}
		</div>
	{/if}
{:else if block.type === 'Stats'}
	<div class={styles.stats()}>
		{#each block.items as item (item.label)}
			<span><span class={styles.statValue()}>{stat(item.value) || '—'}</span> {item.label}</span>
		{/each}
	</div>
{:else if block.type === 'Fields'}
	<dl class={styles.fields()}>
		{#each block.items as item (item.label)}
			<dt class={styles.fieldLabel()}>{item.label}</dt>
			<dd class="min-w-0 break-words">{text(item.value) || '—'}</dd>
		{/each}
	</dl>
{:else if block.type === 'Table'}
	<div class="overflow-x-auto">
		<table class={styles.table()}>
			<thead>
				<tr>
					{#each block.columns as column (column.label)}<th class={styles.th()}>{column.label}</th
						>{/each}
				</tr>
			</thead>
			<tbody>
				{#each list(block.rows) as row, index (index)}
					<tr>
						{#each block.columns as column (column.label)}
							<td class={styles.td()}>{readText(row, column.value)}</td>
						{/each}
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{:else if block.type === 'Badge'}
	{@const shown = text(block.value)}
	{#if shown}<span class={styles.badge()}>{shown}</span>{/if}
{:else if block.type === 'Link'}
	{@const href = text(block.href)}
	{#if href && isWebLink(href)}
		<a class={styles.link()} {href} onclick={(event) => follow(event, href)}
			>{text(block.label) || href}</a
		>
	{/if}
{:else}
	<!-- A block from a newer view than this panel knows: say so instead of hiding it -->
	<p class="text-xs text-muted-foreground">
		[{(block as { type: string }).type}: not supported by this panel, reload the connector]
	</p>
{/if}
