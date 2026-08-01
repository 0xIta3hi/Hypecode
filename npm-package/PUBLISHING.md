# Publishing Hypecode To npm

This guide covers first-time publish and subsequent releases.

## Prerequisites

- npm account (create at https://www.npmjs.com/signup)
- Logged in via CLI (`npm login`)
- Package builds successfully (`npm run build`)

## 1) Prepare Package Metadata

Check these fields in `package.json`:

- `name`
- `version`
- `description`
- `license`
- `repository`
- `bin`
- `files`

Current package name is `hypecode`.

## 2) Verify Name Availability

```bash
npm view hypecode name
```

- If this returns `404`, name is likely available.
- If it returns package metadata, the name is already in use.

## 3) Build And Validate Published Contents

```bash
npm run clean
npm install
npm run build
npm pack
```

Inspect tarball contents:

```bash
tar -tf *.tgz
```

Ensure only intended files are included.

## 4) Login To npm

```bash
npm login
npm whoami
```

`npm whoami` should print your npm username.

## 5) First Publish

```bash
npm publish --access public
```

Notes:

- For scoped packages (for example `@yourname/hypecode`), `--access public` is required on first publish.
- For unscoped packages, the flag is harmless.

## 6) Verify Live Package

```bash
npm view hypecode version
npm view hypecode dist-tags
```

Test install:

```bash
npm i -g hypecode
hypecode --help
```

## 7) Publish Updates

Bump version first:

```bash
npm version patch
# or: npm version minor
# or: npm version major
```

Then publish:

```bash
npm publish
```

## 8) Optional: Publish Beta/RC Tags

```bash
npm version prerelease --preid=beta
npm publish --tag beta
```

Consumers can install beta with:

```bash
npm i -g hypecode@beta
```

## Troubleshooting

### 403 Forbidden / Name Conflict

- Name is taken or publishing rights are missing.
- Use a scoped name (for example `@yourname/hypecode`).

### E403: 2FA Or Token Bypass Required

If publish fails with:

`Two-factor authentication or granular access token with bypass 2fa enabled is required to publish packages.`

Use one of these methods:

1. Publish with OTP from your authenticator app:

```bash
npm publish --access public --otp=123456
```

2. Use a granular npm access token with publish permission and 2FA bypass enabled:

- Create token at npmjs.com: Access Tokens -> Generate New Token -> Granular.
- Enable package publish permission for this package/scope.
- Enable bypass 2FA for publishing.
- Then login with token:

```bash
npm logout
npm login --auth-type=legacy
# username: your npm username
# password: paste token value
# email: your npm email
```

Then publish again:

```bash
npm publish --access public
```

If your organization enforces policy, make sure your npm account is allowed to publish and has completed all security requirements.

### npm Warn: package.json Auto-Corrected

If npm warns it normalized fields like `repository.url`, run:

```bash
npm pkg fix
```

Then commit the updated `package.json` before next release.

### Command Not Found After Global Install

```bash
npm prefix -g
export PATH="$(npm prefix -g)/bin:$PATH"
```

### Wrong Files In Published Package

- Fix `files` in `package.json` and `.npmignore`.
- Re-run `npm pack` before publishing.

### Need To Unpublish

Use with caution:

```bash
npm unpublish <package>@<version>
```

npm has strict unpublish policies for older versions.
