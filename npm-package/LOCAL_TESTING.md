# Local Testing Methods for ai-command-bridge

## ✅ Package is Already Linked and Working!

The package has been built and linked globally. You can test it immediately.

---

## 🚀 Quick Start Testing

### Option 1: Use the Linked Command (Already Done)
```bash
export PATH="$HOME/.npm-global/bin:$PATH"

# Test commands
aib --version
aib --help
aib server --port 3500
```

### Option 2: Direct Execution (No Install Needed)
```bash
cd /path/to/npm-package
node dist/cli.js --help
node dist/cli.js server --port 3500
```

---

## 📋 Complete Testing Methods

### Method 1: **npm link** ⭐ Best for Development

**Pros:** Fast iteration, global install, easy cleanup
**Cons:** Requires PATH configuration

```bash
cd npm-package

# Link globally
npm link

# Add to PATH (add to ~/.bashrc or ~/.zshrc for permanent)
export PATH="$HOME/.npm-global/bin:$PATH"

# Test
aib --version
aib start
T
# Unlink when done
npm unlink -g ai-command-bridge
```

### Method 2: **Direct Execution** ⭐ Quickest
TR
**Pros:** No installation, instant
**Cons:** Must be in package directory

```bash
cd npm-package
npm run build

# Run directly
node dist/cli.js --help
node dist/cli.js server --port 3500
node dist/cli.js start --agent claude
```

### Method 3: **npm pack** ⭐ Most Realistic

**Pros:** Tests actual published package, tests package.json correctly
**Cons:** Slower, requires reinstall for changes

```bash
cd npm-package

# Create tarball
npm pack
# Creates: ai-command-bridge-1.0.0.tgz

# Install globally
npm install -g ./ai-command-bridge-1.0.0.tgz

# Test
aib --version
aib start

# Uninstall
npm uninstall -g ai-command-bridge

# Or test locally in another project
cd /path/to/test-project
npm install /path/to/ai-command-bridge-1.0.0.tgz
```

### Method 4: **Local Install** (For Programmatic Testing)

**Pros:** Tests as dependency, tests exports
**Cons:** Requires test project

```bash
# Create test project
mkdir ~/test-bridge && cd ~/test-bridge
npm init -y

# Install from local path
npm install /path/to/npm-package

# Or from tarball
npm install /path/to/npm-package/ai-command-bridge-1.0.0.tgz

# Test programmatic usage
cat > test.mjs << 'EOF'
import { createBridgeServer, BridgeClient } from 'ai-command-bridge';

const server = createBridgeServer({ port: 3503 });
await server.start();
console.log('✓ Server started');

const client = new BridgeClient();
client.on('session:created', (session) => {
  console.log('✓ Session created:', session.pairingCode);
  setTimeout(async () => {
    client.disconnect();
    await server.stop();
    process.exit(0);
  }, 1000);
});

client.connect('http://localhost:3503');
EOF

node test.mjs
```

### Method 5: **npx** (Run Without Installing)

**Pros:** No install needed
**Cons:** Slower first run

```bash
cd npm-package

# Run with npx
npx . server --port 3500
npx . start --agent claude
```

---

## 🧪 Comprehensive Test Scenarios

### Test 1: Server Mode
```bash
# Terminal 1: Start server
export PATH="$HOME/.npm-global/bin:$PATH"
aib server --port 3501 --verbose

# Terminal 2: Check health endpoint
curl http://localhost:3501/health

# Terminal 3: Connect client
aib connect --server http://localhost:3501 --agent claude
```

### Test 2: All-in-One Mode
```bash
aib start --agent claude --verbose
# Look for:
# - Server starts
# - Pairing code displays
# - QR code shown
# - Can scan/pair with mobile
```

### Test 3: Programmatic API
```bash
cd npm-package

cat > test-api.mjs << 'EOF'
import { createBridgeServer, BridgeClient, CLISessionManager } from './dist/index.js';

console.log('Testing imports...');
console.log('  createBridgeServer:', typeof createBridgeServer);
console.log('  BridgeClient:', typeof BridgeClient);
console.log('  CLISessionManager:', typeof CLISessionManager);

const server = createBridgeServer({ port: 3504 });
await server.start();
console.log('✓ Server started on port', server.getPort());

setTimeout(async () => {
  await server.stop();
  console.log('✓ Server stopped');
  process.exit(0);
}, 2000);
EOF

node test-api.mjs
```

### Test 4: Module Exports
```bash
# Test main export
node -e "import('./dist/index.js').then(m => console.log('Main:', Object.keys(m)))"

# Test server export
node -e "import('./dist/server/index.js').then(m => console.log('Server:', Object.keys(m)))"

# Test client export
node -e "import('./dist/client/index.js').then(m => console.log('Client:', Object.keys(m)))"
```

### Test 5: Package Contents
```bash
# Dry run (see what would be published)
npm pack --dry-run

# Create actual tarball
npm pack

# Inspect contents
tar -tzf ai-command-bridge-1.0.0.tgz | head -30

# Verify size
ls -lh ai-command-bridge-1.0.0.tgz
```

---

## 🔍 Verification Checklist

Before publishing, verify:

- [ ] `npm run build` succeeds
- [ ] `node dist/cli.js --help` works
- [ ] `aib --version` shows correct version after `npm link`
- [ ] `npm pack --dry-run` shows correct files
- [ ] Server starts: `aib server --port 3500`
- [ ] Client connects: `aib connect --server http://localhost:3500`
- [ ] All-in-one works: `aib start`
- [ ] Programmatic API works (test-api.mjs)
- [ ] Package size reasonable (< 50KB)
- [ ] No src/ files in tarball
- [ ] No node_modules/ in tarball
- [ ] README.md included

---

## 🚢 Publishing to npm

### First Time Setup
```bash
# Create npm account if needed
npm adduser

# Or login
npm login
```

### Publish
```bash
cd npm-package

# Ensure everything is built
npm run build

# Bump version (if needed)
npm version patch  # 1.0.0 -> 1.0.1
# or
npm version minor  # 1.0.0 -> 1.1.0
# or
npm version major  # 1.0.0 -> 2.0.0

# Publish (public package)
npm publish --access public

# Check it published
npm info ai-command-bridge

# Test install from npm
npm install -g ai-command-bridge
aib --version
```

### Update Package
```bash
# Make changes
# ... edit code ...

# Rebuild
npm run build

# Bump version
npm version patch

# Republish
npm publish
```

---

## 🐛 Troubleshooting

### Issue: `aib: command not found`
```bash
# Solution: Add npm global bin to PATH
export PATH="$HOME/.npm-global/bin:$PATH"

# Make permanent (add to ~/.bashrc or ~/.zshrc)
echo 'export PATH="$HOME/.npm-global/bin:$PATH"' >> ~/.bashrc
```

### Issue: `Cannot find module`
```bash
# Solution: Rebuild
npm run build
npm link
```

### Issue: Permission denied
```bash
# Solution: Use npm's global prefix
npm config set prefix ~/.npm-global
export PATH=~/.npm-global/bin:$PATH
```

### Issue: Old version after changes
```bash
# Solution: Rebuild and relink
npm run build
npm unlink -g ai-command-bridge
npm link
```

---

## 📝 Development Workflow

```bash
# 1. Make changes to src/
vim src/cli.ts

# 2. Rebuild
npm run build

# 3. Test (already linked)
aib server --port 3500

# 4. Repeat
# ... no need to reinstall/relink after rebuild
```

---

## ✨ Current Status

✅ Package built successfully
✅ npm link completed
✅ Commands available globally (with PATH)
✅ Tarball created: `ai-command-bridge-1.0.0.tgz`
✅ Ready for testing and publishing

**You can start testing right now with:**
```bash
export PATH="$HOME/.npm-global/bin:$PATH"
aib --help
```
