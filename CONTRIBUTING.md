# Contributing to `codex-guard-mcp`

Thank you for your interest in **codex-guard-mcp**! Forks, Pull Requests, and cross-client MCP integration guides are very welcome.

## Design Principles

1. **Zero Runtime Dependencies**: Pure Node.js ESM built-ins only (`node:fs`, `node:path`, `node:child_process`, `node:os`, `node:crypto`).
2. **Subscription-Only Safety (Triple-Lock)**: Never add code that reads OAuth access/refresh tokens or weakens API-key environment stripping and circuit-breaker limits.
3. **Cross-Platform CI**: All changes must pass `npm test` across Ubuntu, macOS, and Windows (Node.js 20 & 22).

## Local Development

```bash
git clone https://github.com/jefferyjfy/codex-guard-mcp.git
cd codex-guard-mcp
npm test
npm run doctor
```

## Great First PRs (`good first issue` ideas)

- **MCP Client Snippets**: Add verified configuration guides for Windsurf, Zed, Cline, Goose, or Continue.dev.
- **Additional Telemetry / Audit Exporters**: Optional JSONL audit log viewer CLI (`codex-guard-mcp stats`) showing quota burn trends over time.
- **Structured Review Templates**: Built-in `output_schema` presets for security review, SQL migration review, and performance review.
- **Localization**: Add README translations or localized CLI diagnostics.

## Pull Request Checklist

- [ ] `npm test` passes locally with zero failures.
- [ ] Triple-Lock guarantees remain strictly intact (zero token reads, full env sanitization, fail-safe quota breaker).
- [ ] New behavior includes tests in `test/`.
- [ ] Documentation updated if CLI flags or MCP tool schemas change.
