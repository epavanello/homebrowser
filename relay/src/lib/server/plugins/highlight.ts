import { createHighlighterCore, type HighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

export type HighlightLang = 'typescript' | 'json';

let highlighter: Promise<HighlighterCore> | undefined;

/** One fine-grained highlighter per process: only two languages and two themes are loaded */
function load() {
	highlighter ??= createHighlighterCore({
		themes: [import('shiki/themes/github-light.mjs'), import('shiki/themes/github-dark.mjs')],
		langs: [import('shiki/langs/typescript.mjs'), import('shiki/langs/json.mjs')],
		engine: createJavaScriptRegexEngine()
	}).catch((cause) => {
		highlighter = undefined;
		throw cause;
	});
	return highlighter;
}

/**
 * Highlights `code` as HTML with both themes as CSS variables (`--shiki-light`, `--shiki-dark`),
 * so the browser picks one through the `.dark` class and no highlighter ships to the client.
 */
export async function highlight(code: string, lang: HighlightLang): Promise<string> {
	const shiki = await load();
	code = code.replace(/\n+$/, '');
	return shiki.codeToHtml(code, {
		lang,
		themes: { light: 'github-light', dark: 'github-dark' },
		defaultColor: false
	});
}
