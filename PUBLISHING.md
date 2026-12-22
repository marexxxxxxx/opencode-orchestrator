# Publishing `opencode-orchestrator-tui` to npm

The npm package name is **`opencode-orchestrator-tui`** (the plain name `opencode-orchestrator` already belongs to another project). The name was free on the public registry when this guide was written — re-check right before publishing:

```sh
npm view opencode-orchestrator-tui version   # should fail with 404 before the first publish
```

## One-time setup

1. Create an npm account at <https://www.npmjs.com/signup> (verify the email address).
2. Enable two-factor authentication (2FA) on the account. npm requires 2FA — or a granular access token with 2FA bypass — for `npm publish`.
3. Log in locally:

   ```sh
   npm login
   npm whoami   # should print your npm username
   ```

## First publish (manual)

From the repository root on `main`:

```sh
npm ci
npm run typecheck
npm test
npm pack --dry-run        # inspect the tarball contents (no assets/tests are shipped)
npm publish --access public
```

With 2FA enabled, npm asks for a one-time password (or pass `--otp=123456`). Alternatively use staged publishing:

```sh
npm stage publish         # upload to the staging area
npm stage list opencode-orchestrator-tui
npm stage approve <stage-id>   # requires 2FA
```

Verify the release:

```sh
npm view opencode-orchestrator-tui version dist.tarball
```

Then test installation on an OpenCode V2 machine:

```sh
opencode plugin add opencode-orchestrator-tui
opencode service restart
# restart the TUI, open /orchestrator
```

If something is wrong, patch and publish a new version (or deprecate the version with `npm deprecate`); avoid unpublishing within 72 hours unless necessary.

## Subsequent releases via GitHub Actions (trusted publishing)

The repository contains `.github/workflows/publish.yml`, which runs typecheck/tests and publishes on `v*` tags using npm **trusted publishing** (OIDC — no long-lived token in GitHub, automatic provenance, requires npm CLI ≥ 11.5.1 and Node ≥ 22.14 on the runner, which the workflow satisfies with Node 24).

After the first manual publish, register the trusted publisher once (needs a logged-in npm session with 2FA):

```sh
npm trust github opencode-orchestrator-tui \
  --file publish.yml \
  --repo marexxxxxxx/opencode-orchestrator \
  --allow-publish
```

Or via npmjs.com → package **opencode-orchestrator-tui** → **Settings** → **Trusted publishing** → GitHub Actions:

- Organization or user: `marexxxxxxx`
- Repository: `opencode-orchestrator`
- Workflow filename: `publish.yml`
- Allowed actions: allow direct `npm publish` (or stage-only if you prefer manual approval)

Then, for each release:

```sh
npm version patch   # or minor / major — updates package.json + lock and creates a v* tag
git push --follow-tags
```

The tag triggers `Publish to npm`. After trusted publishing works, restrict token access in the package settings (npmjs.com → package → Settings → Publishing access → require 2FA and disallow tokens).

## Notes

- `package.json` `repository.url` must stay `git+https://github.com/marexxxxxxx/opencode-orchestrator.git` for provenance / trusted publishing.
- `prepublishOnly` runs `tsc --noEmit` and the test suite before every `npm publish`.
- The README uses absolute `raw.githubusercontent.com` URLs for demo media so images and the demo GIF also render on npmjs.com.
- Do not publish under the plain `opencode-orchestrator` name: it is taken by a different project.
