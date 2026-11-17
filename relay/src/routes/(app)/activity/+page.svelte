<script lang="ts">
	import { ActivityList, Boundary, Page, Section } from '#lib/components/app/index.ts';
	import { watchActivity } from '#lib/functions/activity.remote.ts';
</script>

<Page
	variant="detail"
	title="Activity"
	description="What the agent and you did, as metadata: never page content or what was typed. Kept 90 days."
>
	<Boundary>
		<Section variant="flush"><ActivityList items={await watchActivity()} /></Section>
	</Boundary>
</Page>
