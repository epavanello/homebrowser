/**
 * Writes the generated files of `plugins/` (manifest JSON Schema, script types).
 *   pnpm --filter relay plugins:sdk
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sdkFiles } from '#lib/server/plugins/sdk-files.ts';

const folder = join(import.meta.dirname, '..', '..', 'plugins');
for (const [file, content] of Object.entries(sdkFiles())) {
	writeFileSync(join(folder, file), content);
	console.log(`wrote plugins/${file}`);
}
