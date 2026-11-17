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
			},
			/** Full screen: only the browser, edge to edge (also where the Fullscreen API is missing, iPhone) */
			full: {
				true: {
					root: 'fixed inset-0 z-50 h-dvh gap-1 bg-background p-1 pt-[max(0.25rem,env(safe-area-inset-top))] pb-[max(0.25rem,env(safe-area-inset-bottom))]',
					screen: 'max-h-none min-h-0 flex-1 rounded-none border-0'
				}
			}
		},
		compoundVariants: [{ variant: 'panel', full: true, class: { root: 'p-1' } }],
		defaultVariants: { variant: 'page', full: false }
	});

	export type LiveViewVariant = VariantProps<typeof liveViewVariants>['variant'];
</script>

<script lang="ts">
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import Fullscreen from '@lucide/svelte/icons/fullscreen';
	import Keyboard from '@lucide/svelte/icons/keyboard';
	import Minimize2 from '@lucide/svelte/icons/minimize-2';
	import Smartphone from '@lucide/svelte/icons/smartphone';
	import ZoomOut from '@lucide/svelte/icons/zoom-out';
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
		/**
		 * Asks the host for full screen (the chat panel: MCP Apps display mode). Resolves to
		 * whether it is now full screen; without it the view uses the Fullscreen API or fills the
		 * window.
		 */
		hostFullscreen?: (on: boolean) => Promise<boolean>;
	};

	let { getSocketUrl, siteUrl, variant, hostFullscreen }: Props = $props();

	let full = $state(false);
	const styles = $derived(liveViewVariants({ variant, full }));

	let root = $state<HTMLDivElement | null>(null);
	let screen = $state<HTMLDivElement | null>(null);
	/** Local zoom of the view (pinch, Ctrl+wheel): never reaches the page */
	let zoom = $state({ scale: 1, x: 0, y: 0 });
	/** The page laid out for this screen (portrait on a phone) instead of the browser window */
	let fitted = $state(false);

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
		full ? '' : frame ? `aspect-ratio:${frame.width}/${frame.height}` : 'aspect-ratio:16/10'
	);
	const canvasTransform = $derived(
		zoom.scale === 1
			? ''
			: `transform:translate(${zoom.x}px,${zoom.y}px) scale(${zoom.scale});transform-origin:0 0`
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
		return attachInput(element, send, () => frame, undefined, onTap, onZoom);
	}

	/** Zoom around the gesture's centre, pan with it, and never show past the edges */
	function onZoom(gesture: { factor: number; cx: number; cy: number; dx: number; dy: number }) {
		if (!screen) return;
		const rect = screen.getBoundingClientRect();
		const scale = Math.min(5, Math.max(1, zoom.scale * gesture.factor));
		if (scale === 1) {
			zoom = { scale: 1, x: 0, y: 0 };
			return;
		}
		const mx = gesture.cx - rect.left;
		const my = gesture.cy - rect.top;
		const px = (mx - zoom.x) / zoom.scale;
		const py = (my - zoom.y) / zoom.scale;
		const clampX = (x: number) => Math.min(0, Math.max(rect.width - rect.width * scale, x));
		const clampY = (y: number) => Math.min(0, Math.max(rect.height - rect.height * scale, y));
		zoom = {
			scale,
			x: clampX(mx - px * scale + gesture.dx),
			y: clampY(my - py * scale + gesture.dy)
		};
	}

	/** The area the view can use on this device, in CSS px */
	function availableSize() {
		if (!screen) return null;
		const { top } = screen.getBoundingClientRect();
		const width = Math.round(screen.clientWidth);
		const height = Math.round(window.innerHeight - Math.max(0, top) - (full ? 4 : 12));
		return { width, height: Math.max(320, height) };
	}

	/** Checked when it runs: delayed refits must not undo "back to the window size" */
	function sendFit() {
		if (!fitted) return;
		const size = availableSize();
		if (size) send({ type: 'viewport', ...size });
	}

	function toggleFit() {
		fitted = !fitted;
		zoom = { scale: 1, x: 0, y: 0 };
		if (fitted) sendFit();
		else send({ type: 'viewport' });
	}

	async function toggleFull() {
		const next = !full;
		if (hostFullscreen) {
			// The chat host decides; whatever it answers, fill the space it gives us
			full = await hostFullscreen(next).catch(() => next);
		} else {
			full = next;
			if (next) await root?.requestFullscreen?.().catch(() => {});
			else if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
		}
		zoom = { scale: 1, x: 0, y: 0 };
		// The space changed: refit after the layout settles
		if (fitted) setTimeout(sendFit, 250);
	}

	onMount(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const refit = () => {
			if (!fitted) return;
			clearTimeout(timer);
			timer = setTimeout(sendFit, 300);
		};
		// Leaving the browser's full screen (Esc, swipe) leaves ours too
		const onFullscreenChange = () => {
			if (!document.fullscreenElement && full && !hostFullscreen) full = false;
			refit();
		};
		window.addEventListener('resize', refit);
		document.addEventListener('fullscreenchange', onFullscreenChange);
		return () => {
			window.removeEventListener('resize', refit);
			document.removeEventListener('fullscreenchange', onFullscreenChange);
		};
	});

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

<div class={styles.root()} data-slot="live-view" bind:this={root}>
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
		{#if zoom.scale > 1}
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label="Reset zoom"
				title="Reset zoom"
				icon={ZoomOut}
				onclick={() => (zoom = { scale: 1, x: 0, y: 0 })}
			/>
		{/if}
		<Button
			variant={fitted ? 'secondary' : 'ghost'}
			size="icon-sm"
			aria-label={fitted ? 'Back to the browser window size' : 'Fit the page to my screen'}
			aria-pressed={fitted}
			title={fitted ? 'Back to the browser window size' : 'Fit the page to my screen'}
			icon={Smartphone}
			onclick={toggleFit}
		/>
		<Button
			variant="ghost"
			size="icon-sm"
			aria-label={full ? 'Exit full screen' : 'Full screen'}
			title={full ? 'Exit full screen' : 'Full screen'}
			icon={full ? Minimize2 : Fullscreen}
			onclick={toggleFull}
		/>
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

	{#if tabs.length > 1 || (variant !== 'panel' && !full)}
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

	<div class={styles.screen()} style={aspect} bind:this={screen}>
		<canvas
			bind:this={canvas}
			class={styles.canvas()}
			style={canvasTransform}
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
