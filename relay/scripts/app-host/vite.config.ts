import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
	root: import.meta.dirname,
	build: { outDir: '/tmp/hbfixture/host', emptyOutDir: true, target: 'es2022' },
	logLevel: 'warn'
});
void resolve;
