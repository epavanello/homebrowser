import { defineConfig } from 'vite';

/** Test host for the MCP App: `pnpm exec vite build --config scripts/app-host/vite.config.ts` */
export default defineConfig({
	root: import.meta.dirname,
	base: './',
	build: {
		outDir: process.env.HOST_OUT ?? '/tmp/hbfixture/host',
		emptyOutDir: true,
		target: 'es2022'
	},
	logLevel: 'warn'
});
