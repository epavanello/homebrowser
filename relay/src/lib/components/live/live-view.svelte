<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	export const liveViewVariants = tv({
		slots: {
			root: 'flex w-full flex-col gap-3',
			toolbar: 'flex items-center gap-1',
			screen: 'relative w-full overflow-hidden rounded-lg border bg-muted',
			canvas:
				'block size-full touch-none object-contain outline-none focus-visible:ring-2 focus-visible:ring-ring'
		},
		variants: {
			/** `page`: the relay's live page, fills the viewport. `panel`: inside the chat (MCP App). */
			variant: {
				page: { screen: 'max-h-[calc(100svh-11rem)]' },
				panel: { root: 'gap-2 p-2', screen: 'max-h-[75vh]' }
			}
		},
		defaultVariants: { variant: 'page' }
	});

	export type LiveViewVariant = VariantProps<typeof liveViewVariants>['variant'];
</script>

<script lang="ts">
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import Keyboard from '@lucide/svelte/icons/keyboard';
	import Plus from '@lucide/svelte/icons/plus';
	import RotateCw from '@lucide/svelte/icons/rotate-cw';
	import X from '@lucide/svelte/icons/x';
	import { onMount } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { LiveClient, type ConnectionStatus } from '#lib/live/client.ts';
	import { attachInput, attachSoftKeyboard } from '#lib/live/input.ts';
	import type { LiveNotice, LiveState } from '#lib/live/types.ts';
	import type { FieldBox } from 'protocol';
	import ApprovalCard from './approval-card.svelte';
	import HandoffBanner from './handoff-banner.svelte';

	type Props = {
		/** A fresh single-use socket URL for every (re)connection */
		getSocketUrl: () => Promise<string>;
		/** The relay origin, for links out of the chat panel */
		siteUrl: string;
		variant?: LiveViewVariant;
	};

	let { getSocketUrl, siteUrl, variant }: Props = $props();

	const styles = $derived(liveViewVariants({ variant }));

	let canvas = $state<HTMLCanvasElement | null>(null);
	let softKeyboard = $state<HTMLTextAreaElement | null>(null);
	let status = $state<ConnectionStatus>('connecting');
	let live = $state<LiveState | null>(null);
	let frame = $state<{ width: number; height: number } | null>(null);
	let notice = $state<LiveNotice | null>(null);
	/** Text fields on the current frame (0..1): a tap on one opens the device keyboard */
	let fields: FieldBox[] = [];
	let address = $state('');
	let editingAddress = $state(false);
	let client: LiveClient | null = null;
	let noticeTimer: ReturnType<typeof setTimeout> | undefined;

	const activeTab = $derived(live?.browser?.tabs.find((tab) => tab.active) ?? null);
	const tabs = $derived(live?.browser?.tabs ?? []);
	const online = $derived(live?.daemon.online ?? false);
	/** Socket open and first state received: before that, everything is "connecting" */
	const ready = $derived(status === 'open' && live !== null);
	const aspect = $derived(
		frame ? `aspect-ratio:${frame.width}/${frame.height}` : 'aspect-ratio:16/10'
	);

	$effect(() => {
		if (!editingAddress) address = activeTab?.url === 'about:blank' ? '' : (activeTab?.url ?? '');
	});

	function showNotice(next: LiveNotice) {
		notice = next;
		clearTimeout(noticeTimer);
		noticeTimer = setTimeout(() => (notice = null), 5000);
	}

	onMount(() => {
		client = new LiveClient(getSocketUrl, {
			onStatus: (next) => (status = next),
			onState: (next) => (live = next),
			onNotice: showNotice,
			onFields: (next) => (fields = next),
			onFrame: ({ bitmap, header }) => {
				frame = { width: header.width, height: header.height };
				if (!canvas) return bitmap.close();
				if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
					canvas.width = bitmap.width;
					canvas.height = bitmap.height;
				}
				canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
				bitmap.close();
			}
		});
		return () => client?.dispose();
	});

	const send = (input: Parameters<LiveClient['input']>[0]) => client?.input(input);

	function inputAttachment(element: HTMLCanvasElement) {
		return attachInput(element, send, () => frame, undefined, onTap);
	}

	/**
	 * Phones open their keyboard only when a real text field gets the focus during the tap
	 * itself: a tap on a remote text field focuses the hidden field (keyboard opens, what is
	 * typed goes to the page); a tap anywhere else closes it.
	 */
	function onTap(at: { x: number; y: number }) {
		const slack = 0.01;
		const onField = fields.some(
			(box) =>
				at.x >= box.x - slack &&
				at.x <= box.x + box.width + slack &&
				at.y >= box.y - slack &&
				at.y <= box.y + box.height + slack
		);
		if (onField) softKeyboard?.focus({ preventScroll: true });
		else softKeyboard?.blur();
	}

	function keyboardAttachment(element: HTMLTextAreaElement) {
		return attachSoftKeyboard(element, send);
	}

	function go(event: SubmitEvent) {
		event.preventDefault();
		const value = address.trim();
		if (!value) return;
		send({ type: 'go', url: /^https?:\/\//i.test(value) ? value : `https://${value}` });
		editingAddress = false;
		canvas?.focus();
	}

	const decide = (id: string, decision: 'approve' | 'reject') =>
		client?.send({ type: 'approval', id, decision });
	const answer = (id: string, action: 'done' | 'cancel', note: string) =>
		client?.send({ type: 'handoff', id, action, note: note.trim() || undefined });
</script>

<div class={styles.root()} data-slot="live-view">
	{#if live?.handoff}
		<HandoffBanner handoff={live.handoff} {answer} />
	{/if}
	{#each live?.approvals ?? [] as approval (approval.id)}
		<ApprovalCard
			{approval}
			canApprove={live?.canApprove ?? false}
			approveUrl="{siteUrl}/approvals/{approval.id}"
			{decide}
		/>
	{/each}

	<div class={styles.toolbar()}>
		<Button
			variant="ghost"
			size="icon-sm"
			aria-label="Back"
			icon={ArrowLeft}
			onclick={() => send({ type: 'nav', action: 'back' })}
		/>
		<Button
			variant="ghost"
			size="icon-sm"
			aria-label="Forward"
			icon={ArrowRight}
			onclick={() => send({ type: 'nav', action: 'forward' })}
		/>
		<Button
			variant="ghost"
			size="icon-sm"
			aria-label="Reload"
			icon={RotateCw}
			onclick={() => send({ type: 'nav', action: 'reload' })}
		/>
		<form class="min-w-0 flex-1" onsubmit={go}>
			<Input
				bind:value={address}
				onfocus={() => (editingAddress = true)}
				onblur={() => (editingAddress = false)}
				class="h-8 font-mono text-xs"
				placeholder="Type a URL and press Enter"
				aria-label="Address"
				inputmode="url"
				autocomplete="off"
				spellcheck={false}
			/>
		</form>
		<Button
			variant="ghost"
			size="icon-sm"
			aria-label="Keyboard"
			icon={Keyboard}
			onclick={() => softKeyboard?.focus()}
		/>
		<span
			class={[
				'mx-1 size-2 shrink-0 rounded-full',
				ready && online ? 'bg-success' : ready ? 'bg-destructive' : 'bg-warning'
			]}
			title={ready
				? online
					? `Connected · ${live?.daemon.browser ?? ''}`
					: 'Home browser offline'
				: 'Connecting…'}
		></span>
	</div>

	{#if tabs.length > 1 || variant !== 'panel'}
		<div class="flex flex-wrap items-center gap-1" role="tablist" aria-label="Tabs">
			{#each tabs as tab (tab.id)}
				<span
					class={[
						'inline-flex max-w-56 items-center gap-1 rounded-md border px-2 py-0.5 text-xs',
						tab.active ? 'border-primary/50 bg-primary/10' : 'bg-background'
					]}
				>
					<button
						type="button"
						role="tab"
						aria-selected={tab.active}
						class="truncate"
						title={tab.url}
						onclick={() => send({ type: 'tab', action: 'select', tabId: tab.id })}
					>
						{tab.title || tab.url || 'New tab'}
					</button>
					<button
						type="button"
						class="text-muted-foreground hover:text-foreground"
						aria-label="Close tab"
						onclick={() => send({ type: 'tab', action: 'close', tabId: tab.id })}
					>
						<X class="size-3" />
					</button>
				</span>
			{/each}
			<Button
				variant="ghost"
				size="icon-xs"
				aria-label="New tab"
				icon={Plus}
				onclick={() => send({ type: 'tab', action: 'new' })}
			/>
		</div>
	{/if}

	<div class={styles.screen()} style={aspect}>
		<canvas
			bind:this={canvas}
			class={styles.canvas()}
			tabindex="0"
			aria-label="Live view of the home browser. Click to interact; keys go to the page."
			{@attach inputAttachment}
		></canvas>
		{#if !ready || !online || !frame}
			<div
				class="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-muted-foreground"
			>
				{!ready
					? 'Connecting to the relay…'
					: !online
						? 'The home browser is offline. Check the daemon on your Raspberry Pi.'
						: 'Waiting for the first frame…'}
			</div>
		{/if}
	</div>

	<textarea
		bind:this={softKeyboard}
		class="pointer-events-none fixed top-0 left-0 size-px text-base opacity-0"
		aria-hidden="true"
		tabindex="-1"
		autocapitalize="off"
		enterkeyhint="go"
		autocomplete="off"
		spellcheck="false"
		{@attach keyboardAttachment}></textarea>

	{#if notice}
		<p
			class={['text-xs', notice.level === 'error' ? 'text-destructive' : 'text-muted-foreground']}
			role="status"
		>
			{notice.message}
		</p>
	{/if}
</div>
