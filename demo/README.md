# Browser demo

Static page that loads public FHIRconnect examples (template + mappings + sample input), runs
`toFhir` or `toOpenEhr` in the browser, and shows JSON, FLAT (when emitted), diagnostics, and any
FHIR `text.div` narrative (sanitized).

The library under `packages/` does not import this folder.

## Run locally

```sh
deno task demo:serve
# open http://127.0.0.1:4173/
```

Or build only:

```sh
deno task demo:build
# serve demo/dist with any static file server
```

## Examples

Bundled under `examples/` from the repo's public Apache-2.0 goldens / staged mappings (see root
`NOTICE` and `fixtures/README.md`). Engine profiles: `spec` and `openfhir-compat`.

## GitHub Pages

`.github/workflows/pages.yml` builds `demo/dist` on pushes to `main` and deploys it (concurrency
group `pages`).

The build also renders two documentation pages into `demo/dist`:

- `profiles.html` from [docs/profiles.md](../docs/profiles.md)
- `divergences.html` from the engine options registry (same source as `docs/divergences.md`)

The demo header links to the README, `profiles.html`, and `divergences.html`; the circled (i) next
to **Engine profile** opens `profiles.html`.
