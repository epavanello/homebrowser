import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import { assembleScript, DECLARATIONS, fixLines, PAGE_LIB } from './page-lib.ts';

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
