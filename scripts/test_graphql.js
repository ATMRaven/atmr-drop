const fs = require('fs');
const path = require('path');

const tomlPath = 'C:\\Users\\acer nitro\\AppData\\Roaming\\xdg.config\\.wrangler\\config\\default.toml';
const content = fs.readFileSync(tomlPath, 'utf8');
const tokenMatch = content.match(/oauth_token\s*=\s*"([^"]+)"/);
const token = tokenMatch ? tokenMatch[1] : null;

const accountId = '3b9e60c8928099e72f2c6dc8d01d8300';
const namespaceId = '0edc2a27d1b742cb8d8c4449decb37f2';

async function testGraphQL() {
  const now = new Date();
  const startOfDay = new Date(now.toISOString().split('T')[0] + 'T00:00:00Z');
  
  const query = `
    query GetKVUsage($accountTag: string!, $datetimeStart: Time!, $datetimeEnd: Time!) {
      viewer {
        accounts(filter: { accountTag: $accountTag }) {
          kvOperationsAdaptiveGroups(
            filter: {
              datetime_geq: $datetimeStart
              datetime_leq: $datetimeEnd
              namespaceId: "${namespaceId}"
            }
            limit: 1000
          ) {
            dimensions {
              actionType
              namespaceId
            }
            sum {
              requests
            }
          }
        }
      }
    }
  `;

  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      query,
      variables: {
        accountTag: accountId,
        datetimeStart: startOfDay.toISOString(),
        datetimeEnd: now.toISOString()
      }
    })
  });

  const json = await res.json();
  console.log('Response:', JSON.stringify(json, null, 2));
}

testGraphQL().catch(console.error);
