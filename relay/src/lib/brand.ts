/** Product name and taglines (single source) */
export const brand = {
	name: 'Homebrowser',
	tagline: 'A real browser on your own computers, for your AI agent.',
	description:
		'Homebrowser gives Claude and any MCP client a real Chrome on your own computers. The agent works alone; you step in for logins, captchas and payments.',
	/** The public repository: source, deployment guide, community plugins */
	repository: 'https://github.com/epavanello/homebrowser',
	/** The daemon's published Docker image (`.github/workflows/daemon-image.yml`) */
	daemonImage: 'ghcr.io/epavanello/homebrowser-daemon:latest'
} as const;

/** Links into the repository on GitHub (default branch) */
export const repo = {
	plugins: `${brand.repository}/tree/main/plugins`,
	pluginGuide: `${brand.repository}/blob/main/plugins/README.md#publish-a-plugin`,
	plugin: (name: string) => `${brand.repository}/tree/main/plugins/${name}`,
	profile: (handle: string) => `https://github.com/${handle}`
} as const;
