# Message Schemas

All messages exchanged via Socket.IO follow a consistent envelope format.

## Envelope Format

```typescript
interface MessageEnvelope {
  id: string;          // UUID v4
  type: string;        // event type
  sessionId: string;   // paired session identifier
  timestamp: string;   // ISO 8601
  payload: unknown;    // type-specific payload
}
```

---

## Event Types

### `command:pending`
**Direction:** Extension → Backend → Mobile

```json
{
  "id": "msg-uuid",
  "type": "command:pending",
  "sessionId": "sess-abc123",
  "timestamp": "2026-03-03T10:00:00.000Z",
  "payload": {
    "commandId": "cmd-uuid",
    "command": "npm run build",
    "source": "copilot",
    "description": "Build the project",
    "workingDirectory": "/home/user/project",
    "riskLevel": "medium",
    "metadata": {
      "suggestedBy": "GitHub Copilot",
      "context": "User asked to compile TypeScript"
    }
  }
}
```

### `command:approve`
**Direction:** Mobile → Backend → Extension

```json
{
  "id": "msg-uuid",
  "type": "command:approve",
  "sessionId": "sess-abc123",
  "timestamp": "2026-03-03T10:00:05.000Z",
  "payload": {
    "commandId": "cmd-uuid",
    "approvedBy": "mobile-user",
    "modifications": null
  }
}
```

### `command:deny`
**Direction:** Mobile → Backend → Extension

```json
{
  "id": "msg-uuid",
  "type": "command:deny",
  "sessionId": "sess-abc123",
  "timestamp": "2026-03-03T10:00:05.000Z",
  "payload": {
    "commandId": "cmd-uuid",
    "deniedBy": "mobile-user",
    "reason": "Command seems destructive"
  }
}
```

### `command:output`
**Direction:** Extension → Backend → Mobile

```json
{
  "id": "msg-uuid",
  "type": "command:output",
  "sessionId": "sess-abc123",
  "timestamp": "2026-03-03T10:00:06.000Z",
  "payload": {
    "commandId": "cmd-uuid",
    "stream": "stdout",
    "data": "Build successful: 42 modules compiled\n",
    "sequence": 1
  }
}
```

### `command:complete`
**Direction:** Extension → Backend → Mobile

```json
{
  "id": "msg-uuid",
  "type": "command:complete",
  "sessionId": "sess-abc123",
  "timestamp": "2026-03-03T10:00:10.000Z",
  "payload": {
    "commandId": "cmd-uuid",
    "exitCode": 0,
    "duration": 4200
  }
}
```

### `command:custom`
**Direction:** Mobile → Backend → Extension

```json
{
  "id": "msg-uuid",
  "type": "command:custom",
  "sessionId": "sess-abc123",
  "timestamp": "2026-03-03T10:00:15.000Z",
  "payload": {
    "command": "git status",
    "description": "Check git status from mobile"
  }
}
```

### `session:pair`
**Direction:** Mobile → Backend

```json
{
  "id": "msg-uuid",
  "type": "session:pair",
  "sessionId": "",
  "timestamp": "2026-03-03T09:59:00.000Z",
  "payload": {
    "pairingCode": "482910"
  }
}
```

### `session:paired`
**Direction:** Backend → Mobile + Extension

```json
{
  "id": "msg-uuid",
  "type": "session:paired",
  "sessionId": "sess-abc123",
  "timestamp": "2026-03-03T09:59:01.000Z",
  "payload": {
    "sessionId": "sess-abc123",
    "extensionName": "My Workspace",
    "pairedAt": "2026-03-03T09:59:01.000Z"
  }
}
```

### `log:entry`
**Direction:** Extension → Backend → Mobile

```json
{
  "id": "msg-uuid",
  "type": "log:entry",
  "sessionId": "sess-abc123",
  "timestamp": "2026-03-03T10:01:00.000Z",
  "payload": {
    "level": "info",
    "message": "Extension activated successfully",
    "source": "extension"
  }
}
```

---

## Risk Levels

| Level | Description | Mobile UI |
|-------|-------------|-----------|
| `low` | Safe read-only commands (ls, cat, git status) | Green badge |
| `medium` | Build/install commands (npm install, make) | Yellow badge |
| `high` | Destructive or system-level (rm, sudo, chmod) | Red badge + confirmation |

---

## Error Envelope

```json
{
  "id": "msg-uuid",
  "type": "error",
  "sessionId": "sess-abc123",
  "timestamp": "2026-03-03T10:00:00.000Z",
  "payload": {
    "code": "AUTH_FAILED",
    "message": "Invalid or expired JWT token",
    "originalEvent": "command:pending"
  }
}
```
