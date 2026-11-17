/**
 * Builds the chat panel (MCP App) into ONE self-contained HTML file, served by the MCP server
 * as the `ui://homebrowser/live.html` resource (`src/lib/server/mcp/app.ts` imports it raw).
 */
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { copyFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const outDir = resolve(import.meta.dirname, 'node_modules/.app-build');

export default defineConfig({
	root: resolve(import.meta.dirname, 'src/app'),
	plugins: [
		tailwindcss(),
		svelte({ compilerOptions: { runes: true, experimental: { async: true } } }),
		viteSingleFile(),
		{
			name: 'homebrowser-app-output',
			closeBundle() {
				copyFileSync(
					resolve(outDir, 'index.html'),
					resolve(import.meta.dirname, 'src/lib/server/mcp/app.generated.html')
				);
			}
		}
	],
	build: { outDir, emptyOutDir: true, target: 'es2022', reportCompressedSize: false },
	logLevel: 'warn'
});
