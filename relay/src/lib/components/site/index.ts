/**
 * The public site (landing): same tokens as the app, a little more room and the display face.
 * Pages pass data; content lives next to the route.
 */
export { default as CodeBlock } from './code-block.svelte';
export { default as ConnectPanel } from './connect-panel.svelte';
export { default as Faq } from './faq.svelte';
export { default as FeatureGrid } from './feature-grid.svelte';
export { default as Hero } from './hero.svelte';
export { default as ProductSketch } from './product-sketch.svelte';
export { default as SiteFooter } from './site-footer.svelte';
export { default as SiteHeader } from './site-header.svelte';
export { default as SiteSection } from './site-section.svelte';
export { default as Steps } from './steps.svelte';
export type { Feature, Question, SiteLink, Step } from './types.ts';
