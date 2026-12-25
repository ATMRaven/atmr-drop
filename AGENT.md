# AGENT.md — ATMR Drop Integration Guide for AI Agents

> **Role & Purpose**: You are an AI assistant integrating with **ATMR Drop**, a zero-login, high-speed cross-device file and text transfer platform running on Cloudflare Workers edge.
> Use this guide to send files to the user's phone, retrieve files uploaded by the user, share links, or manage drops programmatically.

---

## 🚀 Quick Setup: Connecting to the MCP Server

If you support **Model Context Protocol (MCP)**, you can connect directly to the native stdio MCP server:

### Configuration (`claude_desktop_config.json` / `antigravity.json` / `mcpSettings.json`):
```json
{
  "mcpServers": {
    "atmr-drop": {
      "command": "node",
      "args": [
        "Z:\\code\\vibe code\\uploader\\mcp-server\\index.js"
      ],
      "env": {
        "ATMR_DROP_BASE_URL": "https://drop.atmr.workers.dev",
        "ATMR_DROP_API_KEY": "atmr_live_YOUR_KEY_HERE"
      }
    }
  }
}
```

---

## 🛠️ Available MCP Tools

| Tool Name | Purpose | Parameters |
| :--- | :--- | :--- |
| `drop_send_files` | Upload and drop local files to the user's phone/desktop. | `filePaths` (array of strings, required), `note` (string), `ttlMinutes` (number, default: 15), `burnAfterRead` (boolean, default: false), `customPin` (string) |
| `drop_send_text` | Drop text, code snippet, URL, or message. | `text` (string, required), `ttlMinutes` (number), `burnAfterRead` (boolean), `customPin` (string) |
| `drop_receive_text` | Retrieve text note or file list by 4-char PIN. | `pin` (string 4 chars, required), `peek` (boolean) |
| `drop_download_files` | Download all attached files from a drop to local disk. | `pin` (string 4 chars, required), `outputDirectory` (string, default: `./downloads`) |
| `drop_check_status` | Check if a drop is active without burning it. | `pin` (string 4 chars, required) |
| `drop_delete` | Permanently wipe/revoke a drop. | `pin` (string 4 chars, required), `uploadToken` (optional string) |
| `drop_generate_api_key` | Generate a developer API key with 120 req/min quota. | `name` (string), `expiresInDays` (number, default: 0) |
| `drop_verify_api_key` | Verify active API key permissions and tier. | *(None)* |
| `drop_revoke_api_key` | Permanently revoke an active or specific API key. | `apiKey` (string, optional) |
| `drop_system_quota` | Check current daily Cloudflare D1 write/read quotas, Sanity CDN usage, and shield mode. | *(None)* |
| `drop_system_status` | Retrieve system diagnostics, feature flags, and limits. | *(None)* |
| `drop_health` | Health check probe verifying edge service status. | *(None)* |

---

## 💡 Typical Agent Workflows

### Scenario 1: The User Asks "Send this image/file to my phone"
1. Call `drop_send_files` with `filePaths: ["path/to/image.png"]`.
2. The tool returns a 4-character PIN (e.g. `K9W2`) and direct link (`https://drop.atmr.workers.dev/K9W2`).
3. Output a clean message to the user:
   > "I've dropped your file! Open the **Drop** app on your phone and enter PIN **`K9W2`** or tap [this link](https://drop.atmr.workers.dev/K9W2)."

### Scenario 2: The User Says "Here is my PIN: 4X7Y, check the file"
1. Call `drop_receive_text` with `pin: "4X7Y"` to inspect the manifest and attached note.
2. If files are attached, call `drop_download_files` with `pin: "4X7Y"`, `outputDirectory: "./workspace/received"`.
3. Proceed to inspect or process the downloaded file.

### Scenario 3: Ephemeral Secrets / Passwords
1. Call `drop_send_text` with `burnAfterRead: true` and `ttlMinutes: 5`.
2. The payload atomically burns inside Cloudflare D1 and schedules immediate asset cleanup the second the user opens it.

---

## 🌐 Fallback: Direct REST API (Without MCP)

If MCP is unavailable, use standard HTTP requests:
- **Base URL**: `https://drop.atmr.workers.dev`
- **Header**: `Authorization: Bearer <API_KEY>` or `X-API-Key: <API_KEY>`

### 1. Send Text Drop:
```bash
POST /api/drop
Content-Type: application/json

{
  "text": "Your message or payload here",
  "ttlSeconds": 900
}
```
**Response**: `{ "code": "A7X9", "url": "https://drop.atmr.workers.dev/A7X9" }`

### 2. Fetch Drop by PIN:
```bash
GET /api/drop/A7X9
```
**Response**: `{ "code": "A7X9", "text": "...", "files": [...] }`

### 3. Generate New Key:
```bash
POST /api/keys/generate
Content-Type: application/json

{
  "name": "My Agent Key"
}
```
