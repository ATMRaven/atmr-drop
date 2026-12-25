/**
 * The Daily Drop - MCP Tool Definitions & Handlers
 */

const path = require('path');
const fs = require('fs');
const { AtmrDropClient } = require('../sdk/atmr-drop-client');

const client = new AtmrDropClient();

const TOOL_DEFINITIONS = [
  {
    name: 'drop_send_text',
    description: 'Create a new drop containing a text note, code snippet, URL, or message, returning a 4-character PIN and direct link.',
    inputSchema: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'The text content, message, code snippet, or URL to drop.'
        },
        ttlMinutes: {
          type: 'number',
          description: 'Expiration in minutes (e.g. 15, 60, 1440). Defaults to 15.',
          default: 15
        },
        burnAfterRead: {
          type: 'boolean',
          description: 'Whether the drop should self-destruct immediately after first retrieval. Defaults to false.',
          default: false
        },
        customPin: {
          type: 'string',
          description: 'Optional custom 4-character alphanumeric PIN (e.g. "CODE", "A7X9").'
        }
      },
      required: ['text']
    }
  },
  {
    name: 'drop_send_files',
    description: 'Upload one or multiple local files to The Daily Drop, returning a 4-character PIN and direct download link.',
    inputSchema: {
      type: 'object',
      properties: {
        filePaths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of local file paths on disk to upload and share.'
        },
        note: {
          type: 'string',
          description: 'Optional text note or description attached with the files.'
        },
        ttlMinutes: {
          type: 'number',
          description: 'Expiration in minutes (default: 15).',
          default: 15
        },
        burnAfterRead: {
          type: 'boolean',
          description: 'Whether the drop should self-destruct after first download. Defaults to false.',
          default: false
        },
        customPin: {
          type: 'string',
          description: 'Optional custom 4-character alphanumeric PIN.'
        }
      },
      required: ['filePaths']
    }
  },
  {
    name: 'drop_receive_text',
    description: 'Retrieve the text note, link, or file list from a drop using its 4-character PIN.',
    inputSchema: {
      type: 'object',
      properties: {
        pin: {
          type: 'string',
          description: 'The 4-character alphanumeric PIN (e.g. "3RFR").'
        },
        peek: {
          type: 'boolean',
          description: 'If true, inspects the drop without triggering burn-after-reading destruction. Defaults to false.',
          default: false
        }
      },
      required: ['pin']
    }
  },
  {
    name: 'drop_download_files',
    description: 'Download all files from a drop into a local directory using its 4-character PIN.',
    inputSchema: {
      type: 'object',
      properties: {
        pin: {
          type: 'string',
          description: 'The 4-character alphanumeric PIN.'
        },
        outputDirectory: {
          type: 'string',
          description: 'The target directory on disk to save downloaded files. Defaults to "./downloads".'
        }
      },
      required: ['pin']
    }
  },
  {
    name: 'drop_check_status',
    description: 'Check whether a drop is active, expired, or picked up without consuming or burning it.',
    inputSchema: {
      type: 'object',
      properties: {
        pin: {
          type: 'string',
          description: 'The 4-character alphanumeric PIN.'
        }
      },
      required: ['pin']
    }
  },
  {
    name: 'drop_delete',
    description: 'Permanently revoke and delete a drop from the server using its 4-character PIN.',
    inputSchema: {
      type: 'object',
      properties: {
        pin: {
          type: 'string',
          description: 'The 4-character alphanumeric PIN to delete.'
        },
        uploadToken: {
          type: 'string',
          description: 'Optional sender uploadToken if the drop was created outside this MCP session.'
        }
      },
      required: ['pin']
    }
  },
  {
    name: 'drop_generate_api_key',
    description: 'Generate a new developer API key for programmatic and automated access to ATMR Drop with elevated rate limits.',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Descriptive label or agent name for the API key (e.g. "Antigravity Assistant").'
        },
        expiresInDays: {
          type: 'number',
          description: 'Optional expiration in days (e.g. 30, 90). Defaults to 0 (never expires).'
        }
      }
    }
  },
  {
    name: 'drop_verify_api_key',
    description: 'Verify the active API key and check its permissions, rate limits, and status.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'drop_system_quota',
    description: 'Check current Cloudflare D1 free-tier quota usage (100k writes/day, 5M reads/day), Sanity CDN active storage, and shield mode.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'drop_health',
    description: 'Check whether the ATMR Drop edge service is healthy and reachable.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'drop_system_status',
    description: 'Retrieve the full system status: feature flags (E2EE, WebRTC, range requests, etc.) and service limits (max TTL, max files, chunk size).',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'drop_revoke_api_key',
    description: 'Permanently revoke an API key. If no key is provided, revokes the currently active key.',
    inputSchema: {
      type: 'object',
      properties: {
        apiKey: {
          type: 'string',
          description: 'The API key to revoke. Defaults to the currently configured key.'
        }
      }
    }
  }
];

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'drop_send_text': {
      const { text, ttlMinutes = 15, burnAfterRead = false, customPin } = args;
      if (!text) throw new Error('Missing required parameter: text');
      
      const drop = await client.createDrop({
        text,
        ttlSeconds: (parseInt(ttlMinutes, 10) || 15) * 60,
        burnAfterRead: Boolean(burnAfterRead),
        customPin
      });

      return {
        content: [
          {
            type: 'text',
            text: `### ✨ Drop Created Successfully!\n\n- **PIN**: \`${drop.code}\`\n- **Direct Link**: [${drop.directUrl}](${drop.directUrl})\n- **Expires In**: ${ttlMinutes} minutes\n- **Burn After Reading**: ${drop.burnAfterRead ? 'Yes 🔥' : 'No'}\n\n**Payload Summary**:\n\`\`\`\n${text}\n\`\`\``
          }
        ]
      };
    }

    case 'drop_send_files': {
      const { filePaths = [], note = '', ttlMinutes = 15, burnAfterRead = false, customPin } = args;
      if (!Array.isArray(filePaths) || filePaths.length === 0) {
        throw new Error('filePaths must be a non-empty array of file paths.');
      }

      const drop = await client.createDrop({
        text: note,
        files: filePaths,
        ttlSeconds: (parseInt(ttlMinutes, 10) || 15) * 60,
        burnAfterRead: Boolean(burnAfterRead),
        customPin
      });

      const fileListStr = drop.files.map(f => `  • **${f.name}** (${formatBytes(f.size)})`).join('\n');

      return {
        content: [
          {
            type: 'text',
            text: `### 📦 Files Dropped Successfully!\n\n- **PIN**: \`${drop.code}\`\n- **Direct Link**: [${drop.directUrl}](${drop.directUrl})\n- **Expires In**: ${ttlMinutes} minutes\n- **Burn After Reading**: ${drop.burnAfterRead ? 'Yes 🔥' : 'No'}\n- **Files (${drop.files.length})**:\n${fileListStr}${note ? `\n\n**Attached Note**:\n${note}` : ''}`
          }
        ]
      };
    }

    case 'drop_receive_text': {
      const { pin, peek = false } = args;
      if (!pin) throw new Error('Missing required parameter: pin');

      const res = await client.getDrop(pin, { peek });
      if (!res.success || !res.drop) {
        return {
          content: [
            {
              type: 'text',
              text: `❌ Drop \`#${pin.toUpperCase()}\` was not found or has already expired/burned.`
            }
          ]
        };
      }

      const drop = res.drop;
      const fileLines = (drop.files || []).map(f => `  • ${f.name} (${formatBytes(f.size)})`).join('\n');

      return {
        content: [
          {
            type: 'text',
            text: `### 🔓 Drop #${drop.code} Content\n\n- **Status**: ${drop.remainingSeconds > 0 ? 'Active' : 'Expired'}\n- **Time Remaining**: ${Math.floor(drop.remainingSeconds / 60)}m ${drop.remainingSeconds % 60}s\n- **Burn on Read**: ${drop.burnAfterRead ? 'Yes' : 'No'}\n\n${drop.text ? `**Text / Note**:\n\`\`\`\n${drop.text}\n\`\`\`\n` : ''}${drop.files?.length > 0 ? `**Attached Files (${drop.files.length})**:\n${fileLines}\n*(Use \`drop_download_files\` to save them to disk)*` : ''}`
          }
        ]
      };
    }

    case 'drop_download_files': {
      const { pin, outputDirectory = './downloads' } = args;
      if (!pin) throw new Error('Missing required parameter: pin');

      const downloaded = await client.downloadAllFiles(pin, outputDirectory);
      if (downloaded.length === 0) {
        return {
          content: [
            {
              type: 'text',
              text: `No files attached to Drop \`#${pin.toUpperCase()}\`.`
            }
          ]
        };
      }

      const listStr = downloaded.map(f => `  ✓ **${f.name}** -> \`${f.path}\` (${formatBytes(f.size)})`).join('\n');

      return {
        content: [
          {
            type: 'text',
            text: `### 📥 Files Downloaded Successfully!\n\nDownloaded ${downloaded.length} file(s) from Drop \`#${pin.toUpperCase()}\` to \`${path.resolve(outputDirectory)}\`:\n\n${listStr}`
          }
        ]
      };
    }

    case 'drop_check_status': {
      const { pin } = args;
      if (!pin) throw new Error('Missing required parameter: pin');

      const status = await client.checkStatus(pin);
      if (!status.active) {
        return {
          content: [
            {
              type: 'text',
              text: `Drop \`#${pin.toUpperCase()}\`: **EXPIRED OR NOT FOUND**`
            }
          ]
        };
      }

      return {
        content: [
          {
            type: 'text',
            text: `### ℹ️ Drop #${status.code} Status\n\n- **State**: 🟢 Active\n- **Remaining Time**: ${Math.floor(status.remainingSeconds / 60)}m ${status.remainingSeconds % 60}s\n- **Picked Up**: ${status.pickedUp ? 'Yes 🎉' : 'No'}\n- **Burn After Read**: ${status.burnAfterRead ? 'Yes 🔥' : 'No'}\n- **Has Text**: ${status.hasText ? 'Yes' : 'No'}\n- **Attached Files**: ${status.fileCount}`
          }
        ]
      };
    }

    case 'drop_delete': {
      const { pin, uploadToken } = args;
      if (!pin) throw new Error('Missing required parameter: pin');

      const res = await client.deleteDrop(pin, uploadToken);
      return {
        content: [
          {
            type: 'text',
            text: res.success ? `Drop \`#${pin.toUpperCase()}\` was permanently deleted and wiped from D1 & Sanity CDN.` : `Error: ${res.error}`
          }
        ]
      };
    }

    case 'drop_generate_api_key': {
      const { name = 'Agent API Key', expiresInDays = 0 } = args;
      const res = await client.generateApiKey(name, expiresInDays);
      return {
        content: [
          {
            type: 'text',
            text: `### API Key Generated\n\n- **API Key**: \`${res.apiKey}\`\n- **Name**: ${res.name}\n- **Rate Limit**: ${res.rateLimit} requests/min\n- **Permissions**: ${res.permissions.join(', ')}\n- **Expires At**: ${res.expiresAt ? new Date(res.expiresAt).toISOString() : 'Never (Permanent)'}\n\n**Example Header**:\n\`Authorization: Bearer ${res.apiKey}\``
          }
        ]
      };
    }

    case 'drop_verify_api_key': {
      const res = await client.verifyApiKey();
      return {
        content: [
          {
            type: 'text',
            text: `### API Key Verified Active\n\n- **Name**: ${res.keyInfo?.name}\n- **Tier**: ${res.keyInfo?.tier}\n- **Rate Limit**: ${res.keyInfo?.rateLimit} req/min\n- **Permissions**: ${(res.keyInfo?.permissions || []).join(', ')}`
          }
        ]
      };
    }

    case 'drop_system_quota': {
      const q = await client.getQuota();
      const s = q.quota?.sanityStorage;
      return {
        content: [
          {
            type: 'text',
            text: `### Cloudflare D1 & Sanity CDN Quota Status\n\n- **Engine**: ${q.engine || 'Cloudflare D1 + Sanity CDN'}\n- **Shield Mode**: \`${q.shieldMode}\`\n- **Daily D1 Writes**: ${q.quota.dailyWrites.estimatedUsed} / ${q.quota.dailyWrites.limit} (${q.quota.dailyWrites.usagePercent}%)\n- **Daily D1 Reads**: ${q.quota.dailyReads.estimatedUsed} / ${q.quota.dailyReads.limit} (${q.quota.dailyReads.usagePercent}%)\n- **Remaining D1 Writes**: ${q.quota.dailyWrites.remaining}\n- **Active Drops**: ${q.quota?.activeDrops ?? 0}\n- **Sanity CDN Active Assets**: ${s ? `${s.activeAssets} assets (${formatBytes(s.activeBytes)} / ${formatBytes(s.limitBytes)})` : 'N/A'}`
          }
        ]
      };
    }

    case 'drop_health': {
      const res = await client.getHealth();
      return {
        content: [
          {
            type: 'text',
            text: `### Service Healthy\n\n- **Status**: ${res.status}\n- **App**: ${res.app}\n- **D1**: ${res.d1 ? 'connected' : 'unknown'}\n- **Sanity**: ${res.sanity ? 'configured' : 'missing'}\n- **Timestamp**: ${new Date(res.timestamp).toISOString()}`
          }
        ]
      };
    }

    case 'drop_system_status': {
      const s = await client.getSystemStatus();
      const features = Object.entries(s.features || {}).map(([k, v]) => `  - ${k}: ${v ? 'enabled' : 'disabled'}`).join('\n');
      return {
        content: [
          {
            type: 'text',
            text: `### System Status\n\n- **Status**: ${s.status}\n- **Version**: ${s.version}\n- **Colo**: ${s.cfColo}\n- **Metadata DB**: ${s.storageArchitecture?.metadataDatabase || 'Cloudflare D1'}\n- **Binary Storage**: ${s.storageArchitecture?.binaryStorage || 'Sanity CDN'}\n\n**Features**:\n${features}\n\n**Limits**:\n  - Max TTL: ${s.limits.maxDropTtlSeconds}s\n  - Min TTL: ${s.limits.minDropTtlSeconds}s\n  - Max Files: ${s.limits.maxFilesPerDrop}\n  - Max Text: ${s.limits.maxTextPayloadBytes} bytes\n  - Chunk Size: ${s.limits.chunkSizeBytes} bytes`
          }
        ]
      };
    }

    case 'drop_revoke_api_key': {
      const { apiKey } = args;
      const res = await client.revokeApiKey(apiKey);
      return {
        content: [
          {
            type: 'text',
            text: `✓ API key revoked successfully.`
          }
        ]
      };
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

module.exports = { TOOL_DEFINITIONS, handleToolCall };
