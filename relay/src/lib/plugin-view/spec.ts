/**
 * Plugin views: how a plugin's result is shown in the chat (MCP App) and on the relay site.
 *
 * A view is optional. It is a tree of a few standard blocks (rendered with the app's own
 * components and theme), bound to fields of the result by paths. It contains no code: whoever
 * wrote the plugin (an agent, someone else) cannot run anything in the owner's chat.
 *
 * Values in blocks:
 * - a path: `$` (the current item), `$.author.name`, `$.media[0].url`, `$.media[*].url` (all);
 * - a template: text with `{$.path}` placeholders, e.g. `@{$.author.handle}`;
 * - anything else is literal text.
 * Inside `List.item` and `Table.columns`, `$` is the current element of the list.
 *
 * `checkView` verifies a view against the plugin's output schema before it is saved: every path
 * must exist there with a type the block can show. A mismatch is an error that names the block,
 * the path and what the schema has, so the author can fix it.
 */
import { z } from 'zod';

export const BLOCK_TYPES = [
	'Stack',
	'List',
	'Card',
	'With',
	'Header',
	'Text',
	'Images',
	'Stats',
	'Fields',
	'Table',
	'Badge',
	'Link'
] as const;

const value = z.string().min(1).max(500);
const label = z.string().min(1).max(80);
const pair = z.object({ label, value }).strict();

/** Icons a Stats item can carry (drawn by the panel; unknown names are rejected) */
export const STAT_ICONS = [
	'heart',
	'message',
	'repeat',
	'eye',
	'bookmark',
	'star',
	'quote',
	'share',
	'clock',
	'user',
	'tag',
	'trend',
	'download',
	'price'
] as const;
export type StatIcon = (typeof STAT_ICONS)[number];
const statItem = z.object({ label, value, icon: z.enum(STAT_ICONS).optional() }).strict();

export type Block =
	| { type: 'Stack'; direction?: 'column' | 'row'; children: Block[] }
	/**
	 * `children`: a path, in each item, to its replies (same shape): the list becomes a thread,
	 * replies indented under a rail that folds them; levels from `fold` (default 3) start folded.
	 * `highlight`: a boolean in each item; that item stands out and the branch to it opens.
	 */
	| {
			type: 'List';
			items: string;
			item: Block;
			empty?: string;
			children?: string;
			highlight?: string;
			fold?: number;
	  }
	| { type: 'Card'; variant?: 'default' | 'inset'; children: Block[] }
	/** `child` with `$` = `value`, shown only when `value` is present (a quoted post) */
	| { type: 'With'; value: string; child: Block }
	/** `link`: the item itself (a corner arrow); `profile`: who wrote it (avatar and name) */
	| {
			type: 'Header';
			title: string;
			subtitle?: string;
			image?: string;
			time?: string;
			link?: string;
			profile?: string;
	  }
	| { type: 'Text'; value: string; tone?: 'default' | 'muted' | 'strong' }
	/**
	 * `src` alone: a path to an image URL or a list of them. With `items` (a list of media),
	 * `src`, `video` (boolean: a play button) and `link` (opened on click) are read from each item.
	 */
	| {
			type: 'Images';
			src: string;
			items?: string;
			video?: string;
			link?: string;
			size?: 'sm' | 'md' | 'lg';
	  }
	| { type: 'Stats'; items: { label: string; value: string; icon?: StatIcon }[] }
	| { type: 'Fields'; items: { label: string; value: string }[] }
	| { type: 'Table'; rows: string; columns: { label: string; value: string }[] }
	| { type: 'Badge'; value: string }
	| { type: 'Link'; href: string; label?: string };

export const blockSchema: z.ZodType<Block> = z.lazy(() =>
	z.discriminatedUnion('type', [
		z
			.object({
				type: z.literal('Stack'),
				direction: z.enum(['column', 'row']).optional(),
				children: z.array(blockSchema).min(1).max(30)
			})
			.strict(),
		z
			.object({
				type: z.literal('List'),
				items: value,
				item: blockSchema,
				empty: z.string().max(200).optional(),
				children: value.optional(),
				highlight: value.optional(),
				fold: z.number().int().min(1).max(10).optional()
			})
			.strict(),
		z
			.object({
				type: z.literal('Card'),
				variant: z.enum(['default', 'inset']).optional(),
				children: z.array(blockSchema).min(1).max(30)
			})
			.strict(),
		z.object({ type: z.literal('With'), value, child: blockSchema }).strict(),
		z
			.object({
				type: z.literal('Header'),
				title: value,
				subtitle: value.optional(),
				image: value.optional(),
				time: value.optional(),
				link: value.optional(),
				profile: value.optional()
			})
			.strict(),
		z
			.object({
				type: z.literal('Text'),
				value,
				tone: z.enum(['default', 'muted', 'strong']).optional()
			})
			.strict(),
		z
			.object({
				type: z.literal('Images'),
				src: value,
				items: value.optional(),
				video: value.optional(),
				link: value.optional(),
				size: z.enum(['sm', 'md', 'lg']).optional()
			})
			.strict(),
		z.object({ type: z.literal('Stats'), items: z.array(statItem).min(1).max(12) }).strict(),
		z.object({ type: z.literal('Fields'), items: z.array(pair).min(1).max(40) }).strict(),
		z
			.object({ type: z.literal('Table'), rows: value, columns: z.array(pair).min(1).max(12) })
			.strict(),
		z.object({ type: z.literal('Badge'), value }).strict(),
		z.object({ type: z.literal('Link'), href: value, label: value.optional() }).strict()
	])
);

// ─── Paths and templates ────────────────────────────────────────────────────────────────

export type Segment = { key: string } | { index: number } | { all: true };

const PATH = /^\$((?:\.[A-Za-z_$][\w$-]*|\[(?:\d+|\*)\])*)$/;
const PLACEHOLDER = /\{(\$[^{}]*)\}/g;

export function parsePath(path: string): Segment[] | null {
	const match = PATH.exec(path);
	if (!match) return null;
	const segments: Segment[] = [];
	for (const part of match[1]!.matchAll(/\.([A-Za-z_$][\w$-]*)|\[(\d+|\*)\]/g)) {
		if (part[1] !== undefined) segments.push({ key: part[1] });
		else if (part[2] === '*') segments.push({ all: true });
		else segments.push({ index: Number(part[2]) });
	}
	return segments;
}

/** A value is a path (`$…`), a template (text with `{$…}`) or literal text */
export type ValueForm =
	| { kind: 'path'; path: string }
	| { kind: 'template'; parts: (string | { path: string })[] }
	| { kind: 'literal'; text: string };

export function valueForm(raw: string): ValueForm {
	if (raw.startsWith('$')) return { kind: 'path', path: raw };
	if (!/\{\$[^{}]*\}/.test(raw)) return { kind: 'literal', text: raw };
	const parts: (string | { path: string })[] = [];
	let last = 0;
	for (const match of raw.matchAll(PLACEHOLDER)) {
		if (match.index > last) parts.push(raw.slice(last, match.index));
		parts.push({ path: match[1]! });
		last = match.index + match[0].length;
	}
	if (last < raw.length) parts.push(raw.slice(last));
	return { kind: 'template', parts };
}

/** Reads a path from data; `[*]` gives an array of what follows it */
export function readPath(data: unknown, path: string): unknown {
	const segments = parsePath(path);
	if (!segments) return undefined;
	const walk = (current: unknown, at: number): unknown => {
		if (at === segments.length) return current;
		if (current === null || current === undefined) return undefined;
		const segment = segments[at]!;
		if ('all' in segment) {
			return Array.isArray(current) ? current.map((item) => walk(item, at + 1)) : undefined;
		}
		if ('index' in segment) {
			return Array.isArray(current) ? walk(current[segment.index], at + 1) : undefined;
		}
		return typeof current === 'object' && !Array.isArray(current)
			? walk((current as Record<string, unknown>)[segment.key], at + 1)
			: undefined;
	};
	return walk(data, 0);
}

/** A value as text for display (`''` when missing) */
export function readText(data: unknown, raw: string): string {
	const form = valueForm(raw);
	const show = (found: unknown) =>
		found === null || found === undefined || typeof found === 'object' ? '' : String(found);
	if (form.kind === 'literal') return form.text;
	if (form.kind === 'path') return show(readPath(data, form.path));
	return form.parts
		.map((part) => (typeof part === 'string' ? part : show(readPath(data, part.path))))
		.join('');
}

// ─── Checking a view against the output schema ─────────────────────────────────────────

type Schema = Record<string, unknown>;
type Kind = 'string' | 'number' | 'boolean' | 'null' | 'array' | 'object' | 'unknown';

const isObject = (item: unknown): item is Schema =>
	typeof item === 'object' && item !== null && !Array.isArray(item);

/** Follows local references (`#/$defs/Post`, `#/definitions/Post`), keeping sibling keys */
function deref(schema: Schema, root: Schema): Schema | null {
	let current = schema;
	for (let hops = 0; typeof current.$ref === 'string'; hops++) {
		const ref = current.$ref;
		if (!ref.startsWith('#') || hops > 32) return null;
		let target: unknown = root;
		for (const part of ref.slice(1).split('/').filter(Boolean)) {
			const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
			target = isObject(target) ? target[key] : undefined;
		}
		if (!isObject(target)) return null;
		const { $ref: _ref, ...siblings } = current;
		current = { ...target, ...siblings };
	}
	return current;
}

/**
 * The schema without its `null` option (`["string","null"]`, `anyOf: [T, {type: null}]`), with
 * local references followed
 */
function nonNull(raw: Schema, root: Schema): Schema | null {
	const schema = deref(raw, root);
	if (!schema) return null;
	if (Array.isArray(schema.type)) {
		const types = schema.type.filter((type) => type !== 'null');
		if (types.length === 1) return { ...schema, type: types[0] };
		return null;
	}
	for (const key of ['anyOf', 'oneOf'] as const) {
		const options = schema[key];
		if (Array.isArray(options)) {
			const rest = options.filter((option) => !(isObject(option) && option.type === 'null'));
			return rest.length === 1 && isObject(rest[0]) ? nonNull(rest[0], root) : null;
		}
	}
	return schema;
}

function kindOf(schema: Schema | null): Kind {
	if (!schema) return 'unknown';
	if (Array.isArray(schema.enum) || 'const' in schema) return 'string';
	switch (schema.type) {
		case 'string':
			return 'string';
		case 'number':
		case 'integer':
			return 'number';
		case 'boolean':
		case 'null':
		case 'array':
		case 'object':
			return schema.type;
		default:
			return isObject(schema.properties) ? 'object' : 'unknown';
	}
}

const describe = (kind: Kind) => (kind === 'unknown' ? 'no declared type' : kind);

type Resolved = { schema: Schema | null; kind: Kind; many: boolean };

/** Follows a path in the schema, or says where it stops */
function resolve(scope: Schema, path: string, root: Schema): Resolved | string {
	const segments = parsePath(path);
	if (!segments) return `"${path}" is not a path (use $, $.field, $.list[0], $.list[*].field).`;
	let current: Schema | null = scope;
	let many = false;
	let walked = '$';
	for (const segment of segments) {
		const here: Schema | null = current ? nonNull(current, root) : null;
		const kind = kindOf(here);
		if ('key' in segment) {
			if (kind !== 'object' || !here) {
				return `${walked} is ${describe(kind)} in the output schema, so it has no field "${segment.key}".`;
			}
			const properties: Schema = isObject(here.properties) ? here.properties : {};
			const next: unknown = properties[segment.key];
			if (!isObject(next)) {
				const known = Object.keys(properties);
				return `${walked}.${segment.key} is not in the output schema${known.length ? ` (fields of ${walked}: ${known.join(', ')})` : ''}.`;
			}
			current = next;
			walked += `.${segment.key}`;
		} else {
			if (kind !== 'array' || !here) {
				return `${walked} is ${describe(kind)} in the output schema, not an array.`;
			}
			current = isObject(here.items) ? here.items : null;
			if ('all' in segment) {
				if (many) return `${path}: only one [*] per path.`;
				many = true;
				walked += '[*]';
			} else walked += `[${segment.index}]`;
		}
	}
	const schema = current ? nonNull(current, root) : null;
	return { schema, kind: kindOf(schema), many };
}

const SCALARS: Kind[] = ['string', 'number', 'boolean'];

export type ViewCheck = { ok: true; view: Block } | { ok: false; problems: string[] };

/**
 * Checks a view: its shape (only known blocks and fields) and its alignment with the output
 * schema. Returns every problem found, each prefixed with where it is (`view.item.children[1]`).
 */
export function checkView(raw: unknown, outputSchema: unknown): ViewCheck {
	const parsed = blockSchema.safeParse(raw);
	if (!parsed.success) {
		return {
			ok: false,
			problems: parsed.error.issues.slice(0, 20).map((issue) => {
				const where = [
					'view',
					...issue.path.map((p) => (typeof p === 'number' ? `[${p}]` : `.${String(p)}`))
				]
					.join('')
					.replace(/\.\[/g, '[');
				const message =
					issue.code === 'invalid_union' && issue.path.at(-1) === 'type'
						? `unknown block (available: ${BLOCK_TYPES.join(', ')})`
						: issue.message;
				return `${where}: ${message}`;
			})
		};
	}
	if (!isObject(outputSchema)) {
		return {
			ok: false,
			problems: ['A view needs an outputSchema: the view is checked against it.']
		};
	}

	const root: Schema = outputSchema;
	const problems: string[] = [];
	let nodes = 0;

	const scalar = (scope: Schema, raw: string, where: string) => {
		const form = valueForm(raw);
		const paths =
			form.kind === 'path'
				? [form.path]
				: form.kind === 'template'
					? form.parts.flatMap((part) => (typeof part === 'string' ? [] : [part.path]))
					: [];
		for (const path of paths) {
			const found = resolve(scope, path, root);
			if (typeof found === 'string') problems.push(`${where}: ${found}`);
			else if (found.many)
				problems.push(`${where}: ${path} gives a list; use it in Images, or a List.`);
			else if (!SCALARS.includes(found.kind)) {
				problems.push(
					`${where}: ${path} is ${describe(found.kind)} in the output schema; this field shows text, numbers or booleans.`
				);
			}
		}
	};

	const list = (scope: Schema, path: string, where: string): Schema | null => {
		if (!path.startsWith('$')) {
			problems.push(`${where}: "${path}" must be a path to an array, e.g. $.items.`);
			return null;
		}
		const found = resolve(scope, path, root);
		if (typeof found === 'string') {
			problems.push(`${where}: ${found}`);
			return null;
		}
		if (found.kind !== 'array' || found.many) {
			problems.push(
				`${where}: ${path} is ${describe(found.kind)} in the output schema, not an array.`
			);
			return null;
		}
		const items = found.schema && isObject(found.schema.items) ? found.schema.items : null;
		if (!items) {
			problems.push(`${where}: ${path} is an array without "items" in the output schema.`);
			return null;
		}
		return items;
	};

	const visit = (block: Block, scope: Schema, where: string, depth: number) => {
		nodes += 1;
		if (depth > 12) {
			problems.push(`${where}: nested too deep (at most 12 levels).`);
			return;
		}
		switch (block.type) {
			case 'Stack':
			case 'Card':
				block.children.forEach((child, i) =>
					visit(child, scope, `${where}.children[${i}]`, depth + 1)
				);
				return;
			case 'List': {
				const items = list(scope, block.items, `${where}.items`);
				if (!items) return;
				visit(block.item, items, `${where}.item`, depth + 1);
				if (block.children) {
					// Replies are drawn with the same item block: their schema must fit it too
					const replies = list(items, block.children, `${where}.children`);
					if (replies) visit(block.item, replies, `${where}.item (for children)`, depth + 1);
				}
				if (block.highlight) {
					const found = block.highlight.startsWith('$')
						? resolve(items, block.highlight, root)
						: null;
					if (typeof found === 'string') problems.push(`${where}.highlight: ${found}`);
					else if (!found || found.kind !== 'boolean' || found.many) {
						problems.push(
							`${where}.highlight: must be a path to a boolean of each item (true: the item to bring forward).`
						);
					}
				}
				return;
			}
			case 'With': {
				if (!block.value.startsWith('$')) {
					problems.push(
						`${where}.value: "${block.value}" must be a path to an object, e.g. $.quoted.`
					);
					return;
				}
				const found = resolve(scope, block.value, root);
				if (typeof found === 'string') problems.push(`${where}.value: ${found}`);
				else if (found.kind !== 'object' || found.many || !found.schema) {
					problems.push(
						`${where}.value: ${block.value} is ${describe(found.kind)} in the output schema, not an object.`
					);
				} else visit(block.child, found.schema, `${where}.child`, depth + 1);
				return;
			}
			case 'Table': {
				const rows = list(scope, block.rows, `${where}.rows`);
				if (rows)
					block.columns.forEach((column, i) =>
						scalar(rows, column.value, `${where}.columns[${i}].value`)
					);
				return;
			}
			case 'Header':
				scalar(scope, block.title, `${where}.title`);
				for (const key of ['subtitle', 'time', 'link', 'profile'] as const) {
					const field = block[key];
					if (field) scalar(scope, field, `${where}.${key}`);
				}
				if (block.image) images(scope, block.image, `${where}.image`, false);
				return;
			case 'Images': {
				if (!block.items) {
					images(scope, block.src, `${where}.src`, true);
					for (const key of ['video', 'link'] as const) {
						if (block[key]) {
							problems.push(
								`${where}.${key}: needs "items" (the list of media), read for each item.`
							);
						}
					}
					return;
				}
				const media = list(scope, block.items, `${where}.items`);
				if (!media) return;
				images(media, block.src, `${where}.src`, false);
				if (block.link) scalar(media, block.link, `${where}.link`);
				if (block.video) {
					const found = block.video.startsWith('$') ? resolve(media, block.video, root) : null;
					if (typeof found === 'string') problems.push(`${where}.video: ${found}`);
					else if (!found || found.kind !== 'boolean' || found.many) {
						problems.push(
							`${where}.video: must be a path to a boolean of each item (true: a video, shown with a play button).`
						);
					}
				}
				return;
			}
			case 'Text':
				scalar(scope, block.value, `${where}.value`);
				return;
			case 'Badge': {
				// One badge, or one per element of a list of strings ($.tags[*])
				const found = block.value.startsWith('$') ? resolve(scope, block.value, root) : null;
				if (found && typeof found !== 'string' && found.many) {
					if (!SCALARS.includes(found.kind)) {
						problems.push(
							`${where}.value: ${block.value} is a list of ${describe(found.kind)}; badges show text.`
						);
					}
				} else scalar(scope, block.value, `${where}.value`);
				return;
			}
			case 'Link':
				scalar(scope, block.href, `${where}.href`);
				if (block.label) scalar(scope, block.label, `${where}.label`);
				return;
			case 'Stats':
			case 'Fields':
				block.items.forEach((item, i) => scalar(scope, item.value, `${where}.items[${i}].value`));
				return;
		}
	};

	const images = (scope: Schema, raw: string, where: string, allowList: boolean) => {
		if (!raw.startsWith('$')) {
			problems.push(
				`${where}: "${raw}" must be a path to an image URL (string) or a list of them.`
			);
			return;
		}
		const found = resolve(scope, raw, root);
		if (typeof found === 'string') {
			problems.push(`${where}: ${found}`);
			return;
		}
		const ok =
			(found.kind === 'string' && (allowList || !found.many)) ||
			(allowList &&
				found.kind === 'array' &&
				!found.many &&
				kindOf(
					found.schema && isObject(found.schema.items) ? nonNull(found.schema.items, root) : null
				) === 'string');
		if (!ok) {
			problems.push(
				`${where}: ${raw} is ${found.many ? `a list of ${describe(found.kind)}` : describe(found.kind)} in the output schema; it must be an image URL (string)${allowList ? ' or a list of them' : ''}.`
			);
		}
	};

	visit(parsed.data, outputSchema, 'view', 0);
	if (nodes > 200) problems.push('view: too many blocks (at most 200).');
	return problems.length ? { ok: false, problems } : { ok: true, view: parsed.data };
}

/**
 * A JSON Schema for some data, read from the data itself: a view written for data the agent
 * prepared (`plugin_present`) is checked against it, like a plugin's view against its output
 * schema. Arrays merge the shapes of their elements; a field that is sometimes missing or
 * null is nullable; text and numbers mixed in one field show as text.
 */
export function schemaOfData(data: unknown): Schema {
	type Shape = {
		type?: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'mixed';
		nullable?: boolean;
		properties?: Map<string, Shape>;
		items?: Shape;
	};
	const scalars = ['string', 'number', 'boolean'];

	const merge = (a: Shape, b: Shape): Shape => {
		const nullable = a.nullable || b.nullable;
		if (!a.type) return { ...b, nullable };
		if (!b.type) return { ...a, nullable };
		if (a.type !== b.type) {
			const text = scalars.includes(a.type) && scalars.includes(b.type);
			return { type: text ? 'string' : 'mixed', nullable };
		}
		if (a.type === 'array') return { type: 'array', nullable, items: merge(a.items!, b.items!) };
		if (a.type === 'object') {
			const properties = new Map(a.properties);
			for (const [key, field] of b.properties!) {
				const known = properties.get(key);
				properties.set(key, known ? merge(known, field) : field);
			}
			return { type: 'object', nullable, properties };
		}
		return { type: a.type, nullable };
	};

	const shapeOf = (value: unknown, depth: number): Shape => {
		if (value === null || value === undefined) return { nullable: true };
		if (depth > 12) return { type: 'mixed' };
		if (Array.isArray(value)) {
			let items: Shape = {};
			for (const item of value.slice(0, 200)) items = merge(items, shapeOf(item, depth + 1));
			return { type: 'array', items };
		}
		if (typeof value === 'object') {
			const properties = new Map<string, Shape>();
			for (const [key, field] of Object.entries(value).slice(0, 200)) {
				properties.set(key, shapeOf(field, depth + 1));
			}
			return { type: 'object', properties };
		}
		const type = typeof value;
		return type === 'string' || type === 'number' || type === 'boolean'
			? { type }
			: { type: 'mixed' };
	};

	const toSchema = (shape: Shape): Schema => {
		if (!shape.type) return shape.nullable ? { type: 'null' } : {};
		if (shape.type === 'mixed') return {};
		const schema: Schema = { type: shape.nullable ? [shape.type, 'null'] : shape.type };
		if (shape.properties) {
			// No prototype: a field named like an Object method is just a field
			const properties: Schema = Object.create(null);
			for (const [key, field] of shape.properties) properties[key] = toSchema(field);
			schema.properties = properties;
		}
		if (shape.items) schema.items = toSchema(shape.items);
		return schema;
	};

	return toSchema(shapeOf(data, 0));
}

/**
 * Every image URL the view would show for `data`, so the relay can turn them into signed
 * links through itself (the chat loads images from the relay only).
 */
export function viewImages(view: Block, data: unknown): string[] {
	const found = new Set<string>();
	const add = (raw: unknown) => {
		if (typeof raw === 'string') found.add(raw);
		else if (Array.isArray(raw))
			for (const item of raw) if (typeof item === 'string') found.add(item);
	};
	const visit = (block: Block, scope: unknown) => {
		switch (block.type) {
			case 'Stack':
			case 'Card':
				for (const child of block.children) visit(child, scope);
				return;
			case 'List': {
				let budget = 400;
				const walk = (items: unknown, level: number) => {
					if (!Array.isArray(items) || level > 12) return;
					for (const item of items.slice(0, 200)) {
						if (budget-- <= 0) return;
						visit(block.item, item);
						if (block.children) walk(readPath(item, block.children), level + 1);
					}
				};
				walk(readPath(scope, block.items), 0);
				return;
			}
			case 'With': {
				const inner = readPath(scope, block.value);
				if (inner !== null && inner !== undefined) visit(block.child, inner);
				return;
			}
			case 'Header':
				if (block.image) add(readPath(scope, block.image));
				return;
			case 'Images': {
				if (!block.items) {
					add(readPath(scope, block.src));
					return;
				}
				const media = readPath(scope, block.items);
				if (Array.isArray(media)) {
					for (const item of media.slice(0, 20)) add(readPath(item, block.src));
				}
				return;
			}
			default:
				return;
		}
	};
	visit(view, data);
	return [...found];
}

/** What `plugin_run` sends the chat panel (`structuredContent`) */
/** Where plugin_run puts the panel's payload in the tool result's _meta (app only, not the model) */
export const VIEW_META_KEY = 'homebrowser/view';

export type ViewPayload = {
	/** `version`: `v3` or `community v1` */
	plugin: { name: string; version: string; title: string };
	status: 'completed' | 'failed' | 'paused' | 'unavailable';
	/** null: the plugin declares no view (the panel says so politely) */
	view: Block | null;
	data: unknown;
	/** Image URL in the data → signed URL through the relay; images not listed are not shown */
	images: Record<string, string>;
	/** Why there is nothing to show (failed, paused) */
	message?: string;
	/** Data the agent prepared (`plugin_present`), not a run's result as it came */
	byAgent?: boolean;
};
