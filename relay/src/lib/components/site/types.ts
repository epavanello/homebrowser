import type { Component } from 'svelte';
import type { Block } from '#lib/plugin-view/spec.ts';

export type SiteLink = { label: string; href: string };
export type Feature = { icon: Component; title: string; description: string };
export type Step = { title: string; description: string };
export type Question = { question: string; answer: string };

/** A community plugin as the directory lists it (from `#lib/server/plugins/directory.ts`) */
export type DirectoryPlugin = {
	name: string;
	title: string;
	description: string;
	category: string;
	tags: string[];
	author: { name: string; github?: string };
	accent: string | null;
	hosts: string[];
	prompts: string[];
	hasView: boolean;
	/** Its example drawn by its view (null without a view or an example) */
	preview: { view: Block; data: unknown; images: Record<string, string> } | null;
};
