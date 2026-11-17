/**
 * Process-wide singletons of the hub, one daemon link per machine. Kept on `globalThis` so the
 * custom server (`server.js`, which handles WebSocket upgrades outside SvelteKit) and Vite's
 * dev module reloads all see the same links and viewers.
 */
import { EventEmitter } from 'node:events';
import { DaemonLink } from './daemon.ts';

type Core = {
	links: Map<string, DaemonLink>;
	/**
	 * `changed` (machineId): approvals or handoffs moved; viewers re-send their state.
	 * `status` (machineId): a daemon connected, disconnected or reported new tabs.
	 */
	bus: EventEmitter;
	/** Last time the owner sent input from a live view, per machine (ms) */
	lastHumanInputAt: Map<string, number>;
};

const holder = globalThis as typeof globalThis & { __homebrowserCore?: Core };

export const core: Core = (holder.__homebrowserCore ??= {
	links: new Map(),
	bus: new EventEmitter().setMaxListeners(200),
	lastHumanInputAt: new Map()
});

export const bus = core.bus;

const linkListeners = new Set<(machineId: string, link: DaemonLink) => void>();

/** The link of a machine (offline until its daemon connects) */
export function daemonFor(machineId: string): DaemonLink {
	let link = core.links.get(machineId);
	if (!link) {
		link = new DaemonLink();
		core.links.set(machineId, link);
		link.onStatus(() => bus.emit('status', machineId));
		for (const listener of linkListeners) listener(machineId, link);
	}
	return link;
}

/** Called for every link created from now on (viewers subscribe to frames and status) */
export function onLink(listener: (machineId: string, link: DaemonLink) => void): void {
	linkListeners.add(listener);
	for (const [machineId, link] of core.links) listener(machineId, link);
}

/** Closes the daemon connection of a machine (its token was rotated) */
export function disconnect(machineId: string): void {
	core.links.get(machineId)?.close('Token rotated');
}

/** A deleted machine: its daemon is disconnected and forgotten */
export function dropLink(machineId: string): void {
	core.links.get(machineId)?.close('Machine deleted');
	core.links.delete(machineId);
}

export const notifyChanged = (machineId: string) => bus.emit('changed', machineId);
