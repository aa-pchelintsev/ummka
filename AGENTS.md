# AGENTS.md

Read [README.md](README.md). In the full workspace, see the [product requirements](../docs/product.md).

Follow the [design system](docs/design.md) when designing, building, or reviewing the interface.

## Stack

- Use Tauri 2 with a Rust host, React and TypeScript for the UI, and SQLite for local history. Connect to Mattermost over REST v4 and WebSocket.
- Build the UI with Vite and package it with the Tauri CLI in GitHub Actions. Pin toolchain versions and commit the JavaScript and Cargo lockfiles.
- Use Vitest and React Testing Library for UI tests and `cargo test` for Rust. Verify native interactions on the target OS and measure performance in release builds.

## Supported platforms

- Ship features for macOS (Apple Silicon), Linux (amd64 deb for updated Ubuntu 24.04, Linux Mint 22 Cinnamon and 22.3 MATE) and Android (ARM64). Windows and iOS are planned. Desktop includes Linux. Keep shared behavior in one implementation and isolate OS integrations.
- Own Linux coverage in the feature PR. Add shared tests for common behavior. `make check-js` runs the full UI suite with the Linux target as well as the default configuration. Use `TAURI_ENV_PLATFORM=linux npm exec -- vitest run --environment jsdom src/path/to/file.test.tsx` for focused checks. Cover changed Linux integrations in `make check-linux` or the installed Debian package checks. Include Linux evidence and any unverified native behavior in the PR when platform behavior differs.
- Both `linux` and `macos` are required checks. Linux CI installs and exercises the deb. Use `no-desktop/release/vX.Y.Z` for version bumps. Only PRs from `no-desktop/` branches in this repository skip the two native desktop jobs. Shared UI tests still run. Pushes to master and release tags run both jobs. For changes to packaging, profile location or storage format, [test an in-place Linux upgrade](docs/releasing.md#testing-changes-to-linux-installation-and-storage) in the same PR. Do not defer Linux feature testing to release time.

## Development workflow

- Plan implementation epics by architectural layer, in dependency order. Each epic names its prerequisites and the capability it provides to the next layer. Use small RFCs for changes within that layer. User journeys guide interface design and later integration tests.
- Before implementing a visible change, link the accepted interactive prototype for its entry point, states, and transitions from the RFC. If a state is missing or changes during implementation, prototype and review it before continuing that part of the UI.
- Review both the code and the running interface. Follow the normal entry point in the app and prototype with the same sample data, viewport and theme. Check the relevant pointer, keyboard and touch interactions, capture paired screenshots, and resolve or explicitly agree on differences before accepting the RFC.
- Check each feature against the relevant official Mattermost client's source and tests. Follow that behavior unless the ummka prototypes specify a deliberate difference. Resolve edge cases from upstream evidence first. Ask the user only when a product choice remains. Explain what the official clients do, why that behavior is insufficient for ummka or which difference affects the user, and what you recommend. Cite the upstream tag or commit and file in the RFC and record agreed deviations.
- For a layer that consumes REST, verify the versioned Mattermost contract and generate bindings with OpenAPI Generator before implementing its callers. Apply confirmed corrections before generation, cite the official code and test each correction against both compatibility servers.
- After a confirmed write changes an offset-paginated list, refresh its loaded pages and continuation before fetching more. Verify a write on the first page with at least one result beyond its boundary.
- Add linting, type checks where the language supports them, static analysis, and security checks with the first code in each language, including build scripts. Cover source code and dependencies. Pin the tools and use the same commands locally and in GitHub Actions on pull requests and pushes to `master`. A failed check must fail CI.
- Write comprehensive tests alongside the implementation, including upstream edge cases. Run focused checks for the changed behavior locally. For platform changes, exercise the affected native scenario. Verify any acceptance criteria that CI does not cover locally, including visual comparisons. Use the PR’s full CI suite on the final revision for integration acceptance. Repeat a broader suite locally when diagnosing a failure that needs it. Fix flaky checks in a separate commit and verify that the check still detects the original regression.
- Review the patch and tests, verify any fixes, and keep the patch fixed during review.
- Give native test bundles used in a developer's usual session isolated app data. Omit production URL and file associations from both the build output and launch copies. Run tests of production associations in a disposable user session or runner.
- Use one branch and one pull request per architectural epic. Commit the reviewed implementation of each RFC separately on the epic branch. Push the commits together and open the PR when the epic passes its local acceptance checks. Run the full CI suite on the combined changes before merging. While CI runs, work on the next epic whose dependencies are understood.
- After the epic PR passes CI, merge it into the default branch, update the local checkout and delete the merged branch.

## Pull request review

- When a reviewer requests fixes, the PR author stops the queued or running `macos` job for that revision to free capacity in the pool of five macOS runners. Cancel the `Native host` run once its other jobs have finished or their results are no longer needed.
- Review the submitted revision independently of CI. Trace the changed behavior through its callers, inspect the tests, and run the relevant checks available in your environment. Base findings and the review verdict on that evidence. Leave CI status and logs to the author for integration acceptance.
- If a native SDK, emulator, or target device is unavailable, name the specific scenario you could not run. Complete the review with the available evidence and publish the findings and verdict. A missing local toolchain alone is neither a defect nor a reason to withhold the review.

## Engineering principles

- Choose the simplest design that meets the requirements. Use maintained libraries, fix root causes, and suggest refactoring where it helps. Apply SOLID, DRY, and domain-driven design where they simplify the code.
- When equivalent behavior diverges, trace its callers across the project, fix the shared implementation and migrate duplicate paths. This applies to design tokens, styles and components as well as domain rules, storage, transport and platform adapters. Keep intentional differences explicit at the call site and verify the shared behavior through the affected entry points.
- Allow breaking changes to ummka's interfaces while preserving the stated Mattermost compatibility.

## Database changes

- Read [Message history](docs/message-history.md) before changing how channels or threads store, load, or display posts.

- Version each database format. Keep independent schema changes and data transformations in separate, ordered migrations. When SQLite must rebuild a table, copy its rows and replace it in the same transaction.
- Test upgrades on populated files with the bundled SQLite, including skipped releases and rollback after a failure. Verify the schema and user data after reopening. Test both directions of supported downgrades. An older client must preserve a database whose version it cannot read.
- Preserve confirmed cached profile fields in partial write results and warm reads. Persist a confirmed loss of visibility for the affected profile and order later observations so earlier responses cannot restore it after reopening.
- Inspect the query plan for new or changed queries on representative data. For SQLite, use `EXPLAIN QUERY PLAN`. Choose query shapes and indexes that match the filters, joins, and ordering on the target engine.

## Docs

- Write repository documentation in English. Workspace documents follow their directory's rules.
- Follow the [release guide](docs/releasing.md) when publishing a new version.
- Keep the README to the introduction, advantages, unsupported features, and installation. Emoji are welcome. Follow Maxim Ilyakhov's *Write, Cut* and use lists or diagrams when they help.
