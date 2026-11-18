<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const viewBlockVariants = tv({
		slots: {
			// empty: a row of badges with nothing to show takes no room
			stack: 'flex min-w-0 flex-col gap-3 empty:hidden',
			row: 'flex min-w-0 flex-wrap items-center gap-2 empty:hidden',
			list: 'flex min-w-0 flex-col gap-3',
			entry:
				'min-w-0 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2 motion-safe:duration-500 motion-safe:fill-mode-both',
			empty:
				'flex flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground',
			card: 'group/card relative flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground shadow-xs transition-[box-shadow,border-color] duration-300 ease-out hover:border-foreground/15 hover:shadow-md hover:shadow-foreground/5',
			inset:
				'relative flex min-w-0 flex-col gap-2.5 rounded-lg border border-l-[3px] border-l-primary/40 bg-muted/40 p-3 text-card-foreground transition-colors duration-300 hover:border-l-primary hover:bg-muted/70',
			header: 'flex min-w-0 items-start gap-3',
			author:
				'-m-1 flex min-w-0 flex-1 items-center gap-3 rounded-lg p-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
			avatar:
				'size-10 shrink-0 rounded-full bg-muted object-cover shadow-sm ring-2 ring-background outline outline-border/70 transition-[outline-color] duration-200 group-hover/author:outline-primary/60',
			initial:
				'grid size-10 shrink-0 place-items-center rounded-full bg-linear-to-br from-primary/80 to-primary/40 text-sm font-semibold text-primary-foreground shadow-sm ring-2 ring-background',
			headerText: 'flex min-w-0 flex-1 flex-col leading-tight',
			title: 'truncate text-sm font-semibold transition-colors group-hover/author:text-primary',
			subtitle: 'truncate text-xs text-muted-foreground',
			time: 'flex shrink-0 items-center gap-1 pt-0.5 text-xs text-muted-foreground tabular-nums',
			open: 'group/open -mt-0.5 -mr-1.5 flex shrink-0 items-center gap-1 rounded-full py-1 pr-1.5 pl-2 text-xs text-muted-foreground tabular-nums transition-colors outline-none hover:bg-primary/10 hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50',
			openIcon:
				'size-3.5 transition-transform duration-200 group-hover/open:translate-x-0.5 group-hover/open:-translate-y-0.5',
			stats: 'flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground',
			stat: 'inline-flex items-center gap-1.5',
			statIcon: 'size-3.5 opacity-80',
			statValue: 'font-semibold text-foreground tabular-nums',
			fields:
				'grid grid-cols-[auto_minmax(0,1fr)] overflow-hidden rounded-lg border text-sm [&>*]:border-b [&>*:nth-last-child(-n+2)]:border-b-0',
			fieldLabel: 'bg-muted/40 px-3 py-2 text-xs font-medium tracking-wide text-muted-foreground',
			fieldValue: 'min-w-0 px-3 py-2 [overflow-wrap:anywhere]',
			tableWrap: 'overflow-x-auto rounded-lg border',
			table: 'w-full text-left text-sm',
			th: 'bg-muted/50 px-3 py-2 text-xs font-medium tracking-wide text-muted-foreground',
			tr: 'border-t transition-colors hover:bg-muted/40',
			td: 'px-3 py-2 align-top',
			badge:
				'inline-flex h-6 w-fit items-center rounded-full bg-primary/10 px-2.5 text-xs font-medium text-primary ring-1 ring-primary/20',
			link: 'group/link inline-flex w-fit items-center gap-1 rounded-sm text-sm font-medium text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50',
			linkIcon:
				'size-3.5 transition-transform duration-200 group-hover/link:translate-x-0.5 group-hover/link:-translate-y-0.5',
			unknown: 'text-xs text-muted-foreground'
		}
	});
</script>

<script lang="ts">
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Banknote from '@lucide/svelte/icons/banknote';
	import Bookmark from '@lucide/svelte/icons/bookmark';
	import Clock from '@lucide/svelte/icons/clock';
	import Download from '@lucide/svelte/icons/download';
	import Eye from '@lucide/svelte/icons/eye';
	import Heart from '@lucide/svelte/icons/heart';
	import Inbox from '@lucide/svelte/icons/inbox';
	import MessageCircle from '@lucide/svelte/icons/message-circle';
	import Quote from '@lucide/svelte/icons/quote';
	import Repeat2 from '@lucide/svelte/icons/repeat-2';
	import Share2 from '@lucide/svelte/icons/share-2';
	import Star from '@lucide/svelte/icons/star';
	import Tag from '@lucide/svelte/icons/tag';
	import TrendingUp from '@lucide/svelte/icons/trending-up';
	import User from '@lucide/svelte/icons/user';
	import { readPath, readText, type Block, type StatIcon } from '#lib/plugin-view/spec.ts';
	import ViewImages, { type MediaEntry } from './view-images.svelte';
	import ViewText from './view-text.svelte';
	import ViewThread from './view-thread.svelte';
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

	const ICONS: Record<StatIcon, typeof Heart> = {
		heart: Heart,
		message: MessageCircle,
		repeat: Repeat2,
		eye: Eye,
		bookmark: Bookmark,
		star: Star,
		quote: Quote,
		share: Share2,
		clock: Clock,
		user: User,
		tag: Tag,
		trend: TrendingUp,
		download: Download,
		price: Banknote
	};

	const text = (raw: string | undefined) => (raw ? readText(data, raw) : '');
	const isWebLink = (url: string) => /^https?:\/\//i.test(url);
	const list = (path: string) => {
		const found = readPath(data, path);
		return Array.isArray(found) ? found.slice(0, MAX_ITEMS) : [];
	};
	/** The media of an Images block: a path to URLs, or a list of items read one by one */
	const mediaList = (block: Extract<Block, { type: 'Images' }>): MediaEntry[] => {
		if (!block.items) return imageList(block.src).map((url) => ({ url, video: false }));
		const found = readPath(data, block.items);
		if (!Array.isArray(found)) return [];
		return found.flatMap((item) => {
			const url = readPath(item, block.src);
			if (typeof url !== 'string' || !(url in images)) return [];
			const link = block.link ? readText(item, block.link) : '';
			const video = block.video ? readPath(item, block.video) === true : false;
			return [{ url, video, link: isWebLink(link) ? link : undefined }];
		});
	};
	const badges = (raw: string) => {
		const found = raw.startsWith('$') ? readPath(data, raw) : undefined;
		const all = Array.isArray(found) ? found : [text(raw)];
		return all
			.filter((item) => typeof item === 'string' || typeof item === 'number')
			.map(String)
			.filter(Boolean);
	};
	const imageList = (path: string) => {
		const found = readPath(data, path);
		const urls = Array.isArray(found) ? found : [found];
		return urls.filter((url): url is string => typeof url === 'string' && url in images);
	};
	const number = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
	const stat = (raw: string) => {
		const shown = text(raw);
		return shown !== '' && Number.isFinite(Number(shown)) ? number.format(Number(shown)) : shown;
	};

	/** A timestamp as a feed shows it: "now", "5m", "3h", "2d", then the date; full on hover */
	const when = (raw: string | undefined) => {
		const shown = text(raw);
		const date = /^\d{4}-\d{2}-\d{2}/.test(shown) ? new Date(shown) : null;
		if (!date || Number.isNaN(date.getTime())) return { short: shown, full: shown };
		const full = date.toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });
		const minutes = Math.round((Date.now() - date.getTime()) / 60_000);
		if (minutes < 0) return { short: full, full };
		if (minutes < 1) return { short: 'now', full };
		if (minutes < 60) return { short: `${minutes}m`, full };
		if (minutes < 60 * 24) return { short: `${Math.floor(minutes / 60)}h`, full };
		if (minutes < 60 * 24 * 7) return { short: `${Math.floor(minutes / 1440)}d`, full };
		const sameYear = date.getFullYear() === new Date().getFullYear();
		const short = date.toLocaleDateString('en', {
			month: 'short',
			day: 'numeric',
			...(sameYear ? {} : { year: 'numeric' })
		});
		return { short, full };
	};
	const follow = (event: MouseEvent, url: string) => {
		event.preventDefault();
		if (isWebLink(url)) openLink(url);
	};
</script>

{#if block.type === 'Stack'}
	<div
		class={block.direction === 'row' ? styles.row() : styles.stack()}
		data-slot="view-{block.direction ?? 'column'}"
	>
		{#each block.children as child, index (index)}
			<Self block={child} {data} {images} {openLink} />
		{/each}
	</div>
{:else if block.type === 'List'}
	{@const items = list(block.items)}
	{#if items.length === 0}
		<p class={styles.empty()}>
			<Inbox class="size-5 opacity-60" />
			{block.empty ?? 'Nothing to show.'}
		</p>
	{:else if block.children}
		<ViewThread {block} {items} {images} {openLink} />
	{:else}
		<div class={styles.list()}>
			{#each items as item, index (index)}
				<div class={styles.entry()} style:animation-delay="{Math.min(index, 8) * 60}ms">
					<Self block={block.item} data={item} {images} {openLink} />
				</div>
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
	{@const profile = text(block.profile)}
	{@const title = text(block.title)}
	{@const time = block.time ? when(block.time) : null}
	<header class={styles.header()}>
		{#snippet who()}
			{#if avatar}
				<img class={styles.avatar()} src={images[avatar]} alt="" loading="lazy" />
			{:else if block.image}
				<span class={styles.initial()} aria-hidden="true"
					>{title.trim().charAt(0).toUpperCase()}</span
				>
			{/if}
			<span class={styles.headerText()}>
				<span class={styles.title()}>{title}</span>
				{#if block.subtitle}<span class={styles.subtitle()}>{text(block.subtitle)}</span>{/if}
			</span>
		{/snippet}
		{#if profile && isWebLink(profile)}
			<a
				class="group/author {styles.author()}"
				href={profile}
				title="Open profile"
				onclick={(event) => follow(event, profile)}>{@render who()}</a
			>
		{:else}
			<div class={styles.author()}>{@render who()}</div>
		{/if}
		{#if href && isWebLink(href)}
			<a
				class={styles.open()}
				{href}
				title={time ? `${time.full} · open` : 'Open'}
				aria-label="Open"
				onclick={(event) => follow(event, href)}
			>
				{#if time}<time>{time.short}</time>{/if}
				<ArrowUpRight class={styles.openIcon()} />
			</a>
		{:else if time}
			<time class={styles.time()} title={time.full}>{time.short}</time>
		{/if}
	</header>
{:else if block.type === 'Text'}
	{@const shown = text(block.value)}
	{#if shown}<ViewText value={shown} tone={block.tone} {openLink} />{/if}
{:else if block.type === 'Images'}
	{@const entries = mediaList(block).slice(0, 20)}
	{#if entries.length > 0}<ViewImages {entries} {images} size={block.size} {openLink} />{/if}
{:else if block.type === 'Stats'}
	<div class={styles.stats()}>
		{#each block.items as item (item.label)}
			{@const Icon = item.icon ? ICONS[item.icon] : null}
			<span class={styles.stat()} title={item.label}>
				{#if Icon}<Icon class={styles.statIcon()} aria-hidden="true" />{/if}
				<span class={styles.statValue()}>{stat(item.value) || '—'}</span>
				<span class={Icon ? 'sr-only' : ''}>{item.label}</span>
			</span>
		{/each}
	</div>
{:else if block.type === 'Fields'}
	<dl class={styles.fields()}>
		{#each block.items as item (item.label)}
			<dt class={styles.fieldLabel()}>{item.label}</dt>
			<dd class={styles.fieldValue()}>{text(item.value) || '—'}</dd>
		{/each}
	</dl>
{:else if block.type === 'Table'}
	<div class={styles.tableWrap()}>
		<table class={styles.table()}>
			<thead>
				<tr>
					{#each block.columns as column (column.label)}<th class={styles.th()}>{column.label}</th
						>{/each}
				</tr>
			</thead>
			<tbody>
				{#each list(block.rows) as row, index (index)}
					<tr class={styles.tr()}>
						{#each block.columns as column (column.label)}
							<td class={styles.td()}>{readText(row, column.value)}</td>
						{/each}
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{:else if block.type === 'Badge'}
	{#each badges(block.value) as shown, index (index)}<span class={styles.badge()}>{shown}</span
		>{/each}
{:else if block.type === 'Link'}
	{@const href = text(block.href)}
	{#if href && isWebLink(href)}
		<a class={styles.link()} {href} onclick={(event) => follow(event, href)}
			>{text(block.label) || href}<ArrowUpRight class={styles.linkIcon()} /></a
		>
	{/if}
{:else}
	<!-- A block from a newer view than this panel knows: say so instead of hiding it -->
	<p class={styles.unknown()}>
		[{(block as { type: string }).type}: not supported by this panel, reload the connector]
	</p>
{/if}
