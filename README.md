# Fresh Cap

Fresh Cap is a self-hosted fork of [Cap](https://github.com/CapSoftware/Cap)
for recording, editing, and sharing screen videos.

- Use direct SAML sign-in and SCIM provisioning for your workspace.
- Connect your own OpenAI-compatible transcription endpoint for recording and API transcripts.
- Use the developer API without prepaid credits, with operator-configurable request limits.

Get started with the [self-hosting guide](apps/web/content/docs/self-hosting.mdx).
The upstream project provides the original desktop and iOS clients. The source
license and copyright notices are in [LICENSE](LICENSE).

## Fresh Cap Release Branch

Fresh Cap releases use the `fresh` branch. Sync the fork’s `main` with
`CapSoftware/Cap`, then rebase before each release:

```bash
git fetch origin main fresh
git switch fresh
git rebase origin/main
git push --force-with-lease origin fresh
```

Use the exact version from a published [upstream Cap release](https://github.com/CapSoftware/Cap/releases).
The rebased source must include the upstream release commit and declare that
same desktop version. Run the workflow on `fresh` so successive releases share
build caches:

```bash
version=0.6.3 # Use the upstream release version that matches the rebased source.
gh workflow run publish.yml --repo misfitdev/fresh-cap --ref fresh -f "fresh_version=$version"
```

For a review release, use the desktop source version with a `-preview.N` suffix.
The source version must be newer than the latest published upstream release.
For example, use `0.7.0-preview.1` when `fresh` declares `0.7.0` and the latest
upstream release is `0.6.3`. Increment `N` for later review builds of that version.

The workflow publishes review builds as GitHub prereleases and prepares
stable builds as drafts. Both include a macOS disk image for Apple Silicon,
a Windows x64 installer, checksums, and an `images.json` manifest
that pins the web and media-server images in GHCR. The workflow also uploads
`deployment-manifest` as a run artifact once both images are ready, so
deployment testing can start while the desktop jobs finish. Set both GHCR
packages to public for anonymous deployment pulls.

Desktop builds upload a `desktop-inputs-<target>` artifact for each platform.
If an installer fails after compilation succeeds, rerun its packaging job
from the same workflow run to reuse those inputs.

For web-only changes, run **Docker Build Web** on `fresh`. Supply a new
image tag and the published desktop version to keep on the download page.
You can keep deploying the existing media-server image.

```bash
gh workflow run docker-build-web.yml --repo misfitdev/fresh-cap --ref fresh \
  -f tag=0.6.4-preview.3-web.1 -f fresh_desktop_version=0.6.4-preview.3
```

Fresh Cap installers install **Cap** with a separate app profile. Set your
self-hosted server in **Settings → General** before signing in. Install updates
manually from Fresh Cap releases. The Windows installer is unsigned.

The release workflow requires a Developer ID Application certificate and an
App Store Connect team API key from the signing team's Apple account. Configure
these GitHub Actions secrets before dispatching a release.

| Secret | Value |
| --- | --- |
| `APPLE_CERTIFICATE` | Base64-encoded password-protected `.p12` containing the Developer ID Application certificate and private key |
| `APPLE_CERTIFICATE_PASSWORD` | Password for the `.p12` export |
| `APPLE_API_KEY` | App Store Connect team API key ID |
| `APPLE_API_ISSUER` | App Store Connect issuer ID |
| `APPLE_API_KEY_FILE` | Contents of the App Store Connect team API key `.p8` file |

CI checks the app signature and verifies the stapled notarization tickets for
the app and disk image before uploading the macOS installer.

## Why Cap

- **Record, edit, share.** Capture your screen, camera, and microphone, then share a link or export a finished video.
- **Instant Mode for speed.** Upload while recording and get a shareable link the moment you stop.
- **Studio Mode for polish.** Record locally, edit with backgrounds, zooms, trimming, captions, and export controls.
- **A native desktop app.** Cap runs on macOS, Windows, and Linux, with a web dashboard for viewing, sharing, and managing recordings.
- **Own your storage.** Use Cap Cloud, connect your own S3-compatible bucket, keep recordings local, or self-host the full platform.
- **Privacy by default.** Share publicly or privately, add passwords, use your own domain, or keep sensitive recordings off hosted infrastructure.
- **Async collaboration.** Comments, reactions, transcripts, viewer analytics, and team workspaces keep feedback attached to the video.
- **Cap AI.** Generate titles, summaries, clickable chapters, captions, and transcripts automatically.
- **Move from Loom.** Import existing Loom videos into Cap and keep your library in one place.

## Recording Modes

| Mode | Best for | How it works |
| --- | --- | --- |
| Instant Mode | Fast feedback, bug reports, async updates | Cap uploads while you record, then gives you a share link as soon as recording stops. |
| Studio Mode | Product demos, tutorials, launches, client work | Cap records locally, opens the editor, and lets you export or share a polished video. |

## Data Ownership

Cap is designed for people and teams who do not want their recording workflow locked inside a black box.

- Use Cap Cloud for the fastest hosted experience.
- Connect AWS S3, Cloudflare R2, Backblaze B2, MinIO, Wasabi, or another S3-compatible provider.
- Serve share pages from your own domain.
- Self-host Cap Web, the API, database, media server, and object storage with Docker Compose.
- Point Cap Desktop at your self-hosted instance from `Settings > Cap Server URL`.

## Get Started

For most users, the fastest path is:

1. Download Cap for macOS, Windows, or Linux from [cap.so/download](https://cap.so/download).
2. Sign in or create an account.
3. Choose Instant Mode or Studio Mode.
4. Record your first Cap.
5. Share the link, export the file, or keep it local.

The full product docs live at [cap.so/docs](https://cap.so/docs).

## Self-Hosting

The fastest way to self-host Cap Web is Docker Compose:

```bash
git clone https://github.com/misfitdev/fresh-cap.git
cd fresh-cap
docker compose up -d --build
```

Cap will be available at `http://localhost:3000`.

Login links appear in the service logs when email is not configured:

```bash
docker compose logs cap-web
```

### Deployment Options

| Method | Best for |
| --- | --- |
| Docker Compose | VPS, home servers, and any Docker-capable host |
| Coolify | Self-hosted PaaS deployments with `docker-compose.coolify.yml` |


For production, configure public URLs and replace the default secrets before exposing the deployment to the internet:

```bash
CAP_URL=https://cap.yourdomain.com
S3_PUBLIC_URL=https://s3.yourdomain.com
```

See the [self-hosting guide](https://cap.so/docs/self-hosting) for email setup, AI providers, SSL, storage, production hardening, and troubleshooting.

For single-owner instances behind an authenticating reverse proxy, see
[trusted-proxy authentication](docs/trusted-proxy-auth.md) for the required shared
secret, proxy hardening, and how to trigger sign-in without a built-in login button.

## Local Development

Cap is a Turborepo monorepo. The desktop app is native Rust with a [GPUI](https://www.gpui.rs/) interface, the web app is Next.js with Drizzle and MySQL, and recording, rendering, and export live in shared Rust crates.

Requirements:

- Node.js 24 or newer
- Bun 1.4.4
- Rust via [rustup](https://rustup.rs). The workspace pins 1.88; the desktop app pins its own toolchain, which rustup installs on first build.
- Docker for MySQL, MinIO, and local services

Install and set up the repo:

```bash
bun install
bun run env-setup
bun run cap-setup
```

Common commands:

| Command | Purpose |
| --- | --- |
| `bun run dev` | Start the full local development stack |
| `bun run dev:web` | Start the web app without the desktop app |
| `bun run dev:desktop` | Build and run the desktop app, rebuilding on save on macOS |
| `bun run build` | Build the workspace |
| `bun run gpui:build <target>` | Build and package a desktop release for a Rust target triple |
| `bun run lint` | Run Biome linting |
| `bun run format` | Format with Biome |
| `bun run typecheck` | Run TypeScript project references |
| `cargo test -p <crate>` | Run Rust tests for a crate |

Database commands:

| Command | Purpose |
| --- | --- |
| `bun run db:generate` | Generate database artifacts |
| `bun run db:push` | Push schema changes |
| `bun run db:studio` | Open Drizzle Studio |

## Repository Map

| Path | What lives there |
| --- | --- |
| `apps/desktop-gpui` | The Cap desktop app: native Rust and GPUI for macOS, Windows, and Linux |
| `apps/web` | Next.js web app for marketing, docs, dashboard, sharing, API routes, and auth |
| `apps/cli` | Rust CLI |
| `apps/media-server` | Media processing service used by the web app |
| `apps/discord-bot` | Discord integration |
| `packages/database` | Drizzle schema and database access |
| `packages/ui` | Shared React UI |
| `packages/web-backend` | Backend service layer |
| `packages/web-domain` | Web domain models and types |
| `packages/env` | Environment validation |
| `packages/sdk-embed` | Embed SDK |
| `packages/sdk-recorder` | Recorder SDK |
| `crates/*` | Recording, capture, camera, audio, encoding, rendering, muxing, export, and test crates |
| `scripts/*` | Setup, analytics, build, and maintenance tooling |
| `infra/*` | Infrastructure configuration |

The web API uses Effect and `@effect/platform` HTTP APIs. Desktop capture and export paths are backed by Rust crates for fast recording, rendering, and platform-specific media access.

## Analytics

Cap uses [Tinybird](https://www.tinybird.co) for viewer telemetry dashboards. Set `TINYBIRD_ADMIN_TOKEN` or `TINYBIRD_TOKEN` before running analytics commands.

| Command | Purpose |
| --- | --- |
| `bun run analytics:setup` | Deploy Tinybird datasources and pipes from `scripts/analytics/tinybird` |
| `bun run analytics:check` | Validate that the Tinybird workspace matches the app expectations |

`analytics:setup` can remove Tinybird resources outside the checked-in analytics configuration. Use it only against the workspace you intend to manage from this repo.

## Contributing

Cap is built in public. Issues, pull requests, design feedback, bug reports, docs fixes, and bounties are welcome.

- Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.
- Mark your pull request **Ready for review** to run the full engine and recording checks and performance tests that apply to your changes.
- Join the community on [Discord](https://cap.link/discord).
- Check open bounties on [Algora](https://console.algora.io/org/CapSoftware/bounties?status=open).

## License

Portions of this software are licensed as follows:

- Code in the `cap-camera*` and `scap-*` crate families is licensed under the MIT License. See [licenses/LICENSE-MIT](https://github.com/CapSoftware/Cap/blob/main/licenses/LICENSE-MIT).
- Third-party components are licensed under the original license provided by their owner.
- All other content not mentioned above is available under the AGPLv3 license as defined in [LICENSE](https://github.com/CapSoftware/Cap/blob/main/LICENSE).
