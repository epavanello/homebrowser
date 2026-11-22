<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const agentViewPanelVariants = tv({
		slots: {
			root: 'flex min-h-0 min-w-0 flex-col gap-2 rounded-lg border bg-card p-2 text-card-foreground',
			head: 'flex items-center gap-1',
			tabs: 'inline-flex rounded-md border bg-muted/50 p-0.5 text-xs',
			tab: 'rounded-sm px-2 py-1 font-medium text-muted-foreground transition-colors hover:text-foreground aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-xs',
			meta: 'flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums',
			reading: 'flex flex-wrap items-center gap-1',
			note: 'rounded-md px-2 py-1 text-xs',
			text: '',
			section: 'text-[11px] font-medium tracking-wide text-muted-foreground uppercase'
		},
		variants: {
			/** Beside the browser on wide screens: as tall as the screen, the text scrolls */
			layout: {
				below: { text: 'max-h-[60svh]' },
				beside: {
					root: 'lg:max-h-[calc(100svh-13rem)]',
					text: 'max-h-[60svh] lg:max-h-none lg:flex-1'
				}
			},
			tone: {
				info: { note: 'bg-muted text-muted-foreground' },
				error: { note: 'bg-destructive/10 text-destructive' }
			}
		},
		defaultVariants: { layout: 'beside', tone: 'info' }
	});
</script>

<script lang="ts">
	import Crosshair from '@lucide/svelte/icons/crosshair';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import Search from '@lucide/svelte/icons/search';
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import X from '@lucide/svelte/icons/x';
	import CopyButton from '#lib/components/app/copy-button.svelte';
	import RelativeTime from '#lib/components/app/relative-time.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Toggle } from '#lib/components/ui/toggle/index.js';
	import { formatNumber } from '#lib/core/format.ts';
	import { viewStats } from '#lib/live/agent-view.ts';
	import type { AgentViewSession } from '#lib/live/agent-view.svelte.ts';
	import AgentViewHistory from './agent-view-history.svelte';
	import AgentViewRefAction from './agent-view-ref-action.svelte';
	import AgentViewText from './agent-view-text.svelte';

	/**
	 * The agent view: the page view the agent gets for the live view's tab (now, or the last one
	 * the daemon sent it), in its exact text, with what it costs; its refs act through the
	 * agent's own path. A debugging aid: closed unless the owner opens it.
	 */
	type Props = {
		session: AgentViewSession;
		/** `update`: the daemon predates the agent view */
		status: 'ready' | 'update';
		online: boolean;
		canApprove: boolean;
		approveUrl: (id: string) => string;
		decide: (id: string, decision: 'approve' | 'reject') => void;
		close: () => void;
		layout?: 'below' | 'beside';
	};

	let { session, status, online, canApprove, approveUrl, decide, close, layout }: Props = $props();

	let query = $state('');

	const styles = $derived(agentViewPanelVariants({ layout }));
	const shown = $derived(session.shown);
	const stats = $derived(shown ? viewStats(shown.page, shown.text) : null);

	function find(event: SubmitEvent) {
		event.preventDefault();
		void session.find(query);
	}

	function clearFind() {
		query = '';
		void session.reload();
	}
</script>

<section class={styles.root()} data-slot="agent-view-panel" aria-label="Agent view">
	<header class={styles.head()}>
		<div class={styles.tabs()} role="tablist" aria-label="Which view">
			<button
				type="button"
				role="tab"
				class={styles.tab()}
				aria-selected={session.tab === 'now'}
				onclick={() => session.setTab('now')}>Now</button
			>
			<button
				type="button"
				role="tab"
				class={styles.tab()}
				aria-selected={session.tab === 'last'}
				onclick={() => session.setTab('last')}>Last sent to agent</button
			>
		</div>
		<div class="ml-auto flex items-center gap-0.5">
			<Toggle
				size="sm"
				class="h-7 min-w-7 px-1.5"
				aria-label="Inspect: tap the live view to find an element's line"
				title="Inspect: tap the live view to find an element's line"
				pressed={session.inspecting}
				onPressedChange={(pressed) => session.setInspecting(pressed)}
				disabled={status !== 'ready'}
			>
				<Crosshair />
			</Toggle>
			<Button
				variant="ghost"
				size="icon-xs"
				icon={RefreshCw}
				aria-label="Refresh"
				loading={session.loading}
				disabled={status !== 'ready'}
				onclick={() => session.reload()}
			/>
			{#if shown}<CopyButton value={shown.text} label="Copy the view" />{/if}
			<Button
				variant="ghost"
				size="icon-xs"
				icon={X}
				aria-label="Close the agent view"
				onclick={close}
			/>
		</div>
	</header>

	{#if status === 'update'}
		<p class={styles.note({ tone: 'error' })}>
			The daemon on this machine is too old for the agent view: update it (git pull, pnpm install,
			then pnpm daemon:install).
		</p>
	{:else if !online}
		<p class={styles.note()}>The machine is offline.</p>
	{:else}
		{#if stats && shown}
			<div class={styles.meta()}>
				<span>{formatNumber(stats.chars)} chars</span>
				<span title="An estimate: characters / 4">~{formatNumber(stats.tokens)} tokens (est.)</span>
				<span>chunk {stats.chunk}</span>
				{#if stats.more}<span>{stats.more}</span>{/if}
				{#if session.tab === 'last' && session.last?.at}
					<span>sent <RelativeTime value={session.last.at} /></span>
				{/if}
			</div>
		{/if}

		{#if session.tab === 'now'}
			<div class={styles.reading()}>
				<Button
					variant="outline"
					size="xs"
					icon={ArrowDown}
					disabled={!shown?.page.more || !!shown?.page.find}
					onclick={() => session.next()}>Next chunk</Button
				>
				<form class="flex min-w-40 flex-1 items-center gap-1" onsubmit={find}>
					<Input
						bind:value={query}
						class="h-6 flex-1 px-2 text-xs"
						placeholder="Find in the whole page"
						aria-label="Find in the whole page"
						autocomplete="off"
						spellcheck={false}
					/>
					<Button type="submit" variant="outline" size="icon-xs" icon={Search} aria-label="Find" />
					{#if shown?.page.find}
						<Button variant="ghost" size="xs" onclick={clearFind}>Back to the view</Button>
					{/if}
				</form>
			</div>
		{/if}

		{#if session.error}
			<p class={styles.note({ tone: 'error' })}>{session.error.code}: {session.error.message}</p>
		{/if}
		{#if session.inspectNote}
			<p class={styles.note()}>{session.inspectNote}</p>
		{:else if session.inspecting}
			<p class={styles.note()}>Tap the live view: the element's line is marked here.</p>
		{/if}

		{#if shown}
			<AgentViewText
				class={styles.text()}
				lines={shown.lines}
				selected={session.selected}
				hover={(ref) => session.hover(ref)}
				pick={(ref) => session.select(session.selected === ref ? null : ref)}
			>
				{#snippet actions(ref, target)}
					<AgentViewRefAction
						{ref}
						{target}
						act={(action) => session.act(action)}
						reveal={() => session.select(ref, true)}
						close={() => session.select(null)}
					/>
				{/snippet}
			</AgentViewText>
		{:else if session.tab === 'last' && session.last}
			<p class={styles.note()}>The agent has not been sent a view of this tab yet.</p>
		{:else}
			<p class={styles.note()}>{session.loading ? 'Reading the page…' : 'No view yet.'}</p>
		{/if}

		{#if session.history.length}
			<h3 class={styles.section()}>Your actions through the agent view</h3>
			<AgentViewHistory entries={session.history} {canApprove} {approveUrl} {decide} />
		{/if}
	{/if}
</section>
