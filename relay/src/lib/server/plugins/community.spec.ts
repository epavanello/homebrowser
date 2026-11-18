import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import { MAX_MEDIA_BYTES } from '#lib/plugins/manifest.ts';
import { communityPlugins, folderProblems, type CommunityFolder } from './community.ts';
import { assembleScript, DECLARATIONS } from './page-lib.ts';
import { schemaToType } from './schemas.ts';
import { sdkFiles, WEB_GLOBALS } from './sdk-files.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..', 'plugins');

const folders = readdirSync(ROOT).filter((entry) => statSync(join(ROOT, entry)).isDirectory());

function readFolder(folder: string): CommunityFolder {
	const dir = join(ROOT, folder);
	const read = (file: string) => {
		try {
			return readFileSync(join(dir, file), 'utf8');
		} catch {
			return undefined;
		}
	};
	let media: string[] = [];
	try {
		media = readdirSync(join(dir, 'media'));
	} catch {
		// no example images
	}
	return {
		folder,
		manifest: JSON.parse(read('plugin.json') ?? 'null'),
		code: read('script.ts'),
		media: Object.fromEntries(media.map((file) => [`media/${file}`, file]))
	};
}

/** Type-checks the script as the runner gets it (strict, ES2023, the page API, no DOM) */
function typeErrors(script: string): string[] {
	const files = new Map([
		['/script.ts', `export default async function main(): Promise<unknown> {\n${script}\n}\n`],
		['/tools.d.ts', `${DECLARATIONS}\n${WEB_GLOBALS}`]
	]);
	const options: ts.CompilerOptions = {
		target: ts.ScriptTarget.ES2023,
		module: ts.ModuleKind.ESNext,
		lib: ['lib.es2023.d.ts'],
		types: [],
		strict: true,
		noEmit: true,
		skipLibCheck: true
	};
	const host = ts.createCompilerHost(options);
	const read = host.getSourceFile;
	host.getSourceFile = (name, language) => {
		const text = files.get(name);
		return text !== undefined ? ts.createSourceFile(name, text, language) : read(name, language);
	};
	const program = ts.createProgram([...files.keys()], options, host);
	return ts
		.getPreEmitDiagnostics(program)
		.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
}

describe('community plugins', () => {
	test('the generated files of plugins/ are up to date (pnpm --filter relay plugins:sdk)', () => {
		for (const [file, content] of Object.entries(sdkFiles())) {
			expect(readFileSync(join(ROOT, file), 'utf8'), file).toBe(content);
		}
	});

	test('the relay bundles every folder', () => {
		expect(folders.length).toBeGreaterThan(0);
		expect([...communityPlugins().keys()].sort()).toEqual([...folders].sort());
	});

	test.each(folders)('%s passes every check', (folder) => {
		const found = readFolder(folder);
		expect(folderProblems(found).problems).toEqual([]);
		for (const file of Object.keys(found.media)) {
			expect(statSync(join(ROOT, folder, file)).size, file).toBeLessThanOrEqual(MAX_MEDIA_BYTES);
		}
	});

	test.each(folders)('%s type-checks as the runner runs it', (folder) => {
		const plugin = communityPlugins().get(folder)!;
		const { inputSchema, example } = plugin.manifest;
		const script = assembleScript(plugin.code, example?.input ?? {}, schemaToType(inputSchema));
		expect(typeErrors(script)).toEqual([]);
	});

	test('bundled example images are data URLs', () => {
		for (const plugin of communityPlugins().values()) {
			for (const url of Object.values(plugin.media)) expect(url).toMatch(/^data:image\//);
		}
	});
});
