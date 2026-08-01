# Extending AI Command Bridge

## Adding Ollama / Local AI Agent Support

AI Command Bridge can connect to local AI models (like Ollama) to generate commands
instead of relying solely on Copilot suggestions.

### Architecture with Ollama

```
┌──────────────┐     HTTP      ┌──────────────┐
│   Ollama     │ ◄────────────► │  VS Code Ext │
│  (localhost) │               │  + AI Bridge │
│              │               │              │
│  llama3.1    │  "run tests"  │  Generates   │
│  codellama   │ ─────────────► │  `npm test`  │
│  mistral     │               │  as pending  │
└──────────────┘               └──────────────┘
```

### Implementation Steps

1. **Add Ollama provider** to the extension:

```typescript
// extension/src/providers/ollama-provider.ts
import fetch from 'node-fetch';

export class OllamaProvider {
  private baseUrl: string;
  private model: string;

  constructor(baseUrl = 'http://localhost:11434', model = 'codellama') {
    this.baseUrl = baseUrl;
    this.model = model;
  }

  async generateCommand(prompt: string): Promise<string> {
    const response = await fetch(`${this.baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        prompt: `You are a CLI assistant. Given this task, output ONLY the shell command to execute. Task: ${prompt}`,
        stream: false,
      }),
    });

    const data = await response.json() as { response: string };
    return data.response.trim();
  }
}
```

2. **Register as command source** in the extension activation:

```typescript
const ollama = new OllamaProvider(
  config.get('ollamaUrl'),
  config.get('ollamaModel')
);

vscode.commands.registerCommand('ai-bridge.askOllama', async () => {
  const prompt = await vscode.window.showInputBox({
    prompt: 'Describe the command you need',
  });

  if (prompt) {
    const command = await ollama.generateCommand(prompt);
    // Route through the same approval pipeline
    commandManager.submitCommand(command, 'ollama');
  }
});
```

3. **Add settings** in `package.json`:

```json
{
  "ai-bridge.ollamaEnabled": {
    "type": "boolean",
    "default": false,
    "description": "Enable Ollama local AI integration"
  },
  "ai-bridge.ollamaUrl": {
    "type": "string",
    "default": "http://localhost:11434",
    "description": "Ollama API endpoint"
  },
  "ai-bridge.ollamaModel": {
    "type": "string",
    "default": "codellama",
    "description": "Ollama model to use for command generation"
  }
}
```

---

## Custom Command Providers

You can register custom command providers that integrate with any AI service:

```typescript
interface CommandProvider {
  name: string;
  generateCommand(context: CommandContext): Promise<PendingCommand>;
}

// Register with the command manager
commandManager.registerProvider({
  name: 'my-custom-ai',
  async generateCommand(context) {
    // Call your AI service
    const result = await myAiService.complete(context.prompt);
    return {
      command: result.command,
      source: 'my-custom-ai',
      description: result.explanation,
      riskLevel: assessRisk(result.command),
    };
  },
});
```

---

## Multi-User Session Management

For teams, you can extend the backend to support multiple mobile clients per session:

1. **Session roles**: `owner`, `reviewer`, `viewer`
2. **Approval policies**: require N-of-M approvals for high-risk commands
3. **Audit log**: persist all command executions and decisions

### Database Schema (PostgreSQL)

```sql
CREATE TABLE sessions (
  id UUID PRIMARY KEY,
  name VARCHAR(255),
  pairing_code VARCHAR(6),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE session_members (
  session_id UUID REFERENCES sessions(id),
  user_id UUID,
  role VARCHAR(20) DEFAULT 'reviewer',
  joined_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE command_log (
  id UUID PRIMARY KEY,
  session_id UUID REFERENCES sessions(id),
  command TEXT,
  source VARCHAR(50),
  status VARCHAR(20),
  decided_by UUID,
  executed_at TIMESTAMPTZ,
  exit_code INTEGER,
  output TEXT
);
```

---

## Adding More Mobile Features

### Voice Approval
```typescript
// In React Native, use expo-speech for voice commands
import * as Speech from 'expo-speech';

// "Approve" / "Deny" via voice recognition
// Route recognized text to the approval handler
```

### Notification Support
```typescript
// Push notifications for pending commands
import * as Notifications from 'expo-notifications';

socket.on('command:pending', (msg) => {
  Notifications.scheduleNotificationAsync({
    content: {
      title: 'Command Pending Approval',
      body: msg.payload.command,
    },
    trigger: null, // immediate
  });
});
```
