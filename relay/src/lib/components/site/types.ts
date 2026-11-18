import type { Component } from 'svelte';

export type SiteLink = { label: string; href: string };
export type Feature = { icon: Component; title: string; description: string };
export type Step = { title: string; description: string };
export type Question = { question: string; answer: string };
