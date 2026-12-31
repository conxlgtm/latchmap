# Changelog

## Unreleased

Local builds identify themselves as `1.1.0-dev.0`. This is a development version. The npm quickstart still installs 1.0.0.

- Compare the ES256-only and wider P-256 and Ed25519 cutoffs on the same eight accounts in [Orchard](docs/orchard.md). See how recovery evidence expires.
- See when a passing CI gate still leaves insufficient evidence in the terminal and HTML report. The [worked example](docs/file-contracts.md#why-can-a-check-pass-with-insufficient-evidence) uses the same check schema and exit codes as 1.0.0. The CLI version is part of assessment provenance, so digests can differ between builds.
- Run the Supabase example from the standalone skill with an approved CLI. The [interactive demo source](demo/index.html) now shows which accounts the two checks disagree on.

## [1.0.0](https://github.com/conxlgtm/latchmap/releases/tag/v1.0.0) · 8 December 2026

[Published CLI](https://www.npmjs.com/package/@latchmap/cli/v/1.0.0) · [Source at the release tag](https://github.com/conxlgtm/latchmap/tree/v1.0.0) · [Archive verification](docs/progress.md#published-cli-100)

- Compare two passkey policies against one local inventory. Reports separate direct loss, eligible recovery, and missing evidence.
- Save validated JSON or offline HTML reports. Compare saved results and check explicit rollout thresholds in CI.
- Explore deadline and emergency strategies on synthetic data. Forecasts state assumptions and do not approve a policy change.
- Try the seven-account Supabase example from the CLI or the standalone sample.
- Follow the Supabase export and evidence guide offline. The saved-report recipes resolve the default macOS temporary path.
