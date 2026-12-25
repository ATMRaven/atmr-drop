# ATMR Drop — Programmatic REST API & Developer Reference

> High-speed, ephemeral, zero-knowledge file, text, and photo transfer platform deployed on Cloudflare Workers edge, Cloudflare D1 SQL, and Sanity Asset CDN.

- **Base URL**: `https://drop.atmr.workers.dev`
- **Current Version**: `v2.1.0`
- **Interactive OpenAPI / JSON Spec**: `GET https://drop.atmr.workers.dev/api/docs`

---

## 1. Authentication & API Keys

ATMR Drop supports both anonymous web usage and authenticated high-throughput programmatic access. Authenticated requests benefit from elevated rate limits (**120 requests/minute** vs 20 req/min for anonymous IPs) and bypass bot challenges.

### Supported Headers
Pass your API key in either of the following headers:
```http
Authorization: Bearer atmr_live_YOUR_API_KEY
```
or
```http
X-API-Key: atmr_live_YOUR_API_KEY
```
or via URL query parameter for simple GET requests:
```http
GET https://drop.atmr.workers.dev/api/drop/CODE?api_key=atmr_live_YOUR_API_KEY
```

---

## 2. API Key Management Endpoints

### Generate API Key
Generate a new high-throughput developer key programmatically or for an AI agent.

- **Endpoint**: `POST /api/keys/generate`
- **Content-Type**: `application/json`

#### Request Body
```json
{
  "name": "Antigravity Agent Key",
  "expiresInDays": 0
}
```
*`expiresInDays`: Pass `0` for permanent keys, or positive integer (e.g. `30`, `90`).*

#### Response (`201 Created`)
```json
{
  "success": true,
  "message": "API key generated successfully. Store this key safely.",
  "apiKey": "atmr_live_3f7a9c82b1d0e45f89a1c234567890abcdef1234567890ab",
  "name": "Antigravity Agent Key",
  "createdAt": 1727800000000,
  "expiresAt": null,
  "rateLimit": 120,
  "permissions": ["drop:create", "drop:read", "drop:delete", "drop:upload"],
  "documentationUrl": "https://drop.atmr.workers.dev/api/docs"
}
```

---

### Verify API Key
Validate an active API key, inspect remaining validity, tier, and permissions.

- **Endpoint**: `GET /api/keys/verify`
- **Headers**: `Authorization: Bearer atmr_live_...`

#### Response (`200 OK`)
```json
{
  "valid": true,
  "keyInfo": {
    "name": "Antigravity Agent Key",
    "createdAt": 1727800000000,
    "expiresAt": null,
    "tier": "developer",
    "rateLimit": 120,
    "permissions": ["drop:create", "drop:read", "drop:delete", "drop:upload"]
  }
}
```

---

### Revoke API Key
Permanently invalidate and wipe an API key from the database.

- **Endpoint**: `DELETE /api/keys/revoke` (header `Authorization: Bearer ...` or `X-API-Key: ...`)

#### Response (`200 OK`)
```json
{
  "success": true,
  "message": "API key successfully revoked"
}
```

---

## 3. Drop Operations

### Create a Drop
Creates a new wire drop containing text, code snippets, URLs, or file metadata.

- **Endpoint**: `POST /api/drop`
- **Headers**:
  - `Content-Type: application/json`
  - `Authorization: Bearer <API_KEY>` *(optional)*

#### Request Body
```json
{
  "text": "Secret configuration or note content",
  "customPin": "COOL",
  "ttlSeconds": 900,
  "burnAfterRead": false,
  "isEncrypted": false,
  "files": [
    {
      "id": "f_abc123",
      "name": "build_report.pdf",
      "size": 1048576,
      "type": "application/pdf",
      "chunkCount": 1
    }
  ]
}
```

| Parameter | Type | Required | Description |
| :--- | :--- | :--- | :--- |
| `text` | `string` | No | Text note, code snippet, or URL to share (max 500 KB). |
| `customPin` | `string` | No | Custom 4-character alphanumeric PIN code (e.g. `COOL`, `7777`). |
| `ttlSeconds` | `number` | No | Expiration duration in seconds (min `60`, max `86400` / 24h, default `600`). |
| `burnAfterRead` | `boolean`| No | If `true`, the drop self-destructs immediately after first retrieval. |
| `isEncrypted` | `boolean`| No | Flags payload as client-side encrypted (AES-256-GCM). |
| `files` | `array` | No | List of attached files for binary upload. |

#### Response (`201 Created`)
```json
{
  "code": "COOL",
  "pin": "COOL",
  "url": "https://drop.atmr.workers.dev/COOL",
  "directUrl": "https://drop.atmr.workers.dev/COOL",
  "expiresAt": 1727800900000,
  "ttlSeconds": 900,
  "burnAfterRead": false,
  "files": [
    {
      "id": "f_abc123",
      "name": "build_report.pdf",
      "size": 1048576,
      "type": "application/pdf"
    }
  ]
}
```

---

### Upload File Chunk
Uploads binary chunks for a declared file attachment (supports 24 MB chunks).

- **Endpoint**: `PUT /api/drop/:code/file/:fileId/chunk/:chunkIndex`
- **Headers**:
  - `Content-Type: application/octet-stream`
  - `Authorization: Bearer <API_KEY>` *(optional)*
- **Body**: Raw binary bytes of the chunk.

#### Response (`200 OK`)
```json
{
  "success": true,
  "chunkIndex": 0,
  "bytesReceived": 1048576
}
```

---

### Retrieve Drop Content
Fetches the drop metadata and text by 4-character PIN.

- **Endpoint**: `GET /api/drop/:code`
- **Query Parameters**:
  - `peek=true`: Inspect metadata without triggering `burnAfterRead` auto-destruction.
  - `api_key=...`: API key if headers are unavailable.

#### Response (`200 OK`)
```json
{
  "code": "COOL",
  "createdAt": 1727800000000,
  "expiresAt": 1727800900000,
  "remainingSeconds": 874,
  "burnAfterRead": false,
  "text": "Secret configuration or note content",
  "files": [
    {
      "id": "f_abc123",
      "name": "build_report.pdf",
      "size": 1048576,
      "type": "application/pdf",
      "downloadUrl": "https://drop.atmr.workers.dev/api/file/COOL/f_abc123?download=true"
    }
  ]
}
```

---

### Stream / Download File
Streams or downloads a specific file attachment.

- **Endpoint**: `GET /api/file/:code/:fileId`
- **Headers / Query Parameters**:
  - `X-Download-Token` (or `?dt=...`) required for `burnAfterRead` drops
  - `download=true`: Sets `Content-Disposition: attachment; filename="..."`
  - Range requests supported (`Range: bytes=0-1048575`).

---

### Delete Drop
Explicitly destroys and deletes a drop before its TTL expires.

- **Endpoint**: `DELETE /api/drop/:code`
- **Headers**: `X-Upload-Token: <uploadToken>` (from `POST /api/drop` response)

#### Response (`200 OK`)
```json
{
  "success": true,
  "message": "Drop #COOL successfully deleted"
}
```

---

## 4. Code Examples

### cURL
```bash
# 1. Generate an API Key
curl -X POST https://drop.atmr.workers.dev/api/keys/generate \
  -H "Content-Type: application/json" \
  -d '{"name": "CLI Tool"}'

# 2. Create a Text Drop
curl -X POST https://drop.atmr.workers.dev/api/drop \
  -H "Authorization: Bearer atmr_live_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"text": "https://github.com/ATMRaven", "ttlSeconds": 1800}'

# 3. Retrieve Drop by PIN
curl https://drop.atmr.workers.dev/api/drop/A7X9
```

### Python
```python
import requests

API_KEY = "atmr_live_YOUR_KEY"
BASE_URL = "https://drop.atmr.workers.dev"

headers = {
    "Authorization": f"Bearer {API_KEY}",
    "Content-Type": "application/json"
}

# Create a drop
resp = requests.post(f"{BASE_URL}/api/drop", headers=headers, json={
    "text": "Hello from Python script!",
    "ttlSeconds": 900
})
drop = resp.json()
print(f"PIN: {drop['code']} | Link: {drop['url']}")

# Retrieve
retrieved = requests.get(f"{BASE_URL}/api/drop/{drop['code']}").json()
print("Received text:", retrieved.get("text"))
```

### Node.js (Fetch)
```javascript
const API_KEY = 'atmr_live_YOUR_KEY';

async function sendDrop(text) {
  const res = await fetch('https://drop.atmr.workers.dev/api/drop', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ text, ttlSeconds: 900 })
  });
  const data = await res.json();
  console.log(`Drop PIN: ${data.code} -> ${data.url}`);
  return data;
}
```
