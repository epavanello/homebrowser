# Agent guidelines

## Git workflow

- Unless the user explicitly asks otherwise, commit and push directly to `main` on the remote
  (`git push origin HEAD:main`). Do not create a feature branch or a pull request for each change.
- Before pushing, run the checks that cover the change (`pnpm check`, `pnpm lint`, `pnpm test`)
  and push only when they pass.
- If the push is rejected because `main` moved, fetch and rebase onto `origin/main`, then push
  again. Never force-push `main`.

## Project

- Monorepo (pnpm workspace): `relay/` (SvelteKit, public, VPS), `daemon/` (Node 24, the browser
  at home), `protocol/` (wire types shared by both). Read `docs/architecture.md` first.
- The relay follows Toolkien's conventions (`#lib/...` imports with extensions, remote functions
  with a guard first, `$app/env/private` for env vars declared in `src/env.ts`, pages compose
  components from `#lib/components/app`, all UI text in English).
- The daemon runs TypeScript natively (Node 24 type stripping): no enums, no parameter
  properties, `import type` for types, `.ts` extensions in imports.
- Security invariants (do not weaken without the owner asking):
  - the guard (`daemon/src/guard.ts`) decides what needs approval, never the model; there is no
    approve tool;
  - secrets typed by the owner never reach the model (`daemon/src/secrets.ts`);
  - the daemon opens no port; the relay never logs page content, typed text or tokens.
- End-to-end check: `daemon/scripts/smoke.ts` against a running relay + daemon.
