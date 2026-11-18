import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import { assembleScript, DECLARATIONS, fixLines, PAGE_LIB, scriptProblems } from './page-lib.ts';

/** Type-checks a script the way the runner does: strict, ES2023, body of an async function */
function typeErrors(code: string): string[] {
	const files = new Map([
		['/script.ts', `export default async function main(): Promise<unknown> {\n${code}\n}\n`],
		['/tools.d.ts', DECLARATIONS]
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

describe('page library', () => {
	test('is one line and type-checks with a typical plugin', () => {
		expect(PAGE_LIB.includes('\n')).toBe(false);
		const code = [
			"await page.goto('https://x.com/home');",
			"const response = await page.waitForResponse('**/HomeTimeline*', { timeout: 20000 });",
			'const data = await response.json();',
			"const cards = await page.getByRole('article').all();",
			'const texts: string[] = [];',
			'for (const card of cards.slice(0, input.count)) texts.push(await card.innerText());',
			"await page.getByRole('button', { name: 'Next' }).click();",
			"await page.locator('input[name=q]').fill('cats');",
			"await page.keyboard.press('Enter');",
			'await page.mouse.wheel(0, 2000);',
			'return { url: page.url(), data, texts };'
		].join('\n');
		expect(typeErrors(assembleScript(code, { count: 5 }, '{ count: number }'))).toEqual([]);
	});

	test('the unsupported Playwright surface is a type error, not a silent no-op', () => {
		const errors = typeErrors(assembleScript('await page.evaluate(() => document.cookie);', {}));
		expect(errors.join('\n')).toMatch(/evaluate/);
	});
});

describe('module scripts', () => {
	const module = [
		"import type { Ignored } from './nothing';",
		'type Input = { count?: number };',
		'export default async function run(page: Page, input: Input) {',
		"\tawait page.goto('https://example.com');",
		'\treturn { count: input.count ?? 1, url: page.url() };',
		'}'
	].join('\n');

	test('run with the page and the input, keeping their line numbers', () => {
		const script = assembleScript(module, { count: 2 }, '{ count?: number }');
		const lines = script.split('\n');
		expect(lines[4]).toBe("\tawait page.goto('https://example.com');");
		expect(lines[1]).toBe('');
		expect(typeErrors(script)).toEqual([]);
		expect(scriptProblems(module)).toEqual([]);
	});

	test('a parameter type that does not match the input schema is a type error', () => {
		const script = assembleScript(
			module.replace('{ count?: number }', '{ count: string }'),
			{},
			'{ count?: number }'
		);
		expect(typeErrors(script).length).toBeGreaterThan(0);
	});

	test('imports and other exports are refused', () => {
		expect(scriptProblems(`import { x } from 'y';\n${module}`)).toHaveLength(1);
		expect(scriptProblems('export const a = 1;\nreturn a;')).toHaveLength(1);
		expect(scriptProblems('return 1;')).toEqual([]);
	});
});

describe('line mapping', () => {
	test('script lines shift back by the library line; the library is named', () => {
		const text = [
			'script.ts:3:5 - error TS2339: Property x does not exist',
			'  hint: something about workspaces',
			'Warning: line 4 casts to `any`',
			'  at script.ts:1:900'
		].join('\n');
		expect(fixLines(text)).toBe(
			[
				'script.ts:2:5 - error TS2339: Property x does not exist',
				'Warning: line 3 casts to `any`',
				'  at page library'
			].join('\n')
		);
	});
});

describe('setInputFiles', () => {
	/** Runs the library (transpiled) against a fake `browser.op` that records the calls */
	function pageWith(answers: unknown[]) {
		const calls: Record<string, unknown>[] = [];
		const js = ts.transpileModule(`${PAGE_LIB}\nreturn page;`, {
			compilerOptions: { target: ts.ScriptTarget.ES2022 }
		}).outputText;
		const browser = {
			op: async (op: Record<string, unknown>) => {
				calls.push(op);
				return { value: answers.shift() ?? null, url: 'https://x.com/compose/post' };
			}
		};
		const page = new Function('browser', js)(browser) as {
			getByTestId(id: string): { setInputFiles(urls: string | string[]): Promise<void> };
		};
		return { page, calls };
	}

	test('sends URLs with the locator and calls again while the downloads are pending', async () => {
		const { page, calls } = pageWith([{ pending: true, received: 10 }, { pending: true }, null]);
		await page.getByTestId('fileInput').setInputFiles('https://cdn.example.com/a.jpg');
		expect(calls).toHaveLength(3);
		expect(calls[0]).toEqual({
			op: 'setInputFiles',
			urls: ['https://cdn.example.com/a.jpg'],
			locator: [['getByTestId', 'fileInput']]
		});
	});

	test('type-checks with a list of URLs and refuses other arguments', () => {
		const ok = "await page.locator('input[type=file]').setInputFiles(['https://a.example/1.jpg']);";
		expect(typeErrors(assembleScript(ok, {}))).toEqual([]);
		const wrong = "await page.locator('input[type=file]').setInputFiles({ name: 'a.jpg' });";
		expect(typeErrors(assembleScript(wrong, {})).length).toBeGreaterThan(0);
	});
});
