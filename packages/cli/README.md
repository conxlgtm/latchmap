# LatchMap CLI

LatchMap uses local records to estimate how a proposed passkey policy affects direct sign-in and recovery. It shows where the evidence is incomplete.

## Run a synthetic assessment

Use Linux x64, the only verified CLI platform. Native Apple Silicon macOS verification is pending. Native Windows is unsupported. Run these commands from the directory where you installed the approved local `@latchmap/cli` tarball. The `examples` directory must not exist.
Run the assessment only after the copy succeeds.

```sh
./node_modules/.bin/latchmap examples --out examples
./node_modules/.bin/latchmap assess --example twelve --policy examples/cutoff.json --format terminal
```

The [twelve-account walkthrough](./dist/docs/first-assessment.md) explains the result and shows how to inspect a synthetic account. Run `./node_modules/.bin/latchmap --help` for other commands. Use `latchmap` directly if the launcher is on `PATH`.

## Work with private records

Use the [file and result reference](./dist/docs/file-contracts.md) for inputs, reports, and diagnostics. Do not use an old report to answer a failed run.

Give your coding agent the [LatchMap skill](./dist/skills/latchmap/SKILL.md) for synthetic work. For sensitive work, run the CLI in an operator environment the agent's shell cannot read. Keep private inputs, full reports, traces, and diagnostics there. Share only an approved aggregate with the agent.

LatchMap does not contact providers or change account access. A report does not authorize a cutoff.
