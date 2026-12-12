# Archived: VS Code Extension

The VS Code extension in `extension/` has been archived in favor of the pure-CLI Hypecode runtime in [`../npm-package/`](../npm-package/).

All extension source files and unit tests remain preserved here for reference, while active development and multi-agent orchestration live in `npm-package/`, `backend/`, and `mobile/`.

To use the standalone CLI instead:

```bash
cd ../npm-package
npm run build
node dist/cli.js start
```
