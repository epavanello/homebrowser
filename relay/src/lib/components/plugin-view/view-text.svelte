<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const viewTextVariants = tv({
		slots: {
			root: 'flex min-w-0 flex-col items-start gap-1.5',
			body: 'w-full text-sm leading-relaxed text-pretty [overflow-wrap:anywhere] whitespace-pre-line',
			link: 'rounded-sm font-medium text-primary underline-offset-2 transition-colors outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50',
			toggle:
				'group/toggle inline-flex items-center gap-1 rounded-full px-2 py-0.5 -ml-2 text-xs font-medium text-primary transition-colors outline-none hover:bg-primary/10 focus-visible:ring-3 focus-visible:ring-ring/50',
			chevron: 'size-3.5 transition-transform duration-300'
		},
		variants: {
			tone: {
				default: {},
				muted: { body: 'text-muted-foreground' },
				strong: { body: 'font-semibold' }
			},
			clamped: { true: { body: 'line-clamp-6' }, false: {} },
			faded: {
				true: { body: '[mask-image:linear-gradient(to_bottom,black_65%,transparent)]' },
				false: {}
			},
			expanded: { true: { chevron: 'rotate-180' }, false: {} }
		},
		defaultVariants: { tone: 'default', clamped: true, faded: false, expanded: false }
	});

	const URL_PATTERN = /https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'’”]/gi;

	/** Text split into plain runs and web links, so long URLs read as `host/path…` */
	export function linkify(text: string): ({ text: string } | { href: string; label: string })[] {
		const parts: ({ text: string } | { href: string; label: string })[] = [];
		let last = 0;
		for (const match of text.matchAll(URL_PATTERN)) {
			if (match.index > last) parts.push({ text: text.slice(last, match.index) });
			const href = match[0];
			const bare = href.replace(/^https?:\/\/(www\.)?/i, '');
			parts.push({ href, label: bare.length > 42 ? `${bare.slice(0, 40)}…` : bare });
			last = match.index + href.length;
		}
		if (last < text.length) parts.push({ text: text.slice(last) });
		return parts;
	}
</script>

<script lang="ts">
	import ChevronDown from '@lucide/svelte/icons/chevron-down';

	/**
	 * A Text block: links shortened and clickable, long text cut at six lines with a fade and a
	 * "Show more" toggle (shown only when lines were really hidden, measured, not guessed).
	 */
	type Props = {
		value: string;
		tone?: 'default' | 'muted' | 'strong';
		openLink: (url: string) => void;
	};

	let { value, tone, openLink }: Props = $props();

	let expanded = $state(false);
	let overflowing = $state(false);
	const parts = $derived(linkify(value));
	const styles = $derived(
		viewTextVariants({ tone, clamped: !expanded, faded: !expanded && overflowing, expanded })
	);

	/** While clamped, the toggle appears only when the clamp hid something */
	const measure = (node: HTMLElement) => {
		const check = () => {
			if (!expanded) overflowing = node.scrollHeight > node.clientHeight + 1;
		};
		check();
		const observer = new ResizeObserver(check);
		observer.observe(node);
		return () => observer.disconnect();
	};

	const follow = (event: MouseEvent, href: string) => {
		event.preventDefault();
		openLink(href);
	};
</script>

<div class={styles.root()} data-slot="view-text">
	<p class={styles.body()} {@attach measure}>
		{#each parts as part, index (index)}{#if 'href' in part}<a
					class={styles.link()}
					href={part.href}
					title={part.href}
					onclick={(event) => follow(event, part.href)}>{part.label}</a
				>{:else}{part.text}{/if}{/each}
	</p>
	{#if overflowing}
		<button
			type="button"
			class={styles.toggle()}
			aria-expanded={expanded}
			onclick={() => (expanded = !expanded)}
		>
			{expanded ? 'Show less' : 'Show more'}
			<ChevronDown class={styles.chevron()} />
		</button>
	{/if}
</div>
