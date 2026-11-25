import { describe, expect, test } from 'vitest';
import { checkView, readText, schemaOfData, viewImages } from './spec.ts';

const output = {
	type: 'object',
	properties: {
		items: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					author: {
						type: 'object',
						properties: {
							handle: { type: 'string' },
							name: { type: 'string' },
							avatar: { type: ['string', 'null'] }
						}
					},
					text: { type: 'string' },
					createdAt: { type: 'string', format: 'date-time' },
					url: { type: 'string' },
					metrics: {
						type: 'object',
						properties: { likes: { type: 'integer' }, views: { type: ['integer', 'null'] } }
					},
					media: {
						type: 'array',
						items: {
							type: 'object',
							properties: {
								url: { type: 'string' },
								video: { type: 'boolean' },
								page: { type: 'string' }
							}
						}
					},
					tags: { type: 'array', items: { type: 'string' } }
				}
			}
		},
		cursor: { anyOf: [{ type: 'string' }, { type: 'null' }] }
	}
};

const feed = {
	type: 'List',
	items: '$.items',
	item: {
		type: 'Card',
		children: [
			{
				type: 'Header',
				title: '$.author.name',
				subtitle: '@{$.author.handle}',
				image: '$.author.avatar',
				time: '$.createdAt',
				link: '$.url'
			},
			{ type: 'Text', value: '$.text' },
			{ type: 'Images', src: '$.media[*].url' },
			{ type: 'Stats', items: [{ label: 'Likes', value: '$.metrics.likes', icon: 'heart' }] }
		]
	}
};

describe('plugin views', () => {
	test('a view aligned with the output schema passes', () => {
		expect(checkView(feed, output)).toMatchObject({ ok: true });
	});

	test('stat icons come from a fixed set', () => {
		const result = checkView(
			{ type: 'Stats', items: [{ label: 'Likes', value: '$.title', icon: 'rocket' }] },
			output
		);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.problems[0]).toMatch(/^view\.items\[0\]\.icon: /);
	});

	test('no output schema, no view', () => {
		expect(checkView(feed, null)).toEqual({
			ok: false,
			problems: ['A view needs an outputSchema: the view is checked against it.']
		});
	});

	test('unknown blocks and fields are refused by name', () => {
		const result = checkView({ type: 'Map', from: '$.a' }, output);
		expect(result.ok).toBe(false);
		if (!result.ok)
			expect(result.problems.join('\n')).toMatch(/view\.type: unknown block \(available: Stack/);
		const extra = checkView({ type: 'Text', value: '$.cursor', color: 'red' }, output);
		expect(extra.ok).toBe(false);
	});

	test('paths that do not match the schema say what the schema has', () => {
		const result = checkView(
			{
				type: 'List',
				items: '$.items',
				item: {
					type: 'Stack',
					children: [
						{ type: 'Text', value: '$.txt' },
						{ type: 'Text', value: '$.author' },
						{ type: 'Images', src: '$.text.url' },
						{ type: 'Text', value: '$.tags' }
					]
				}
			},
			output
		);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.problems).toEqual([
			'view.item.children[0].value: $.txt is not in the output schema (fields of $: author, text, createdAt, url, metrics, media, tags).',
			'view.item.children[1].value: $.author is object in the output schema; this field shows text, numbers or booleans.',
			'view.item.children[2].src: $.text is string in the output schema, so it has no field "url".',
			'view.item.children[3].value: $.tags is array in the output schema; this field shows text, numbers or booleans.'
		]);
	});

	test('a list must point to an array', () => {
		const result = checkView(
			{ type: 'List', items: '$.cursor', item: { type: 'Text', value: '$' } },
			output
		);
		expect(result).toEqual({
			ok: false,
			problems: ['view.items: $.cursor is string in the output schema, not an array.']
		});
	});

	test('values: paths, templates and literal text', () => {
		const data = { author: { handle: 'shadcn', name: 'shadcn' }, metrics: { likes: 372 } };
		expect(readText(data, '@{$.author.handle}')).toBe('@shadcn');
		expect(readText(data, '$.metrics.likes')).toBe('372');
		expect(readText(data, 'Likes')).toBe('Likes');
		expect(readText(data, '$.missing')).toBe('');
	});

	test('images the view shows, for the relay to sign', () => {
		const data = {
			items: [
				{
					author: { avatar: 'https://pbs.twimg.com/a.jpg' },
					media: [{ url: 'https://pbs.twimg.com/1.jpg' }]
				},
				{ author: { avatar: null }, media: [] }
			]
		};
		expect(
			viewImages(checkView(feed, output).ok ? (feed as never) : (null as never), data)
		).toEqual(['https://pbs.twimg.com/a.jpg', 'https://pbs.twimg.com/1.jpg']);
	});

	test('local $ref and recursive definitions are followed', () => {
		const withDefs = {
			type: 'object',
			properties: { posts: { type: 'array', items: { $ref: '#/$defs/Post' } } },
			$defs: {
				Post: {
					type: 'object',
					properties: {
						text: { type: 'string' },
						author: { $ref: '#/$defs/Author' },
						quoted: { anyOf: [{ $ref: '#/$defs/Post' }, { type: 'null' }] }
					}
				},
				Author: { type: 'object', properties: { name: { type: 'string' } } }
			}
		};
		const view = {
			type: 'List',
			items: '$.posts',
			item: {
				type: 'Stack',
				children: [
					{ type: 'Text', value: '$.author.name' },
					{ type: 'Text', value: '$.quoted.author.name' },
					{ type: 'Text', value: '$.quoted.quoted.text' }
				]
			}
		};
		expect(checkView(view, withDefs)).toMatchObject({ ok: true });
		const wrong = checkView(
			{ ...view, item: { type: 'Text', value: '$.author.handle' } },
			withDefs
		);
		expect(wrong).toEqual({
			ok: false,
			problems: [
				'view.item.value: $.author.handle is not in the output schema (fields of $.author: name).'
			]
		});
	});
});

describe('media, profiles and badge lists', () => {
	const card = (child: unknown) => ({ type: 'List', items: '$.items', item: child });

	test('Images read per item: src, video and link', () => {
		const view = card({
			type: 'Images',
			items: '$.media',
			src: '$.url',
			video: '$.video',
			link: '$.page'
		});
		expect(checkView(view, output)).toMatchObject({ ok: true });
		const data = {
			items: [{ media: [{ url: 'https://a/1.jpg', video: true }, { url: 'https://a/2.jpg' }] }]
		};
		expect(viewImages(view as never, data)).toEqual(['https://a/1.jpg', 'https://a/2.jpg']);
	});

	test('video must be a boolean of each item, and needs items', () => {
		const wrong = checkView(
			card({ type: 'Images', items: '$.media', src: '$.url', video: '$.page' }),
			output
		);
		expect(wrong.ok).toBe(false);
		if (!wrong.ok) expect(wrong.problems[0]).toMatch(/video: must be a path to a boolean/);
		const loose = checkView(card({ type: 'Images', src: '$.media[*].url', video: '$.x' }), output);
		expect(loose.ok).toBe(false);
		if (!loose.ok) expect(loose.problems[0]).toMatch(/video: needs "items"/);
	});

	test('Header profile and Badge lists', () => {
		const view = card({
			type: 'Stack',
			children: [
				{
					type: 'Header',
					title: '$.author.name',
					link: '$.url',
					profile: 'https://x.com/{$.author.handle}'
				},
				{ type: 'Badge', value: '$.tags[*]' }
			]
		});
		expect(checkView(view, output)).toMatchObject({ ok: true });
		const media = checkView(card({ type: 'Badge', value: '$.media[*]' }), output);
		expect(media.ok).toBe(false);
	});
});

describe('threads (List with children)', () => {
	const threadSchema = {
		type: 'object',
		properties: { comments: { type: 'array', items: { $ref: '#/$defs/comment' } } },
		$defs: {
			comment: {
				type: 'object',
				properties: {
					author: { type: 'string' },
					body: { type: 'string' },
					avatar: { type: ['string', 'null'] },
					focused: { type: 'boolean' },
					replies: { type: 'array', items: { $ref: '#/$defs/comment' } }
				}
			}
		}
	};
	const thread = {
		type: 'List',
		items: '$.comments',
		children: '$.replies',
		highlight: '$.focused',
		item: {
			type: 'Stack',
			children: [
				{ type: 'Header', title: '$.author', image: '$.avatar' },
				{ type: 'Text', value: '$.body' }
			]
		}
	};

	test('replies of the same shape, a boolean highlight', () => {
		expect(checkView(thread, threadSchema)).toMatchObject({ ok: true });
		const wrong = checkView({ ...thread, highlight: '$.body', children: '$.author' }, threadSchema);
		expect(wrong.ok).toBe(false);
		if (!wrong.ok) {
			expect(wrong.problems.join('\n')).toMatch(/children: \$\.author is string/);
			expect(wrong.problems.join('\n')).toMatch(/highlight: must be a path to a boolean/);
		}
	});

	test('images deep in the replies are signed too', () => {
		const data = {
			comments: [
				{ avatar: 'https://a/1.png', replies: [{ avatar: 'https://a/2.png', replies: [] }] }
			]
		};
		expect(viewImages(thread as never, data)).toEqual(['https://a/1.png', 'https://a/2.png']);
	});
});

describe('nested values (With)', () => {
	const schema = {
		type: 'object',
		properties: {
			text: { type: 'string' },
			quoted: { anyOf: [{ $ref: '#/$defs/Post' }, { type: 'null' }] },
			count: { type: 'integer' }
		},
		$defs: { Post: { type: 'object', properties: { text: { type: 'string' } } } }
	};
	test('With scopes a child to an optional object', () => {
		const view = {
			type: 'With',
			value: '$.quoted',
			child: { type: 'Card', variant: 'inset', children: [{ type: 'Text', value: '$.text' }] }
		};
		expect(checkView(view, schema)).toMatchObject({ ok: true });
		expect(checkView({ ...view, value: '$.count' }, schema)).toEqual({
			ok: false,
			problems: ['view.value: $.count is number in the output schema, not an object.']
		});
	});
});

describe('views of prepared data (schemaOfData)', () => {
	const data = {
		items: [
			{ title: 'Golf', price: 12500, photos: ['https://img/1.jpg'], km: null },
			{ title: 'Polo', price: '9.900 €', photos: [], km: 80000, dealer: { name: 'Auto Srl' } }
		]
	};
	test('arrays merge their elements; mixed scalars are text, missing values nullable', () => {
		expect(schemaOfData(data)).toEqual({
			type: 'object',
			properties: {
				items: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							title: { type: 'string' },
							price: { type: 'string' },
							photos: { type: 'array', items: { type: 'string' } },
							km: { type: ['number', 'null'] },
							dealer: { type: 'object', properties: { name: { type: 'string' } } }
						}
					}
				}
			}
		});
	});
	test('a view is checked against the data it shows', () => {
		const table = {
			type: 'Table',
			rows: '$.items',
			columns: [
				{ label: 'Car', value: '$.title' },
				{ label: 'Km', value: '$.km' },
				{ label: 'Dealer', value: '$.dealer.name' }
			]
		};
		expect(checkView(table, schemaOfData(data))).toMatchObject({ ok: true });
		expect(
			checkView({ ...table, columns: [{ label: 'Year', value: '$.year' }] }, schemaOfData(data))
		).toMatchObject({ ok: false, problems: [expect.stringContaining('fields of $: title')] });
	});
});
