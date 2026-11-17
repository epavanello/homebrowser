/**
 * Process-wide singletons of the hub. Kept on `globalThis` so the custom server (`server.js`,
 * which handles WebSocket upgrades outside SvelteKit) and Vite's dev module reloads all see the
 * same daemon link and viewers.
 */
import { EventEmitter } from 'node:events';
import { DaemonLink } from './daemon.ts';

type Core = {
	daemon: DaemonLink;
	/** `changed`: approvals or handoffs moved; viewers re-send their state */
	bus: EventEmitter;
	/** Last time the owner sent input from a live view (ms) */
	lastHumanInputAt: number;
};

const holder = globalThis as typeof globalThis & { __homebrowserCore?: Core };

export const core: Core = (holder.__homebrowserCore ??= {
	daemon: new DaemonLink(),
	bus: new EventEmitter().setMaxListeners(100),
	lastHumanInputAt: 0
});

export const daemon = core.daemon;
export const bus = core.bus;

export const notifyChanged = () => bus.emit('changed');
