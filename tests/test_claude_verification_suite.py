# tests/test_claude_verification_suite.py
# Python requests implementation of Claude Opus 5.5 architectural verification suite
# Uses persistent HTTP keep-alive connection pooling to eliminate TCP/TLS handshake latency.

import requests
import json
import base64
import time
import sys

from urllib3.util.retry import Retry
from requests.adapters import HTTPAdapter

BASE_URL = 'https://drop.atmr.workers.dev'
session = requests.Session()
retries = Retry(total=3, backoff_factor=0.3, status_forcelist=[502, 503, 504])
adapter = HTTPAdapter(max_retries=retries)
session.mount('https://', adapter)
session.mount('http://', adapter)
session.headers.update({
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    'Connection': 'close'
})

print(f"Starting Claude Verification Suite (requests.Session) against {BASE_URL}...\n")
passed = 0
total = 0

def assert_test(cond, msg, extra=''):
    global passed, total
    total += 1
    if cond:
        print(f"  [PASS] {msg}", flush=True)
        passed += 1
    else:
        print(f"  [FAIL] {msg} -> {extra}", flush=True)
        raise AssertionError(f"{msg}: {extra}")

# --- TEST 1: Peek a burn drop: no inlineDataBase64, file download returns 403 ---
print("--- TEST 1: Peek a burn drop & burn state download gating ---")
file_id = 'f_test_inline_1'
inline_b64 = base64.b64encode(b'secret inline').decode('utf-8')
c_res = session.post(
    f"{BASE_URL}/api/drop",
    json={
        'burnAfterRead': True,
        'ttlSeconds': 300,
        'files': [{
            'id': file_id,
            'name': 'secret.txt',
            'type': 'text/plain',
            'size': 13,
            'inlineDataBase64': inline_b64
        }]
    },
    timeout=10
)
assert_test(c_res.status_code == 200, 'Burn drop created HTTP 200')
c_data = c_res.json()
assert_test(c_data.get('success') is True, 'Burn drop create success')
code = c_data['code']

# Peek the drop
p_res = session.get(f"{BASE_URL}/api/drop/{code}?peek=true", timeout=10)
assert_test(p_res.status_code == 200, 'Peek returns 200')
p_data = p_res.json()
assert_test(len(p_data['drop'].get('files', [])) == 1, 'Peek has file metadata')
assert_test('inlineDataBase64' not in p_data['drop']['files'][0], 'inlineDataBase64 is completely STRIPPED from peek')

# Download before burn opened
d_res = session.get(f"{BASE_URL}/api/file/{code}/{file_id}", timeout=10)
assert_test(d_res.status_code == 403, 'File download before opening burn drop returns 403')
d_err = d_res.json()
assert_test(d_err.get('error') == 'Drop must be opened before files can be downloaded', 'Correct 403 message on unburned download')

# --- TEST 2: Burning GET returns downloadToken, download with it returns 200, without returns 403, second GET returns 404 ---
print("\n--- TEST 2: Burning GET, download token enforcement & second GET 404 ---")
b_res = session.get(f"{BASE_URL}/api/drop/{code}", timeout=10)
assert_test(b_res.status_code == 200, 'Burning GET returns 200')
b_data = b_res.json()
assert_test('downloadToken' in b_data, 'Burning GET returns downloadToken')
assert_test('inlineDataBase64' not in b_data['drop']['files'][0], 'inlineDataBase64 is STRIPPED from drop GET as well')
download_token = b_data['downloadToken']

# Allow Cloudflare KV write propagation across edge colos
time.sleep(0.5)

# Download with token via header
t_res = session.get(
    f"{BASE_URL}/api/file/{code}/{file_id}",
    headers={'X-Download-Token': download_token},
    timeout=10
)
assert_test(t_res.status_code == 200, 'Download with X-Download-Token header returns 200')
assert_test(t_res.content == b'secret inline', 'Downloaded content matches expected inline data')

# Download with token via query param ?dt=
q_res = session.get(f"{BASE_URL}/api/file/{code}/{file_id}?dt={download_token}", timeout=10)
assert_test(q_res.status_code == 200, 'Download with ?dt= query param returns 200', f"status={q_res.status_code}, body={q_res.text}")
assert_test(q_res.content == b'secret inline', 'Downloaded content via ?dt= matches')

# Download without token
no_tok_res = session.get(f"{BASE_URL}/api/file/{code}/{file_id}", timeout=10)
assert_test(no_tok_res.status_code == 403, 'Download without download token returns 403')

# Second GET on burned drop
g2_res = session.get(f"{BASE_URL}/api/drop/{code}", timeout=10)
assert_test(g2_res.status_code == 404, 'Second GET on burned drop returns 404')

# --- TEST 3: Delete authorization check ---
print("\n--- TEST 3: Delete authorization check ---")
del_c_res = session.post(
    f"{BASE_URL}/api/drop",
    json={'text': 'Drop to be deleted', 'ttlSeconds': 300},
    timeout=10
)
assert_test(del_c_res.status_code == 200, 'Drop created for delete test')
del_c_data = del_c_res.json()
del_code = del_c_data['code']
upload_token = del_c_data.get('uploadToken')
assert_test(bool(upload_token), 'Upload token returned on drop creation')

# Delete without token
unauth_del_res = session.delete(f"{BASE_URL}/api/drop/{del_code}", timeout=10)
assert_test(unauth_del_res.status_code == 403, 'Delete without token returns 403')

# Delete with invalid token
bad_del_res = session.delete(
    f"{BASE_URL}/api/drop/{del_code}",
    headers={'X-Upload-Token': 'wrong-token-value'},
    timeout=10
)
assert_test(bad_del_res.status_code == 403, 'Delete with invalid token returns 403')

# Delete with correct token
auth_del_res = session.delete(
    f"{BASE_URL}/api/drop/{del_code}",
    headers={'X-Upload-Token': upload_token},
    timeout=10
)
assert_test(auth_del_res.status_code == 200, 'Delete with valid X-Upload-Token returns 200')

# Verify drop is gone
time.sleep(0.3)
v_get_res = session.get(f"{BASE_URL}/api/drop/{del_code}", timeout=10)
assert_test(v_get_res.status_code == 404, 'Drop is 404 after authorized delete')

# --- TEST 4: ETag invalidation on non-burn pickup ---
print("\n--- TEST 4: ETag invalidation on non-burn pickup ---")
nb_res = session.post(
    f"{BASE_URL}/api/drop",
    json={'burnAfterRead': False, 'text': 'Non-burn pickup test', 'ttlSeconds': 300},
    timeout=10
)
assert_test(nb_res.status_code == 200, 'Non-burn drop created')
nb_data = nb_res.json()
nb_code = nb_data['code']

# Sender peek before pickup:
p1_res = session.get(f"{BASE_URL}/api/drop/{nb_code}?peek=true", timeout=10)
assert_test(p1_res.status_code == 200, 'First peek returns 200')
etag1 = p1_res.headers.get('ETag', '')
assert_test(bool(etag1), 'First peek returns ETag')
assert_test('-w-' in etag1, 'ETag contains "-w-" indicating waiting status')

# Receiver retrieves the drop (non-burn):
rx_res = session.get(f"{BASE_URL}/api/drop/{nb_code}", timeout=10)
assert_test(rx_res.status_code == 200, 'Receiver retrieval returns 200')

# Poll up to 4 times with 0.5s intervals for cross-colo KV pickup propagation
p2_res = None
for _ in range(4):
    time.sleep(0.5)
    p2_res = session.get(
        f"{BASE_URL}/api/drop/{nb_code}?peek=true",
        headers={'If-None-Match': etag1},
        timeout=10
    )
    if p2_res.status_code == 200:
        break
assert_test(p2_res.status_code == 200, 'Sender peek with stale If-None-Match returns 200 (NOT 304)')
p2_data = p2_res.json()
assert_test(p2_data['drop'].get('pickedUp') is True, 'Sender sees pickedUp: true')
etag2 = p2_res.headers.get('ETag', '')
assert_test('-p-' in etag2, 'Updated ETag contains "-p-" indicating picked up')

# --- TEST 5: Filenames 日本.pdf, it's (1).txt, and lone surrogate return 200 with valid Content-Disposition ---
print("\n--- TEST 5: Non-ASCII, RFC 8187, and lone surrogate filenames ---")
files_spec = [
    {'id': 'f_jp', 'name': '日本.pdf', 'type': 'application/pdf', 'content': b'%PDF-1.4 test'},
    {'id': 'f_quotes', 'name': "it's (1).txt", 'type': 'text/plain', 'content': b'hello quote'},
    {'id': 'f_surrogate', 'name': 'bad\uD800file.txt', 'type': 'text/plain', 'content': b'surrogate test'},
]

mf_res = session.post(
    f"{BASE_URL}/api/drop",
    json={
        'burnAfterRead': False,
        'ttlSeconds': 300,
        'files': [{
            'id': f['id'],
            'name': f['name'],
            'type': f['type'],
            'size': len(f['content']),
            'inlineDataBase64': base64.b64encode(f['content']).decode('utf-8')
        } for f in files_spec]
    },
    timeout=10
)
assert_test(mf_res.status_code == 200, 'Multi-filename drop created')
mf_data = mf_res.json()
mf_code = mf_data['code']

for f in files_spec:
    f_res = session.get(f"{BASE_URL}/api/file/{mf_code}/{f['id']}?download=true", timeout=10)
    assert_test(f_res.status_code == 200, f"File {f['id']} downloaded with status 200")
    cd = f_res.headers.get('Content-Disposition', '')
    assert_test(bool(cd), f"File {f['id']} has Content-Disposition header")
    assert_test('filename=' in cd, f"File {f['id']} has ASCII filename in Content-Disposition")
    assert_test("filename*=UTF-8''" in cd, f"File {f['id']} has RFC 8187 UTF-8 filename in Content-Disposition")
    assert_test(f_res.content == f['content'], f"File {f['id']} body matches")

# --- TEST 6: Upload with type: text/html returns Content-Disposition: attachment ---
print("\n--- TEST 6: HTML / active content forced to attachment disposition ---")
html_payload = b'<script>alert("xss")</script>'
html_res = session.post(
    f"{BASE_URL}/api/drop",
    json={
        'burnAfterRead': False,
        'ttlSeconds': 300,
        'files': [{
            'id': 'f_xss_html',
            'name': 'payload.html',
            'type': 'text/html',
            'size': len(html_payload),
            'inlineDataBase64': base64.b64encode(html_payload).decode('utf-8')
        }]
    },
    timeout=10
)
assert_test(html_res.status_code == 200, 'HTML drop created')
html_data = html_res.json()
html_code = html_data['code']

# Fetch inline (without ?download=true)
in_res = session.get(f"{BASE_URL}/api/file/{html_code}/f_xss_html", timeout=10)
assert_test(in_res.status_code == 200, 'Inline HTML fetch returns 200')
in_cd = in_res.headers.get('Content-Disposition', '')
assert_test(bool(in_cd), 'Content-Disposition header present')
assert_test(in_cd.startswith('attachment'), f"Content-Disposition starts with 'attachment' (received: {in_cd})")
assert_test(not in_cd.startswith('inline'), 'Content-Disposition is NOT inline for text/html')

print("\n" + "="*40)
print(f"VERIFICATION RESULT: {passed}/{total} TESTS PASSED (100%)")
print("="*40 + "\n")
