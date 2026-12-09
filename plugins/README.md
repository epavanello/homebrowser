# Community plugins

Every folder here is a plugin that ships with Homebrowser: a script that does a whole task on a
site (read a feed, search, extract a list) in one call and returns JSON. Every relay has them,
enabled, as soon as it is deployed. Owners can disable any of them, or **fork** one: their agent
(or they, on the plugin page) saves a version with the same name, kept in their relay's
database. The community version keeps running until they activate their fork, and comes back
when they delete it.

```
plugins/
  plugin.schema.json      generated: the JSON Schema of plugin.json (editors check it as you type)
  sdk.d.ts                generated: the types of `page` (a subset of Playwright)
  tsconfig.json           type-checks the scripts (editor and `pnpm --filter relay check`)
  x.home-timeline/
    plugin.json           manifest: name, title, description, hosts, schemas, view, example
    script.ts             the code
    media/                images of the example (optional)
```

## Publish a plugin

1. Make it work on your relay first: ask your agent to write it (`script_run` to try,
   `plugin_save` to keep it), with an output schema and a view. Run it a few times. To pick
   locators, `browser_inspect` on a ref of the page view lists them checked on the live page
   (unique or not, and the repeated item to loop over); `page.responses()` shows the JSON APIs
   the site calls, often simpler to read than the page.
2. Copy it here as a folder named after the plugin (`site.task`, lowercase):
   - `plugin.json`: start from an existing one. Keep `"$schema": "../plugin.schema.json"` so your
     editor flags mistakes. `version` starts at 1; bump it in every pull request that changes the
     plugin.
   - `script.ts`: the code as a module, typed against `sdk.d.ts`:

     ```ts
     type Input = { count?: number };

     export default async function run(page: Page, input: Input) {
       await page.goto("https://example.com/feed");
       // …
       return { items };
     }
     ```

     The parameter type must accept what the input schema allows (it is checked when the plugin
     runs). Only `import type` is allowed: scripts run in a sandbox with `page` and nothing else.
     A plugin saved by an agent (the body of the function) works too: wrap it in this function.

   - `example`: an **invented** result (two or three items, fictional people and text, never
     your real data) that matches the output schema. The plugin page and the directory draw it
     with the view. Its images are files in `media/` (`"avatar": "media/avatar-1.svg"`; svg,
     png, jpg or webp, at most 200 KB each).
   - `prompts`: a few things to ask an agent that would use the plugin.
   - `draft: true` for a plugin not yet tested end to end (typically one that posts or uploads):
     owners get it switched off, see it marked "Draft", and the public directory leaves it out.
     Remove the flag (and bump `version`) once it has been tested with a test account.
3. Check it: `pnpm --filter relay test` (manifest, schemas, view, example, script types) and
   `pnpm --filter relay check`.
4. Open a pull request. Say what the plugin reads or does on the site, and whether it needs the
   owner to be logged in.

## Rules

- Read only by default. A plugin that acts (posts, buys, books, sends, deletes) says so in its
  description; the daemon's guard asks the owner before each such step anyway.
- A plugin that acts validates its input first and fails with a message naming what is wrong
  and what is allowed, before touching the page (`relay/src/lib/server/plugins/plugin-inputs.spec.ts`
  checks it), and offers `dryRun` (fill everything, do not post).
- Files to upload are public https URLs in the input; `locator.setInputFiles(urls)` makes the
  daemon download them (images and videos only) and set them on the `<input type=file>`. An
  agent with a local file stages it first with the `file_stage` tool, which returns such a URL.
- Declare every host the script opens or whose images the view shows; nothing else is reachable.
- Return what callers need, not everything the site sends: every field costs tokens on every run.
- No secrets, no tracking, no calls to third parties (the sandbox has no network anyway).

## Generated files

`plugin.schema.json` and `sdk.d.ts` are generated from the relay's sources
(`relay/src/lib/plugins/manifest.ts`, `relay/src/lib/server/plugins/page-lib.ts`). After
changing those, run `pnpm --filter relay plugins:sdk`; a test fails when they are stale.
