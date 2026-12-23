# Changelog

## [0.1.1] - 2026-12-23

- 迁移至 `std:http` / `std:timer` 与 `@luckylillia-dev/plugin-sdk` 1.3.0
- 精简插件 README 文档

## [0.1.0] - 2026-12-18

ci: publish to npm from GitHub Actions with trusted publishing

Same workflow as the other LuckyLilliaDev plugins: a v<version> tag checks the
release metadata, type-checks, tests, builds and packs, then publishes the
verified tarball with provenance. package.json gains the repository URL the
workflow and npm provenance check against.
