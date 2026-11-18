/**
 * Turns pointer, wheel and keyboard events on the live canvas into `HumanInput` for the
 * browser. Coordinates are normalised to the drawn frame (the canvas letterboxes it with
 * `object-fit: contain`).
 *
 * - Mouse and pen: real presses, moves (one per animation frame) and releases, so drags,
 *   sliders and "press and hold" captchas work. Double clicks keep their click count.
 * - Touch: a tap is a click, a swipe scrolls (wheel), a long press is a right click. A touch
 *   never moves the focus to the canvas (nor do the mouse events phones emulate after it), so
 *   the device keyboard opened by a tap on a text field stays open.
 * - Keyboard: every key goes through while the canvas has focus; paste inserts text.
 */
import { MODIFIERS, type HumanInput, type MouseButton } from 'protocol';

const BUTTONS: MouseButton[] = ['left', 'middle', 'right'];
const DOUBLE_CLICK_MS = 400;
const LONG_PRESS_MS = 550;
const TAP_SLOP_PX = 10;
/** Mobile browsers follow a touch with emulated mouse events within this window */
const COMPAT_MOUSE_MS = 800;

type Size = { width: number; height: number };

/** Safari's own pinch events (iOS): not in the DOM typings */
type GestureEvent = Event & { scale: number; clientX: number; clientY: number };

const modifiersOf = (event: KeyboardEvent | MouseEvent | WheelEvent) =>
	(event.altKey ? MODIFIERS.alt : 0) |
	(event.ctrlKey ? MODIFIERS.ctrl : 0) |
	(event.metaKey ? MODIFIERS.meta : 0) |
	(event.shiftKey ? MODIFIERS.shift : 0);

/** Point on the canvas → 0..1 on the frame, or null outside the letterboxed image */
export function normalise(
	canvas: HTMLCanvasElement,
	frame: Size,
	clientX: number,
	clientY: number
) {
	const rect = canvas.getBoundingClientRect();
	const scale = Math.min(rect.width / frame.width, rect.height / frame.height);
	const width = frame.width * scale;
	const height = frame.height * scale;
	const x = (clientX - rect.left - (rect.width - width) / 2) / width;
	const y = (clientY - rect.top - (rect.height - height) / 2) / height;
	if (x < 0 || x > 1 || y < 0 || y > 1) return null;
	return { x, y };
}

export function attachInput(
	canvas: HTMLCanvasElement,
	send: (input: HumanInput) => void,
	frameSize: () => Size | null,
	/** Called on every input: the owner is interacting (UI can show "you have control") */
	onActivity?: () => void,
	/**
	 * A finger tap at (x, y) on the frame. Called synchronously inside the touch event: the
	 * only moment a mobile browser lets the page open its keyboard.
	 */
	onTap?: (at: { x: number; y: number }) => void,
	/**
	 * Local zoom of the view (never sent to the page): two-finger pinch/pan on touch screens,
	 * Ctrl+wheel (trackpad pinch) on desktops. `factor` multiplies the zoom around (cx, cy)
	 * (client px); (dx, dy) pans.
	 */
	onZoom?: (gesture: { factor: number; cx: number; cy: number; dx: number; dy: number }) => void
): () => void {
	let pendingMove: PointerEvent | null = null;
	let lastTouchAt = -Infinity;
	let lastClick = { at: 0, x: 0, y: 0, count: 0 };
	let touch: {
		id: number;
		startX: number;
		startY: number;
		lastX: number;
		lastY: number;
		moved: boolean;
		timer: number;
	} | null = null;
	/** Fingers on the view, for the two-finger zoom/pan gesture */
	const fingers = new Map<number, { x: number; y: number }>();
	let pinch: { distance: number; cx: number; cy: number } | null = null;
	/**
	 * Safari on iOS pinch-zooms the whole page unless its gesture events are cancelled; there
	 * the zoom factor comes from them (`scale`) and the two pointers only pan.
	 */
	const safariGestures = 'GestureEvent' in window;
	let gestureScale = 1;
	const pinchOf = () => {
		const [a, b] = [...fingers.values()];
		return {
			distance: Math.hypot(a!.x - b!.x, a!.y - b!.y),
			cx: (a!.x + b!.x) / 2,
			cy: (a!.y + b!.y) / 2
		};
	};

	const point = (event: { clientX: number; clientY: number }) => {
		const size = frameSize();
		return size ? normalise(canvas, size, event.clientX, event.clientY) : null;
	};

	const emit = (input: HumanInput) => {
		onActivity?.();
		send(input);
	};

	const flushMove = () => {
		const event = pendingMove;
		pendingMove = null;
		if (!event) return;
		const at = point(event);
		if (!at) return;
		emit({
			type: 'mouse',
			event: 'move',
			...at,
			button: 'none',
			clickCount: 0,
			modifiers: modifiersOf(event)
		});
	};

	function onPointerDown(event: PointerEvent) {
		if (event.pointerType === 'touch') lastTouchAt = performance.now();
		else canvas.focus({ preventScroll: true });
		const at = point(event);
		if (event.pointerType === 'touch') {
			// Every finger counts for the pinch, also on the letterbox around the frame
			event.preventDefault();
			fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
			if (fingers.size === 2 && onZoom) {
				// A second finger: this is a zoom/pan gesture, not a tap or a scroll
				if (touch) clearTimeout(touch.timer);
				touch = null;
				pinch = pinchOf();
				return;
			}
			if (!at || touch || fingers.size > 1) return;
			touch = {
				id: event.pointerId,
				startX: event.clientX,
				startY: event.clientY,
				lastX: event.clientX,
				lastY: event.clientY,
				moved: false,
				timer: window.setTimeout(() => {
					// Long press: right click where the finger is
					if (!touch || touch.moved) return;
					const where = point({ clientX: touch.startX, clientY: touch.startY });
					if (where) {
						emit({
							type: 'mouse',
							event: 'down',
							...where,
							button: 'right',
							clickCount: 1,
							modifiers: 0
						});
						emit({
							type: 'mouse',
							event: 'up',
							...where,
							button: 'right',
							clickCount: 1,
							modifiers: 0
						});
					}
					touch.moved = true;
				}, LONG_PRESS_MS)
			};
			return;
		}
		if (!at) return;
		event.preventDefault();
		canvas.setPointerCapture(event.pointerId);
		const button = BUTTONS[event.button] ?? 'left';
		const now = performance.now();
		const near = Math.hypot(event.clientX - lastClick.x, event.clientY - lastClick.y) < 6;
		const count =
			now - lastClick.at < DOUBLE_CLICK_MS && near ? Math.min(lastClick.count + 1, 3) : 1;
		lastClick = { at: now, x: event.clientX, y: event.clientY, count };
		emit({
			type: 'mouse',
			event: 'move',
			...at,
			button: 'none',
			clickCount: 0,
			modifiers: modifiersOf(event)
		});
		emit({
			type: 'mouse',
			event: 'down',
			...at,
			button,
			clickCount: count,
			modifiers: modifiersOf(event)
		});
	}

	function onPointerMove(event: PointerEvent) {
		if (event.pointerType === 'touch') {
			if (fingers.has(event.pointerId))
				fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
			if (pinch && fingers.size >= 2) {
				event.preventDefault();
				const next = pinchOf();
				onZoom?.({
					factor: safariGestures ? 1 : next.distance / Math.max(1, pinch.distance),
					cx: next.cx,
					cy: next.cy,
					dx: next.cx - pinch.cx,
					dy: next.cy - pinch.cy
				});
				pinch = next;
				return;
			}
			if (!touch || touch.id !== event.pointerId) return;
			event.preventDefault();
			const dx = event.clientX - touch.lastX;
			const dy = event.clientY - touch.lastY;
			if (Math.hypot(event.clientX - touch.startX, event.clientY - touch.startY) > TAP_SLOP_PX) {
				touch.moved = true;
				clearTimeout(touch.timer);
			}
			if (touch.moved && (dx || dy)) {
				const at = point(event);
				if (at) emit({ type: 'wheel', ...at, deltaX: -dx * 1.5, deltaY: -dy * 1.5, modifiers: 0 });
			}
			touch.lastX = event.clientX;
			touch.lastY = event.clientY;
			return;
		}
		if (!pendingMove) requestAnimationFrame(flushMove);
		pendingMove = event;
	}

	function onPointerUp(event: PointerEvent) {
		if (event.pointerType === 'touch') {
			lastTouchAt = performance.now();
			fingers.delete(event.pointerId);
			if (pinch) {
				if (fingers.size < 2) pinch = null;
				return;
			}
			if (!touch || touch.id !== event.pointerId) return;
			clearTimeout(touch.timer);
			const tapped = !touch.moved;
			const at = point({ clientX: touch.startX, clientY: touch.startY });
			touch = null;
			if (tapped && at) {
				event.preventDefault();
				onTap?.(at);
				emit({ type: 'mouse', event: 'move', ...at, button: 'none', clickCount: 0, modifiers: 0 });
				emit({ type: 'mouse', event: 'down', ...at, button: 'left', clickCount: 1, modifiers: 0 });
				emit({ type: 'mouse', event: 'up', ...at, button: 'left', clickCount: 1, modifiers: 0 });
			}
			return;
		}
		flushMove();
		const at = point(event) ?? { x: 0, y: 0 };
		const button = BUTTONS[event.button] ?? 'left';
		emit({
			type: 'mouse',
			event: 'up',
			...at,
			button,
			clickCount: lastClick.count,
			modifiers: modifiersOf(event)
		});
	}

	function onWheel(event: WheelEvent) {
		// Ctrl+wheel (and trackpad pinch, which browsers report as Ctrl+wheel) zooms the view
		if (event.ctrlKey && onZoom) {
			event.preventDefault();
			onZoom({
				factor: Math.exp(-event.deltaY * 0.01),
				cx: event.clientX,
				cy: event.clientY,
				dx: 0,
				dy: 0
			});
			return;
		}
		const at = point(event);
		if (!at) return;
		event.preventDefault();
		const scale = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 800 : 1;
		emit({
			type: 'wheel',
			...at,
			deltaX: event.deltaX * scale,
			deltaY: event.deltaY * scale,
			modifiers: modifiersOf(event)
		});
	}

	function onKey(event: KeyboardEvent) {
		// Let the browser turn Ctrl/Cmd+V into a paste event (handled below)
		if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') return;
		event.preventDefault();
		emit({
			type: 'key',
			event: event.type === 'keydown' ? 'down' : 'up',
			key: event.key,
			code: event.code,
			keyCode: event.keyCode,
			modifiers: modifiersOf(event)
		});
	}

	function onPaste(event: ClipboardEvent) {
		const text = event.clipboardData?.getData('text/plain');
		if (!text) return;
		event.preventDefault();
		emit({ type: 'text', text: text.slice(0, 5000) });
	}

	const block = (event: Event) => event.preventDefault();
	const onGestureStart = (event: Event) => {
		event.preventDefault();
		gestureScale = 1;
	};
	const onGestureChange = (event: Event) => {
		event.preventDefault();
		const { scale, clientX, clientY } = event as GestureEvent;
		if (!scale) return;
		onZoom?.({ factor: scale / gestureScale, cx: clientX, cy: clientY, dx: 0, dy: 0 });
		gestureScale = scale;
	};
	/** The emulated mousedown after a tap would focus the canvas and close the keyboard */
	const swallowCompatMouse = (event: MouseEvent) => {
		if (performance.now() - lastTouchAt < COMPAT_MOUSE_MS) event.preventDefault();
	};

	canvas.addEventListener('pointerdown', onPointerDown);
	canvas.addEventListener('pointermove', onPointerMove);
	canvas.addEventListener('pointerup', onPointerUp);
	canvas.addEventListener('pointercancel', onPointerUp);
	canvas.addEventListener('wheel', onWheel, { passive: false });
	canvas.addEventListener('keydown', onKey);
	canvas.addEventListener('keyup', onKey);
	canvas.addEventListener('paste', onPaste);
	canvas.addEventListener('contextmenu', block);
	canvas.addEventListener('mousedown', swallowCompatMouse);
	canvas.addEventListener('gesturestart', onGestureStart, { passive: false });
	canvas.addEventListener('gesturechange', onGestureChange, { passive: false });
	canvas.addEventListener('gestureend', block, { passive: false });
	return () => {
		canvas.removeEventListener('pointerdown', onPointerDown);
		canvas.removeEventListener('pointermove', onPointerMove);
		canvas.removeEventListener('pointerup', onPointerUp);
		canvas.removeEventListener('pointercancel', onPointerUp);
		canvas.removeEventListener('wheel', onWheel);
		canvas.removeEventListener('keydown', onKey);
		canvas.removeEventListener('keyup', onKey);
		canvas.removeEventListener('paste', onPaste);
		canvas.removeEventListener('contextmenu', block);
		canvas.removeEventListener('mousedown', swallowCompatMouse);
		canvas.removeEventListener('gesturestart', onGestureStart);
		canvas.removeEventListener('gesturechange', onGestureChange);
		canvas.removeEventListener('gestureend', block);
	};
}

/** Keys phones lack, for the live view's key strip */
export const EXTRA_KEYS = {
	Escape: { code: 'Escape', keyCode: 27 },
	Tab: { code: 'Tab', keyCode: 9 },
	Enter: { code: 'Enter', keyCode: 13 },
	ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
	ArrowUp: { code: 'ArrowUp', keyCode: 38 },
	ArrowDown: { code: 'ArrowDown', keyCode: 40 },
	ArrowRight: { code: 'ArrowRight', keyCode: 39 }
} as const;

export type ExtraKey = keyof typeof EXTRA_KEYS;

/** One key press (down, up) sent to the page */
export function pressKey(send: (input: HumanInput) => void, key: ExtraKey): void {
	const { code, keyCode } = EXTRA_KEYS[key];
	send({ type: 'key', event: 'down', key, code, keyCode, modifiers: 0 });
	send({ type: 'key', event: 'up', key, code, keyCode, modifiers: 0 });
}

/**
 * Mobile keyboards: a hidden text field receives what the soft keyboard types (including
 * autocorrect and IME composition), forwarded as text. The field always holds one sentinel
 * space, so Backspace on an "empty" field still produces an input event (Android keyboards
 * often report no usable key code).
 */
export function attachSoftKeyboard(
	field: HTMLTextAreaElement,
	send: (input: HumanInput) => void
): () => void {
	const SENTINEL = ' ';
	const reset = () => {
		field.value = SENTINEL;
		field.setSelectionRange(1, 1);
	};
	const key = (name: string, code: string, keyCode: number) => {
		send({ type: 'key', event: 'down', key: name, code, keyCode, modifiers: 0 });
		send({ type: 'key', event: 'up', key: name, code, keyCode, modifiers: 0 });
	};
	let composing = false;
	function flush() {
		const value = field.value;
		if (value.length < SENTINEL.length) key('Backspace', 'Backspace', 8);
		else {
			const typed = value.slice(SENTINEL.length);
			const lines = typed.split('\n');
			lines.forEach((line, index) => {
				if (line) send({ type: 'text', text: line });
				if (index < lines.length - 1) key('Enter', 'Enter', 13);
			});
		}
		reset();
	}
	const onInput = () => {
		if (!composing) flush();
	};
	const onCompositionStart = () => (composing = true);
	const onCompositionEnd = () => {
		composing = false;
		flush();
	};
	reset();
	field.addEventListener('focus', reset);
	field.addEventListener('input', onInput);
	field.addEventListener('compositionstart', onCompositionStart);
	field.addEventListener('compositionend', onCompositionEnd);
	return () => {
		field.removeEventListener('focus', reset);
		field.removeEventListener('input', onInput);
		field.removeEventListener('compositionstart', onCompositionStart);
		field.removeEventListener('compositionend', onCompositionEnd);
	};
}
