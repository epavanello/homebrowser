/**
 * Placeholder data from an output schema, for plugins that have a view but no example: the
 * plugin page still shows the shape of their cards. Values are guessed from field names
 * (`name`, `title`, `createdAt`, `likes`, …) and types; images are left out (there is nothing
 * to show), lists get three items, recursion stops after one level.
 */
type Schema = Record<string, unknown>;

const isObject = (value: unknown): value is Schema =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const NAMES = ['Ada Rivers', 'Sam Okoro', 'Lena Park'];
const TITLES = [
	'A quiet morning in the hills',
	'Notes from a weekend build',
	'What we learned shipping v2'
];
const TEXTS = [
	'A short sample text, standing in for the real content this plugin returns.',
	'Placeholder text: run the plugin to see real results here.',
	'Sample data generated from the output schema.'
];

function pick<T>(list: T[], index: number): T {
	return list[index % list.length]!;
}

function stringFor(key: string, index: number, schema: Schema): string | null {
	const k = key.toLowerCase();
	if (/avatar|image|icon|thumb|preview|photo|picture|poster|logo/.test(k)) return null;
	if (/^(created|updated|published|posted)|date|time|at$/.test(k)) {
		return new Date(Date.UTC(2026, 0, 15, 9 + index * 3, 30)).toISOString();
	}
	if (/url|link|href|website/.test(k)) return `https://example.com/item/${index + 1}`;
	if (/handle|username|user$|login/.test(k)) return pick(['ada', 'sam.okoro', 'lena'], index);
	if (/author|name|owner|by$/.test(k)) return pick(NAMES, index);
	if (/title|headline|subject|label/.test(k)) return pick(TITLES, index);
	if (/domain|host|site/.test(k)) return 'example.com';
	if (/price|amount|cost/.test(k)) return `€${(19.9 + index * 10).toFixed(2)}`;
	if (/^id$|_id$|Id$/.test(key)) return String(1000 + index);
	if (typeof schema.format === 'string' && schema.format === 'date-time') {
		return new Date(Date.UTC(2026, 0, 15, 9 + index)).toISOString();
	}
	return pick(TEXTS, index);
}

function numberFor(key: string, index: number, integer: boolean): number {
	const k = key.toLowerCase();
	if (/percent|ratio/.test(k)) return 92 - index * 3;
	if (/views|impressions/.test(k)) return 12400 + index * 3100;
	if (/like|score|vote|star/.test(k)) return 340 + index * 120;
	if (/price|amount|cost/.test(k)) return 19.9 + index * 10;
	const value = 12 + index * 7;
	return integer ? Math.round(value) : value;
}

function resolve(schema: unknown, root: Schema): unknown {
	let current = schema;
	for (let hops = 0; isObject(current) && typeof current.$ref === 'string' && hops < 8; hops++) {
		let target: unknown = root;
		for (const part of current.$ref.replace(/^#\/?/, '').split('/').filter(Boolean)) {
			target = isObject(target) ? target[part] : undefined;
		}
		current = target;
	}
	return current;
}

export function sampleFromSchema(schema: unknown): unknown {
	const root = isObject(schema) ? schema : {};
	const seen = new Map<unknown, number>();

	const make = (raw: unknown, key: string, index: number, depth: number): unknown => {
		const node = resolve(raw, root);
		if (!isObject(node) || depth > 8) return null;
		// A schema met again (recursion: a quoted post in a post) stops at its second level
		const visits = seen.get(node) ?? 0;
		if (visits > 1) return null;
		seen.set(node, visits + 1);
		try {
			if ('const' in node) return node.const;
			if (Array.isArray(node.enum)) return node.enum[index % node.enum.length] ?? null;
			if ('default' in node && node.type !== 'object' && node.type !== 'array') return node.default;
			const options = (node.anyOf ?? node.oneOf) as unknown[] | undefined;
			if (Array.isArray(options)) {
				const usable = options.filter((option) => resolve(option, root) !== undefined);
				const nonNull = usable.find((option) => {
					const resolved = resolve(option, root);
					return !(isObject(resolved) && resolved.type === 'null');
				});
				// Nested alternatives (a quoted post) appear on the first item only
				if (depth > 0 && index > 0 && usable.length !== (nonNull ? 1 : 0)) return null;
				return nonNull ? make(nonNull, key, index, depth + 1) : null;
			}
			const types = Array.isArray(node.type) ? node.type : [node.type];
			const type = types.find((t) => t !== 'null') ?? (node.properties ? 'object' : undefined);
			switch (type) {
				case 'object': {
					const out: Record<string, unknown> = {};
					const properties = isObject(node.properties) ? node.properties : {};
					for (const [name, child] of Object.entries(properties)) {
						out[name] = make(child, name, index, depth + 1);
					}
					return out;
				}
				case 'array': {
					const k = key.toLowerCase();
					if (/tags|labels|categories|keywords/.test(k)) return ['sample', 'preview'].slice(0, 2);
					const count = /media|images|photos/.test(k) ? 0 : depth === 1 ? 3 : 2;
					return Array.from({ length: count }, (_, i) => make(node.items, key, i, depth + 1));
				}
				case 'string':
					return stringFor(key, index, node);
				case 'integer':
					return numberFor(key, index, true);
				case 'number':
					return numberFor(key, index, false);
				case 'boolean':
					return false;
				default:
					return null;
			}
		} finally {
			seen.set(node, visits);
		}
	};

	return make(schema, '', 0, 0);
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z$/;

/**
 * An example's dates moved forward together so the newest is `lead` ms before `now`: an example
 * written months ago still reads "1h", "2h" in the preview, with the same gaps between items.
 */
export function freshDates(data: unknown, now = Date.now(), lead = 40 * 60_000): unknown {
	let newest = -Infinity;
	const scan = (value: unknown): void => {
		if (typeof value === 'string' && ISO_DATE.test(value)) {
			newest = Math.max(newest, Date.parse(value));
		} else if (Array.isArray(value)) value.forEach(scan);
		else if (isObject(value)) Object.values(value).forEach(scan);
	};
	scan(data);
	if (!Number.isFinite(newest)) return data;
	const shift = now - lead - newest;
	const move = (value: unknown): unknown => {
		if (typeof value === 'string' && ISO_DATE.test(value)) {
			return new Date(Date.parse(value) + shift).toISOString();
		}
		if (Array.isArray(value)) return value.map(move);
		if (isObject(value)) {
			return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, move(item)]));
		}
		return value;
	};
	return move(data);
}
