<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	export const liveViewVariants = tv({
		slots: {
			root: 'flex w-full flex-col gap-2',
			/** The screen, and the agent view beside it on wide screens (below on phones) */
			stage: 'flex min-w-0 flex-col gap-2',
			bar: 'flex flex-wrap items-start gap-2',
			address: 'flex min-w-64 flex-1 items-center gap-1',
			tabs: 'flex flex-wrap items-center gap-1',
			tab: 'inline-flex max-w-56 items-center gap-1 rounded-md border px-2 py-0.5 text-xs',
			// The whole screen area is ours on touch: no page scroll, no browser pinch zoom
			screen: 'relative w-full touch-none overflow-hidden rounded-lg border bg-muted',
			canvas:
				'block size-full touch-none object-contain outline-none focus-visible:ring-2 focus-visible:ring-ring',
			overlay:
				'absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-balance text-muted-foreground',
			/** Where the agent view's highlight is drawn: moves and zooms with the canvas */
			marks: 'pointer-events-none absolute inset-0',
			/** The page is loading: a thin bar along the top of the screen */
			progress: 'pointer-events-none absolute inset-x-0 top-0 h-0.5 overflow-hidden',
			progressBar: 'h-full w-2/5 animate-progress bg-primary',
			/** The link under the pointer, at the bottom left like a browser's status bubble */
			status:
				'pointer-events-none absolute bottom-0 left-0 max-w-[min(36rem,80%)] truncate rounded-tr-md border-t border-r bg-popover/95 px-2 py-0.5 font-mono text-xs text-popover-foreground shadow-sm',
			mark: 'absolute rounded-sm bg-primary/10 outline-2 outline-offset-1 outline-primary',
			/** Inspect mode: taps land here, never on the page */
			inspect: 'absolute inset-0 cursor-crosshair touch-none bg-primary/5',
			dot: 'mx-1 size-2 shrink-0 rounded-full',
			notice: 'text-xs'
		},
		variants: {
			/** `page`: the relay's live page, fills the viewport. `panel`: inside the chat (MCP App). */
			variant: {
				page: { screen: 'max-h-[calc(100svh-13rem)]' },
				panel: { root: 'p-2', screen: 'max-h-[75vh]' }
			},
			/** Full screen: only the browser, edge to edge (also where the Fullscreen API is missing, iPhone) */
			full: {
				true: {
					root: 'fixed inset-0 z-50 h-dvh gap-1 bg-background p-1 pt-[max(0.25rem,env(safe-area-inset-top))] pb-[max(0.25rem,env(safe-area-inset-bottom))]',
					screen: 'max-h-none min-h-0 flex-1 rounded-none border-0'
				}
			},
			/** State of the dot next to the address */
			connection: {
				online: { dot: 'bg-success' },
				offline: { dot: 'bg-destructive' },
				connecting: { dot: 'bg-warning' }
			},
			tone: {
				info: { notice: 'text-muted-foreground' },
				error: { notice: 'text-destructive' }
			},
			agentView: {
				true: { stage: 'lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(20rem,28rem)] lg:items-start' }
			}
		},
		compoundVariants: [{ variant: 'panel', full: true, class: { root: 'p-1' } }],
		defaultVariants: {
			variant: 'page',
			full: false,
			connection: 'connecting',
			tone: 'info',
			agentView: false
		}
	});

	export type LiveViewVariant = VariantProps<typeof liveViewVariants>['variant'];

	/** This viewer's choices for one machine, kept across reloads */
	type Prefs = { fitted: boolean; zoom: number };
	const prefsKey = (slug: string) => `homebrowser:live:${slug}`;
	function loadPrefs(slug: string): Prefs {
		try {
			const saved = JSON.parse(localStorage.getItem(prefsKey(slug)) ?? '{}');
			const zoom = Number(saved.zoom);
			return {
				fitted: saved.fitted === true,
				zoom: (ZOOM_LEVELS as readonly number[]).includes(zoom) ? zoom : 1
			};
		} catch {
			return { fitted: false, zoom: 1 };
		}
	}
	function savePrefs(slug: string, prefs: Prefs) {
		try {
			localStorage.setItem(prefsKey(slug), JSON.stringify(prefs));
		} catch {
			// storage unavailable (private mode, sandboxed panel): the choice lasts this visit
		}
	}

	/** Safari's page pinch zoom (iOS) goes through these: cancelled anywhere on the view */
	function noPageZoom(element: HTMLElement) {
		const cancel = (event: Event) => event.preventDefault();
		const names = ['gesturestart', 'gesturechange', 'gestureend'];
		for (const name of names) element.addEventListener(name, cancel, { passive: false });
		return () => {
			for (const name of names) element.removeEventListener(name, cancel);
		};
	}
</script>

<script lang="ts">
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import ClipboardPaste from '@lucide/svelte/icons/clipboard-paste';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import Fullscreen from '@lucide/svelte/icons/fullscreen';
	import Keyboard from '@lucide/svelte/icons/keyboard';
	import Minimize2 from '@lucide/svelte/icons/minimize-2';
	import Plus from '@lucide/svelte/icons/plus';
	import RotateCw from '@lucide/svelte/icons/rotate-cw';
	import ScanText from '@lucide/svelte/icons/scan-text';
	import Scan from '@lucide/svelte/icons/scan';
	import Smartphone from '@lucide/svelte/icons/smartphone';
	import Spinner from '#lib/components/ui/spinner/spinner.svelte';
	import X from '@lucide/svelte/icons/x';
	import ZoomIn from '@lucide/svelte/icons/zoom-in';
	import ZoomOut from '@lucide/svelte/icons/zoom-out';
	import { ZOOM_LEVELS, type FieldBox } from 'protocol';
	import { onMount, untrack } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { addressTarget } from '#lib/live/address.ts';
	import { AgentViewSession } from '#lib/live/agent-view.svelte.ts';
	import { AgentViewFailure, LiveClient, type ConnectionStatus } from '#lib/live/client.ts';
	import { attachInput, attachSoftKeyboard, normalise, pressKey } from '#lib/live/input.ts';
	import type { LiveNotice, LiveState } from '#lib/live/types.ts';
	import AgentViewPanel from './agent-view-panel.svelte';
	import ApprovalCard from './approval-card.svelte';
	import HandoffBanner from './handoff-banner.svelte';
	import LiveToolbar, { type LiveControl } from './live-toolbar.svelte';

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

	let root = $state<HTMLDivElement | null>(null);
	let screen = $state<HTMLDivElement | null>(null);
	/** Local zoom of the view (pinch, Ctrl+wheel, the zoom buttons): never reaches the page */
	let zoom = $state({ scale: 1, x: 0, y: 0 });
	/** The page laid out for this screen (portrait on a phone) instead of the browser window */
	let fitted = $state(false);
	/** Page zoom of the machine's browser, like Ctrl +/− there (1 = normal) */
	let pageZoom = $state(1);
	/** The machine whose saved choices are loaded */
	let prefsFor: string | null = null;
	/** The device keyboard (hidden field focused) and the second row of controls */
	let keyboardOpen = $state(false);
	let moreShown = $state(false);

	let canvas = $state<HTMLCanvasElement | null>(null);
	let softKeyboard = $state<HTMLTextAreaElement | null>(null);
	let status = $state<ConnectionStatus>('connecting');
	let live = $state<LiveState | null>(null);
	let frame = $state<{ width: number; height: number } | null>(null);
	let notice = $state<LiveNotice | null>(null);
	/** Text fields on the current frame (0..1): a tap on one opens the device keyboard */
	let fields: FieldBox[] = [];
	/** The first state of the current connection has arrived */
	let synced = false;
	let address = $state('');
	let editingAddress = $state(false);
	let addressInput = $state<HTMLInputElement | null>(null);
	let keepSelection = false;
	/**
	 * A navigation was asked from here and the daemon has not said it is loading yet: the bar
	 * shows at once (and for daemons that do not report loading, until the address changes)
	 */
	let navPending = $state<{ url: string | undefined } | null>(null);
	let navTimer: ReturnType<typeof setTimeout> | undefined;
	/** The link under the mouse pointer on the page, shown while the pointer is on the screen */
	let hoveredLink = $state<string | null>(null);
	let pointerOnScreen = $state(false);
	let client: LiveClient | null = null;
	let noticeTimer: ReturnType<typeof setTimeout> | undefined;

	const activeTab = $derived(live?.browser?.tabs.find((tab) => tab.active) ?? null);
	/** The agent view (relay site only): what the agent sees of the active tab */
	const agentView = new AgentViewSession(
		(request) =>
			client
				? client.agentView(request)
				: Promise.reject(new AgentViewFailure('OFFLINE', 'Not connected.')),
		() => activeTab?.id
	);
	const agentViewStatus = $derived(live?.agentView ?? 'off');
	const agentViewOpen = $derived(agentView.open && agentViewStatus !== 'off' && !full);
	const approvalCards = $derived(
		agentViewOpen
			? (live?.approvals ?? []).filter((item) => !agentView.inlineApprovals.includes(item.id))
			: (live?.approvals ?? [])
	);
	/** Screen size, for the highlight drawn over the letterboxed frame */
	let screenWidth = $state(0);
	let screenHeight = $state(0);
	const markStyle = $derived.by(() => {
		const box = agentViewOpen ? agentView.highlight?.box : null;
		if (!box || !frame || !screenWidth || !screenHeight) return '';
		const scale = Math.min(screenWidth / frame.width, screenHeight / frame.height);
		const width = frame.width * scale;
		const height = frame.height * scale;
		const left = (screenWidth - width) / 2 + box.x * width;
		const top = (screenHeight - height) / 2 + box.y * height;
		return `left:${left}px;top:${top}px;width:${Math.max(2, box.width * width)}px;height:${Math.max(2, box.height * height)}px`;
	});
	const tabs = $derived(live?.browser?.tabs ?? []);
	const loading = $derived(navPending !== null || activeTab?.loading === true);
	const linkShown = $derived(pointerOnScreen && hoveredLink ? readableUrl(hoveredLink) : null);
	const online = $derived(live?.daemon.online ?? false);
	/** Socket open and first state received: before that, everything is "connecting" */
	const ready = $derived(status === 'open' && live !== null);
	const connection = $derived(!ready ? 'connecting' : online ? 'online' : 'offline');
	const styles = $derived(
		liveViewVariants({
			variant,
			full,
			connection,
			tone: notice?.level ?? 'info',
			agentView: agentViewOpen
		})
	);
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

	// The agent view follows the active tab: a navigation or a tab switch recomputes it
	$effect(() => {
		void activeTab?.id;
		void activeTab?.url;
		untrack(() => agentView.pageChanged());
	});
	$effect(() => {
		const approvals = live?.approvals ?? [];
		untrack(() => agentView.syncApprovals(approvals));
	});

	function showNotice(next: LiveNotice) {
		notice = next;
		clearTimeout(noticeTimer);
		noticeTimer = setTimeout(() => (notice = null), 5000);
	}

	/**
	 * The fit and the page zoom last only while someone watches: when the socket drops (a phone
	 * app switch, a reload) the machine goes back to its window. The first state of every
	 * connection applies this viewer's choices again, restored per machine after a reload.
	 */
	function onState(next: LiveState) {
		live = next;
		const tab = next.browser?.tabs.find((item) => item.active);
		// The daemon took over (it reports loading), or an older one moved to another address
		if (
			navPending &&
			(tab?.loading === true || (tab?.loading === undefined && tab?.url !== navPending.url))
		)
			endNav();
		if (synced) return;
		synced = true;
		if (prefsFor !== next.machine.slug) {
			prefsFor = next.machine.slug;
			({ fitted, zoom: pageZoom } = loadPrefs(next.machine.slug));
		}
		sendFit();
		if (pageZoom !== 1) send({ type: 'zoom', level: pageZoom });
	}

	const remember = () => prefsFor && savePrefs(prefsFor, { fitted, zoom: pageZoom });

	onMount(() => {
		client = new LiveClient(getSocketUrl, {
			onStatus: (next) => {
				status = next;
				if (next !== 'open') synced = false;
			},
			onState,
			onNotice: showNotice,
			onFields: (next) => (fields = next),
			onLink: (url) => (hoveredLink = url),
			onApproved: (message) => agentView.approved(message),
			onFrame: ({ bitmap, header }) => {
				frame = { width: header.width, height: header.height };
				// The page repainted: the agent view recomputes once it settles
				agentView.pageChanged();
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

	/** The zoom buttons: steps around the centre of the view */
	function zoomBy(factor: number) {
		if (!screen) return;
		const rect = screen.getBoundingClientRect();
		onZoom({
			factor,
			cx: rect.left + rect.width / 2,
			cy: rect.top + rect.height / 2,
			dx: 0,
			dy: 0
		});
	}

	/** The next page zoom step (Chrome's), or back to 100% */
	function stepPageZoom(step: -1 | 0 | 1) {
		const index = ZOOM_LEVELS.findIndex((level) => level === pageZoom);
		const next = step === 0 ? 1 : ZOOM_LEVELS[index + step];
		if (next === undefined || next === pageZoom) return;
		pageZoom = next;
		remember();
		send({ type: 'zoom', level: next });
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
		remember();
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

	/** Inside the click: a user gesture, so phones show their own "Paste" confirmation */
	async function paste() {
		try {
			const text = await navigator.clipboard.readText();
			if (text) send({ type: 'text', text: text.slice(0, 5000) });
			else showNotice({ type: 'notice', level: 'info', message: 'The clipboard is empty.' });
		} catch {
			showNotice({
				type: 'notice',
				level: 'error',
				message: 'This browser does not let the page read the clipboard: use Ctrl+V or ⌘V.'
			});
		}
	}

	function toggleKeyboard() {
		if (keyboardOpen) softKeyboard?.blur();
		else softKeyboard?.focus({ preventScroll: true });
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
		// Back from another app or from the back/forward cache: make sure the fit holds
		const onVisible = () => {
			if (document.visibilityState === 'visible') refit();
		};
		window.addEventListener('resize', refit);
		window.addEventListener('pageshow', refit);
		document.addEventListener('visibilitychange', onVisible);
		document.addEventListener('fullscreenchange', onFullscreenChange);
		return () => {
			window.removeEventListener('resize', refit);
			window.removeEventListener('pageshow', refit);
			document.removeEventListener('visibilitychange', onVisible);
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
		const open = () => (keyboardOpen = true);
		const close = () => (keyboardOpen = false);
		element.addEventListener('focus', open);
		element.addEventListener('blur', close);
		const detach = attachSoftKeyboard(element, send);
		return () => {
			element.removeEventListener('focus', open);
			element.removeEventListener('blur', close);
			detach();
		};
	}

	/** Back, forward, reload, stop: the loading bar shows from the click */
	function nav(action: 'back' | 'forward' | 'reload' | 'stop') {
		send({ type: 'nav', action });
		if (action === 'stop') return endNav();
		startNav();
	}

	function startNav() {
		navPending = { url: activeTab?.url };
		hoveredLink = null;
		clearTimeout(navTimer);
		// Nothing happened (no history, the page refused): the bar does not stay forever
		navTimer = setTimeout(endNav, 4000);
	}

	function endNav() {
		navPending = null;
		clearTimeout(navTimer);
	}

	/** A URL as a person reads it: no `https://` or trailing slash, escapes decoded */
	function readableUrl(url: string) {
		let text = url;
		try {
			text = decodeURI(url);
		} catch {
			// a malformed escape: show it as it is
		}
		return text.replace(/^https:\/\//, '').replace(/^([^/?#]+)\/$/, '$1');
	}

	/** A URL, or a Google search for anything that is not one */
	function go(event: SubmitEvent) {
		event.preventDefault();
		const url = addressTarget(address);
		if (!url) return;
		send({ type: 'go', url });
		startNav();
		editingAddress = false;
		canvas?.focus();
	}

	/** Esc puts the current address back and returns to the page, as in a browser */
	function addressKey(event: KeyboardEvent) {
		if (event.key !== 'Escape') return;
		event.preventDefault();
		editingAddress = false;
		address = activeTab?.url === 'about:blank' ? '' : (activeTab?.url ?? '');
		canvas?.focus();
	}

	const decide = (id: string, decision: 'approve' | 'reject') =>
		client?.send({ type: 'approval', id, decision });

	/** Inspect mode: the tap is resolved to an element, never sent to the page */
	function inspectAt(event: MouseEvent) {
		event.preventDefault();
		if (!canvas || !frame) return;
		const at = normalise(canvas, frame, event.clientX, event.clientY);
		if (at) void agentView.inspect(at.x, at.y);
	}
	const answer = (id: string, action: 'done' | 'cancel', note: string) =>
		client?.send({ type: 'handoff', id, action, note: note.trim() || undefined });

	const controls: { label: string; controls: LiveControl[] }[] = $derived([
		{
			label: 'Input',
			controls: [
				{
					id: 'keyboard',
					label: 'Keyboard',
					icon: Keyboard,
					pressed: keyboardOpen,
					run: toggleKeyboard
				},
				{ id: 'paste', label: 'Paste', icon: ClipboardPaste, run: paste }
			]
		},
		{
			label: 'Zoom',
			controls: [
				{
					id: 'zoom-out',
					label: 'Zoom out',
					icon: ZoomOut,
					disabled: zoom.scale === 1,
					run: () => zoomBy(1 / 1.5)
				},
				{ id: 'zoom-in', label: 'Zoom in', icon: ZoomIn, run: () => zoomBy(1.5) },
				{
					id: 'zoom-reset',
					label: 'Reset zoom',
					icon: Scan,
					disabled: zoom.scale === 1,
					run: () => (zoom = { scale: 1, x: 0, y: 0 })
				}
			]
		},
		{
			label: 'View',
			controls: [
				{
					id: 'fit',
					label: fitted ? 'Back to the browser window size' : 'Fit the page to my screen',
					icon: Smartphone,
					pressed: fitted,
					run: toggleFit
				},
				{
					id: 'full',
					label: full ? 'Exit full screen' : 'Full screen',
					icon: full ? Minimize2 : Fullscreen,
					run: toggleFull
				},
				...(agentViewStatus !== 'off' && !full
					? [
							{
								id: 'agent-view',
								label: agentView.open
									? 'Hide the agent view'
									: 'Agent view: the page as the agent sees it',
								icon: ScanText,
								pressed: agentView.open,
								run: () => agentView.setOpen(!agentView.open)
							}
						]
					: []),
				{
					id: 'more',
					label: 'More controls',
					icon: Ellipsis,
					pressed: moreShown,
					run: () => (moreShown = !moreShown)
				}
			]
		}
	]);
</script>

<svelte:head>
	<!-- Pinches belong to the view: discourage page zoom (iOS may ignore it; the view cancels
	Safari's gesture events too) -->
	<meta
		name="viewport"
		content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover"
	/>
</svelte:head>

<div class={styles.root()} data-slot="live-view" bind:this={root} {@attach noPageZoom}>
	{#if live?.handoff}
		<HandoffBanner handoff={live.handoff} {answer} />
	{/if}
	{#each approvalCards as approval (approval.id)}
		<ApprovalCard
			{approval}
			canApprove={live?.canApprove ?? false}
			approveUrl="{siteUrl}/approvals/{approval.id}"
			{decide}
		/>
	{/each}

	<div class={styles.bar()}>
		<div class={styles.address()}>
			<!-- Older daemons do not report the history: the buttons stay enabled for them -->
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label="Back"
				title="Back"
				icon={ArrowLeft}
				disabled={!ready || activeTab?.canGoBack === false}
				onclick={() => nav('back')}
			/>
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label="Forward"
				title="Forward"
				icon={ArrowRight}
				disabled={!ready || activeTab?.canGoForward === false}
				onclick={() => nav('forward')}
			/>
			{#if activeTab?.loading}
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="Stop loading"
					title="Stop loading"
					icon={X}
					onclick={() => nav('stop')}
				/>
			{:else}
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="Reload"
					title="Reload"
					icon={RotateCw}
					disabled={!ready || !activeTab}
					onclick={() => nav('reload')}
				/>
			{/if}
			<form class="relative min-w-0 flex-1" onsubmit={go}>
				<Input
					bind:ref={addressInput}
					bind:value={address}
					onfocus={() => {
						editingAddress = true;
						// One click selects the whole address, ready to be replaced
						addressInput?.select();
						keepSelection = true;
					}}
					onmouseup={(event) => {
						// The click that focused the field would otherwise drop the selection
						if (keepSelection) event.preventDefault();
						keepSelection = false;
					}}
					onblur={() => (editingAddress = false)}
					onkeydown={addressKey}
					class={['h-8 font-mono text-xs', loading && 'pr-7']}
					placeholder="Search Google or type a URL"
					aria-label="Address"
					inputmode="url"
					enterkeyhint="go"
					autocomplete="off"
					autocapitalize="off"
					spellcheck={false}
				/>
				{#if loading}
					<Spinner
						class="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-muted-foreground"
						aria-label="Loading"
					/>
				{/if}
			</form>
			<span
				class={styles.dot()}
				title={connection === 'online'
					? `Connected · ${live?.daemon.browser ?? ''}`
					: connection === 'offline'
						? 'Machine offline'
						: 'Connecting…'}
			></span>
		</div>
		<LiveToolbar
			groups={controls}
			more={moreShown}
			onKey={(key) => pressKey(send, key)}
			{pageZoom}
			onPageZoom={stepPageZoom}
		/>
	</div>

	{#if tabs.length > 1 || (variant !== 'panel' && !full)}
		<div class={styles.tabs()} role="tablist" aria-label="Tabs">
			{#each tabs as tab (tab.id)}
				<span
					class={[styles.tab(), tab.active ? 'border-primary/50 bg-primary/10' : 'bg-background']}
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
					{#if tab.loading}
						<Spinner class="size-3 shrink-0 text-muted-foreground" aria-label="Loading" />
					{/if}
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

	<div class={styles.stage()}>
		<div
			class={styles.screen()}
			style={aspect}
			bind:this={screen}
			bind:clientWidth={screenWidth}
			bind:clientHeight={screenHeight}
		>
			<canvas
				bind:this={canvas}
				class={styles.canvas()}
				style={canvasTransform}
				tabindex="0"
				aria-label="Live view of the browser. Click to interact; keys go to the page."
				onpointerenter={(event) => (pointerOnScreen = event.pointerType === 'mouse')}
				onpointerleave={() => (pointerOnScreen = false)}
				{@attach inputAttachment}
			></canvas>
			{#if loading && frame}
				<div class={styles.progress()} role="progressbar" aria-label="Loading the page">
					<div class={styles.progressBar()}></div>
				</div>
			{/if}
			{#if linkShown && !(agentViewOpen && agentView.inspecting)}
				<div class={styles.status()} aria-hidden="true">{linkShown}</div>
			{/if}
			{#if markStyle}
				<div class={styles.marks()} style={canvasTransform} aria-hidden="true">
					<div class={styles.mark()} style={markStyle}></div>
				</div>
			{/if}
			{#if agentViewOpen && agentView.inspecting}
				<button
					type="button"
					class={styles.inspect()}
					aria-label="Inspect: tap an element to find its line in the agent view"
					onclick={inspectAt}
				></button>
			{/if}
			{#if connection !== 'online' || !frame}
				<div class={styles.overlay()}>
					{connection === 'connecting'
						? 'Connecting to the relay…'
						: connection === 'offline'
							? 'This machine is offline. Check that its daemon is running.'
							: 'Waiting for the first frame…'}
				</div>
			{/if}
		</div>
		{#if agentViewOpen && agentViewStatus !== 'off'}
			<AgentViewPanel
				session={agentView}
				status={agentViewStatus}
				{online}
				canApprove={live?.canApprove ?? false}
				approveUrl={(id) => `${siteUrl}/approvals/${id}`}
				{decide}
				close={() => agentView.setOpen(false)}
			/>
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
		<p class={styles.notice()} role="status">{notice.message}</p>
	{/if}
</div>
