/**
 * Which tabs to close: those left idle too long, then the least recently used ones while there
 * are more than the limit. Pure, so the policy is unit-tested; `HomeBrowser` applies it.
 *
 * `keep` holds what is never closed: the active tab (the one the live view shows, where the
 * owner works during a handoff or while they hold the wheel), tabs with a pending approval and
 * tabs of running scripts. The last tab is never closed either.
 */
import { MAX_TABS, TAB_IDLE_MS } from 'protocol';

export type TabActivity = { id: string; lastActive: number };

export function tabsToClose(
	tabs: TabActivity[],
	options: { now: number; keep: Set<string>; idleMs?: number; maxTabs?: number }
): string[] {
	const { now, keep, idleMs = TAB_IDLE_MS, maxTabs = MAX_TABS } = options;
	const closable = tabs
		.filter((tab) => !keep.has(tab.id))
		.sort((a, b) => a.lastActive - b.lastActive);
	const close = closable.filter((tab) => now - tab.lastActive > idleMs);
	for (const tab of closable) {
		if (tabs.length - close.length <= maxTabs) break;
		if (!close.includes(tab)) close.push(tab);
	}
	// Never end with no tab: the live view and the agent always have a page
	while (close.length > 0 && close.length >= tabs.length) close.pop();
	return close.map((tab) => tab.id);
}
