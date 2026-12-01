# Repository Guidelines

## Project Structure & Module Organization

This workspace currently contains no source code, tests, assets, dependency manifests, or Git metadata. No application framework or module layout has been established.

As implementation begins, group source files by feature or responsibility, keep tests near the code they exercise or in a dedicated test directory, and store static assets separately. Document the actual layout here once it exists. Avoid introducing directories that have no immediate purpose.

## Build, Test, and Development Commands

No build, test, or local run commands are currently configured. Do not assume commands such as `npm test`, `make build`, or `xcodebuild` apply.

When adding the initial toolchain, provide reproducible setup, build, run, and test commands in `README.md`. Include required tool versions and configuration steps. Prefer repository scripts or checked-in configuration over undocumented local commands.

## Coding Style & Naming Conventions

No language-specific style, formatter, or linter is configured. Follow the conventions of the selected language and use consistent indentation within each file. Choose descriptive names that reflect purpose; keep modules focused and avoid unexplained abbreviations.

When tooling is introduced, commit its configuration and document the formatting and linting commands here.

## Testing Guidelines

No testing framework or coverage threshold has been established. Add tests for meaningful behavior as executable code is introduced. Use descriptive test names that identify the scenario and expected outcome, and follow the chosen framework’s file naming conventions.

Document how contributors run the relevant tests and any required fixtures or services.

## Commit & Pull Request Guidelines

No Git history is available to establish existing commit conventions. Use concise, imperative commit subjects, such as `Add project setup instructions`, and keep changes focused.

Pull requests should explain the problem, describe the resulting behavior, and list verification performed. Link related issues when applicable and include screenshots for visible interface changes. Explicitly identify checks that could not be run.

## Security & Configuration

Keep credentials, tokens, and machine-specific settings out of version control. Provide placeholder configuration examples and document required settings when configuration is introduced.
