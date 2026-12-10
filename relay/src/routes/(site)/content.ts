import Bot from '@lucide/svelte/icons/bot';
import Box from '@lucide/svelte/icons/box';
import Boxes from '@lucide/svelte/icons/boxes';
import Eye from '@lucide/svelte/icons/eye';
import Fingerprint from '@lucide/svelte/icons/fingerprint';
import Globe from '@lucide/svelte/icons/globe';
import KeyRound from '@lucide/svelte/icons/key-round';
import Laptop from '@lucide/svelte/icons/laptop';
import MessageSquare from '@lucide/svelte/icons/message-square';
import MonitorSmartphone from '@lucide/svelte/icons/monitor-smartphone';
import PanelsTopLeft from '@lucide/svelte/icons/panels-top-left';
import ShieldAlert from '@lucide/svelte/icons/shield-alert';
import ShieldCheck from '@lucide/svelte/icons/shield-check';
import Unplug from '@lucide/svelte/icons/unplug';
import { brand, repo } from '#lib/brand.ts';
import type { Feature, Question, SiteLink, Step } from '#lib/components/site/index.ts';
import type { PluginCategory } from '#lib/plugins/manifest.ts';

/**
 * The landing's copy, in one place: the page composes it, `llms.txt` and the JSON-LD reuse it.
 */

export const LICENSE = 'AGPL-3.0';

/** The site's navigation: sections of the landing (from any page) and the plugin directory */
export const links: SiteLink[] = [
	{ label: 'How it works', href: '/#how' },
	{ label: 'Plugins', href: '/directory' },
	{ label: 'Security', href: '/#security' },
	{ label: 'Connect', href: '/#connect' },
	{ label: 'FAQ', href: '/#faq' }
];

/** Where "Get Homebrowser" leads: how to run a relay and a daemon */
export const GET_STARTED = '/#how';

export const hero = {
	eyebrow: 'Self-hosted · MCP',
	title: 'A real browser on your own computers, for your AI agent',
	description:
		'Claude, or any MCP client, drives Chrome on your machines with your logins and your IP. It works on its own; you step in only for logins, captchas and payments, from the live view on any screen.',
	note: 'Your relay, your machines: Linux and macOS, native or Docker.'
};

export const steps: Step[] = [
	{
		title: 'Run your relay',
		description:
			'Deploy it on a server you control with Docker Compose. It is the public half: the MCP server, passkey sign-in, approvals and the live view.'
	},
	{
		title: 'Start a daemon on each machine',
		description:
			'A native service or a Docker container runs Chrome with a persistent profile and dials out to your relay. Nothing on your network listens.'
	},
	{
		title: 'Connect your agent',
		description:
			"Add the relay's MCP URL as a custom connector, sign in, pick the machine it starts on, and ask."
	}
];

export const features: Feature[] = [
	{
		icon: Globe,
		title: 'A real browser',
		description:
			'Google Chrome on your own machine, with its cookies, logins and IP address. Sites see you, not a datacenter.'
	},
	{
		icon: Bot,
		title: 'It works on its own',
		description:
			'Navigate, read, click, type, fill forms and switch tabs. Every action returns the updated page, so the agent always knows where it is.'
	},
	{
		icon: MonitorSmartphone,
		title: 'You step in when needed',
		description:
			'Logins, captchas, payments: take over in the live view from your phone or desktop, then hand control back. The agent waits.'
	},
	{
		icon: MessageSquare,
		title: 'Right in the chat',
		description:
			'Clients with MCP Apps show the live view and approval cards inside the conversation. Every other client gets a link to your relay.'
	},
	{
		icon: Laptop,
		title: 'Several machines',
		description:
			'One account, as many machines as you like. Each client works on one of them and switches when you ask.'
	},
	{
		icon: Boxes,
		title: 'Native or Docker',
		description:
			'Run the daemon as a light native service with the Chrome you have, or in an isolated container.'
	}
];

export const security: Feature[] = [
	{
		icon: ShieldCheck,
		title: 'A guard decides, not the model',
		description:
			'Clicks that pay, buy, book, send or delete are parked on your machine until you approve. Approving runs exactly that action, once. The agent has no way to approve.'
	},
	{
		icon: KeyRound,
		title: 'Secrets never reach the model',
		description:
			'The agent cannot type passwords, card numbers or one-time codes. When you type them, they are redacted from what it reads and masked in screenshots.'
	},
	{
		icon: Unplug,
		title: 'Nothing exposed at home',
		description:
			'Daemons dial out to your relay over an encrypted WebSocket with a per-machine token. No open port, no VPN.'
	},
	{
		icon: Fingerprint,
		title: 'Only who you invite',
		description:
			'You own the relay and sign in with a passkey. Nobody can sign up: share it with friends by invitation link, each with their own machines. Clients connect through OAuth 2.1 with PKCE.'
	}
];

/** The community plugins: the landing's section and the public directory (`/directory`) */
export const plugins = {
	eyebrow: 'Community plugins',
	title: 'Plugins your agent can use on day one',
	description:
		'A plugin does a whole task on a site in one call and shows the result as cards, right in the chat. Every relay ships the community ones, enabled: install Homebrowser and just ask.',
	directory: {
		eyebrow: 'Plugin directory',
		title: 'Community plugins, ready when you install',
		description:
			'Read a feed, search, pull a list: each plugin does the whole task on a site in one call and shows the result as cards in the chat. Every Homebrowser relay ships them, and your agent finds them on its own.',
		seoTitle: 'Community plugins for your AI agent',
		seoDescription:
			'Plugins that let Claude and any MCP client read feeds, search and pull lists from real sites in one call, with results drawn as cards in the chat. Open source, sandboxed, ready on every Homebrowser relay.'
	},
	/** How plugins stay safe: the directory's strip */
	safety: [
		{
			icon: Box,
			title: 'Runs in a sandbox',
			description:
				'The script has no network, files or environment. Its only tool is the page, and every call goes to the daemon on your machine.'
		},
		{
			icon: ShieldAlert,
			title: 'The guard still asks',
			description:
				'Paying, buying, booking, sending or deleting pauses the run until you approve, exactly as for the agent’s own clicks.'
		},
		{
			icon: Eye,
			title: 'Read-only by default',
			description:
				'Community plugins read. One that acts says so, and each declares its sites: nothing else is reachable.'
		},
		{
			icon: PanelsTopLeft,
			title: 'Cards are data, not code',
			description:
				'Views are checked blocks, never scripts. Images load from your relay only: the panel contacts no third party.'
		}
	] satisfies Feature[],
	publish: {
		title: 'Publish your plugin',
		description:
			'Your agent already writes plugins on your relay. Copy one into plugins/, add an invented example, open a pull request: every Homebrowser relay gets it.',
		steps: [
			'Make it work on your relay',
			'Copy it into plugins/ with an example',
			'Open a pull request'
		],
		guide: repo.pluginGuide,
		folder: repo.plugins
	},
	install: {
		title: 'Run it in your own browser',
		description:
			'Deploy your relay, start a daemon on your computer and connect your agent. This plugin is already there, enabled, with your logins.'
	}
};

/** Readable names of the categories (`#lib/plugins/manifest.ts`) */
export const categoryLabels: Record<PluginCategory, string> = {
	social: 'Social',
	news: 'News',
	shopping: 'Shopping',
	travel: 'Travel',
	work: 'Work',
	developer: 'Developer',
	media: 'Media',
	finance: 'Finance',
	other: 'Other'
};

export const connect = {
	mcpUrl: 'https://relay.example.com/mcp',
	claudeCode: 'claude mcp add --transport http homebrowser https://relay.example.com/mcp',
	clients: [
		'Claude on the web, desktop and mobile: Settings → Connectors → Add custom connector, paste the URL, Connect.',
		'Claude Code: add the server, then run /mcp to sign in.',
		'Any MCP client with Streamable HTTP and OAuth 2.1 works the same way.'
	]
};

export const faq: Question[] = [
	{
		question: `What is ${brand.name}?`,
		answer: `${brand.name} is a self-hosted MCP server that lets AI agents such as Claude use a real Chrome browser on your own computers. A relay on your server talks to the agent; a daemon on each machine runs the browser.`
	},
	{
		question: 'Can the agent pay or buy things on its own?',
		answer:
			'No. A guard in the daemon, not the model, recognises payments, purchases, bookings, messages and deletions and parks them until you approve, on your relay or in the chat.'
	},
	{
		question: 'Does the AI see my passwords?',
		answer:
			'No. The agent cannot type passwords, card numbers or one-time codes: it asks you to take over. What you type is redacted from everything the agent reads.'
	},
	{
		question: 'Do I need to open ports on my network?',
		answer:
			'No. Each daemon connects out to your relay over an encrypted WebSocket. Nothing on your network accepts incoming connections.'
	},
	{
		question: 'Which AI clients work with it?',
		answer:
			'Any MCP client with Streamable HTTP and OAuth 2.1, including Claude on the web, desktop and mobile and Claude Code. Clients with MCP Apps show the live view and approvals inside the chat.'
	},
	{
		question: 'Which computers can run the browser?',
		answer:
			'Linux (arm64 and amd64) and macOS, as a native service with the installed Chrome, or in Docker on Linux. The relay runs on any server with Docker.'
	}
];

/** Structured data of the landing: the product, the site and its questions */
export const jsonLd = (origin: string): Record<string, unknown>[] => [
	{
		'@context': 'https://schema.org',
		'@type': 'SoftwareApplication',
		name: brand.name,
		description: brand.description,
		applicationCategory: 'DeveloperApplication',
		operatingSystem: 'Linux, macOS',
		url: `${origin}/`,
		image: `${origin}/og.png`,
		license: `https://spdx.org/licenses/${LICENSE}.html`,
		offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
		featureList: [...features, ...security].map((item) => item.title)
	},
	{
		'@context': 'https://schema.org',
		'@type': 'WebSite',
		name: brand.name,
		url: `${origin}/`,
		description: brand.description,
		inLanguage: 'en'
	},
	{
		'@context': 'https://schema.org',
		'@type': 'FAQPage',
		mainEntity: faq.map((item) => ({
			'@type': 'Question',
			name: item.question,
			acceptedAnswer: { '@type': 'Answer', text: item.answer }
		}))
	}
];

type DirectoryItem = {
	name: string;
	title: string;
	description: string;
	category: PluginCategory;
	version: number;
	author: { name: string; github?: string };
	hosts: string[];
};

const pluginLd = (origin: string, plugin: DirectoryItem) => ({
	'@type': 'SoftwareSourceCode',
	name: plugin.name,
	headline: plugin.title,
	description: plugin.description,
	url: `${origin}/directory/${plugin.name}`,
	codeRepository: repo.plugin(plugin.name),
	programmingLanguage: 'TypeScript',
	version: String(plugin.version),
	genre: categoryLabels[plugin.category],
	license: `https://spdx.org/licenses/${LICENSE}.html`,
	author: {
		'@type': 'Person',
		name: plugin.author.name,
		...(plugin.author.github ? { url: repo.profile(plugin.author.github) } : {})
	},
	isPartOf: { '@type': 'SoftwareApplication', name: brand.name, url: `${origin}/` }
});

const breadcrumbs = (origin: string, trail: { name: string; path: string }[]) => ({
	'@context': 'https://schema.org',
	'@type': 'BreadcrumbList',
	itemListElement: [{ name: brand.name, path: '/' }, ...trail].map((item, index) => ({
		'@type': 'ListItem',
		position: index + 1,
		name: item.name,
		item: `${origin}${item.path}`
	}))
});

/** Structured data of the directory: a collection of source code, and where it sits */
export const directoryJsonLd = (
	origin: string,
	items: DirectoryItem[]
): Record<string, unknown>[] => [
	{
		'@context': 'https://schema.org',
		'@type': 'CollectionPage',
		name: plugins.directory.seoTitle,
		description: plugins.directory.seoDescription,
		url: `${origin}/directory`,
		inLanguage: 'en',
		isPartOf: { '@type': 'WebSite', name: brand.name, url: `${origin}/` },
		mainEntity: {
			'@type': 'ItemList',
			numberOfItems: items.length,
			itemListElement: items.map((plugin, index) => ({
				'@type': 'ListItem',
				position: index + 1,
				url: `${origin}/directory/${plugin.name}`,
				name: plugin.title
			}))
		}
	},
	breadcrumbs(origin, [{ name: 'Plugins', path: '/directory' }])
];

/** Structured data of one plugin's page */
export const pluginJsonLd = (origin: string, plugin: DirectoryItem): Record<string, unknown>[] => [
	{ '@context': 'https://schema.org', ...pluginLd(origin, plugin) },
	breadcrumbs(origin, [
		{ name: 'Plugins', path: '/directory' },
		{ name: plugin.name, path: `/directory/${plugin.name}` }
	])
];
