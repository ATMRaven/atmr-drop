(function () {
  'use strict';

  // --- GLOBAL STATE ---
  let stagedFiles = [];
  let activeDropData = null;
  let currentView = 'send';
  let activeTab = 'send';
  let activeUploadAbort = null;
  let activeStagedObjectUrls = [];
  let activeVaultObjectUrls = [];
  let vaultRenderGeneration = 0;
  const vaultBlobCache = new Map();
  const vaultInflightFetches = new Map();
  const loadedScripts = new Map();
  let countdownTimer = null;
  let bannerTimer = null;
  let historyRefreshTimer = null;
  let isExplicitNewSend = false;
  let currentE2EEKey = null; // CryptoKey for active drop
  let currentE2EEKeyB64 = null; // Base64url key string
  let activePeerConnection = null;
  let activeDataChannel = null;
  let isP2PConnected = false;
  let qrScannerStream = null;
  let qrScannerAnimId = null;

  const SENDER_STORAGE_KEY = 'atmr_active_sender_drop';
  const VAULT_HISTORY_KEY = 'atmr_drop_vault_history';
  const THEME_STORAGE_KEY = 'atmr_drop_theme';
  const DIRECT_LINK_QR_STORAGE_KEY = 'atmr_drop_direct_link_qr';

  function createFileId() {
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const bytes = new Uint8Array(8);
      crypto.getRandomValues(bytes);
      return 'f_' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }
    return 'f_' + Math.random().toString(36).substring(2, 11);
  }

  // --- UNIVERSAL API BASE URL (MOBILE APP + WEB APP) ---
  const IS_NATIVE = Boolean(
    (typeof window !== 'undefined' && window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) ||
    (typeof window !== 'undefined' && (window.location.origin === 'https://localhost' || window.location.origin === 'capacitor://localhost' || window.location.protocol === 'file:'))
  );
  const API_ORIGIN = IS_NATIVE ? 'https://drop.atmr.workers.dev' : '';
  const PUBLIC_ORIGIN = IS_NATIVE ? 'https://drop.atmr.workers.dev' : (typeof window !== 'undefined' ? window.location.origin : 'https://drop.atmr.workers.dev');

  // --- CUSTOM CONFIRM DIALOG (replaces native confirm()) ---
  let confirmResolver = null;
  function confirmDialog({ title = 'Confirm action', message = 'Are you sure?', confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = true } = {}) {
    const modal = document.getElementById('confirm-modal');
    if (!modal) return Promise.resolve(window.confirm(message));
    const titleEl = document.getElementById('confirm-title');
    const descEl = document.getElementById('confirm-desc');
    const okBtn = document.getElementById('btn-confirm-ok');
    const cancelBtn = document.getElementById('btn-confirm-cancel');
    if (titleEl) titleEl.textContent = title;
    if (descEl) descEl.textContent = message;
    if (okBtn) {
      okBtn.textContent = confirmLabel;
      okBtn.className = danger ? 'btn-danger' : 'btn-primary';
    }
    if (cancelBtn) cancelBtn.textContent = cancelLabel;
    modal.classList.add('show');
    modal.setAttribute('aria-hidden', 'false');
    setTimeout(() => { if (okBtn) okBtn.focus(); }, 30);
    return new Promise((resolve) => {
      confirmResolver = resolve;
    });
  }

  function resolveConfirmDialog(accepted) {
    const modal = document.getElementById('confirm-modal');
    if (modal) {
      modal.classList.remove('show');
      modal.setAttribute('aria-hidden', 'true');
    }
    if (confirmResolver) {
      const fn = confirmResolver;
      confirmResolver = null;
      fn(Boolean(accepted));
    }
  }

  function setupConfirmDialog() {
    const okBtn = document.getElementById('btn-confirm-ok');
    const cancelBtn = document.getElementById('btn-confirm-cancel');
    const overlay = document.getElementById('confirm-modal-overlay');
    if (okBtn) okBtn.addEventListener('click', () => resolveConfirmDialog(true));
    if (cancelBtn) cancelBtn.addEventListener('click', () => resolveConfirmDialog(false));
    if (overlay) overlay.addEventListener('click', () => resolveConfirmDialog(false));
  }

  function copyTextSafe(text, successMsg = 'Copied to clipboard') {
    const done = () => {
      playChime('copy');
      if (successMsg) showToast(successMsg, 'clipboard');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(done).catch(() => {
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
          done();
        } catch (_) {
          showToast('Could not copy automatically', 'error');
        }
      });
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      done();
    } catch (_) {
      showToast('Could not copy automatically', 'error');
    }
    return Promise.resolve();
  }

  function openExternalUrl(url) {
    if (!url) return;
    const Browser = window.Capacitor?.Plugins?.Browser;
    if (IS_NATIVE && Browser && typeof Browser.open === 'function') {
      Browser.open({ url }).catch(() => {
        window.open(url, '_blank', 'noopener,noreferrer');
      });
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  function flashButtonLabel(btn, tempText, durationMs = 1500) {
    if (!btn) return;
    if (!btn._origHtml) btn._origHtml = btn.innerHTML;
    btn.textContent = tempText;
    clearTimeout(btn._flashTimer);
    btn._flashTimer = setTimeout(() => {
      if (btn._origHtml) btn.innerHTML = btn._origHtml;
    }, durationMs);
  }

  function getApiUrl(path) {
    if (!path) return '';
    if (path.startsWith('http://') || path.startsWith('https://')) return path;
    const clean = path.startsWith('/') ? path : '/' + path;
    return `${API_ORIGIN}${clean}`;
  }

  function dataUrlToBlob(dataUrl) {
    try {
      const parts = dataUrl.split(',');
      const mime = (parts[0].match(/:(.*?);/) || [])[1] || 'application/octet-stream';
      const binaryStr = atob(parts[1]);
      const len = binaryStr.length;
      const u8arr = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        u8arr[i] = binaryStr.charCodeAt(i);
      }
      return new Blob([u8arr], { type: mime });
    } catch (e) {
      return null;
    }
  }

  function base64ToBlob(base64, mimeType = 'application/octet-stream') {
    try {
      let clean = (base64 || '').includes(',') ? base64.split(',')[1] : base64;
      clean = clean.replace(/-/g, '+').replace(/_/g, '/');
      while (clean.length % 4) clean += '=';
      const binaryStr = atob(clean);
      const len = binaryStr.length;
      const u8arr = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        u8arr[i] = binaryStr.charCodeAt(i);
      }
      return new Blob([u8arr], { type: mimeType });
    } catch (e) {
      return null;
    }
  }

  function uint8ArrayToBase64(bytes) {
    if (!bytes) return '';
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const len = u8.byteLength;
    const chunkSize = 0x8000; // 32KB chunks completely prevent call stack overflow
    let binary = '';
    for (let i = 0; i < len; i += chunkSize) {
      binary += String.fromCharCode.apply(null, u8.subarray(i, Math.min(len, i + chunkSize)));
    }
    return btoa(binary);
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = reader.result;
        if (typeof res === 'string') {
          const parts = res.split(',');
          resolve(parts[1] || parts[0]);
        } else {
          resolve('');
        }
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = reader.result;
        if (typeof res === 'string') {
          const parts = res.split(',');
          resolve(parts[1] || parts[0]);
        } else {
          resolve('');
        }
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  async function downloadBlob(blob, filename) {
    if (!blob) return;
    const safeFilename = filename || 'download_' + Date.now();

    // 1. Native Capacitor File Downloader Plugin (Android)
    const FileDownloader = window.Capacitor?.Plugins?.FileDownloader;
    if (FileDownloader) {
      try {
        // Proactively request Android permissions
        try {
          if (typeof FileDownloader.requestFilePermissions === 'function') {
            await FileDownloader.requestFilePermissions();
          } else if (typeof FileDownloader.requestPermissions === 'function') {
            await FileDownloader.requestPermissions({ permissions: ['storage', 'notifications'] });
          }
        } catch (permErr) {
          console.warn('FileDownloader permission check notice:', permErr);
        }

        const b64 = await blobToBase64(blob);
        const result = await FileDownloader.saveFile({
          filename: safeFilename,
          data: b64,
          mimeType: blob.type || 'application/octet-stream'
        });

        playChime('copy');
        showToast(`Saved "${safeFilename}" to Downloads!`);
        return result;
      } catch (nativeErr) {
        console.warn('Native FileDownloader save failed, proceeding with browser download fallback:', nativeErr);
        const errStr = (nativeErr && (nativeErr.message || nativeErr.error)) || String(nativeErr);
        if (errStr.includes('Storage permission') || errStr.includes('PERMISSION_DENIED') || errStr.includes('denied')) {
          if (typeof FileDownloader.openAppSettings === 'function') {
            showToast('Storage permission needed. Tap here to open Settings.', 5000, () => {
              FileDownloader.openAppSettings().catch(() => {});
            });
          } else {
            showToast('Storage permission required. Falling back to browser...');
          }
        }
        // Seamlessly continue to browser download fallback below!
      }
    }

    // 2. Browser standard download fallback (works inside mobile web & WebView)
    try {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = safeFilename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      playChime('copy');
      showToast(`Downloading "${safeFilename}"...`);
    } catch (e) {
      console.error('Browser download failed:', e);
      // 3. Last-resort Capacitor native share sheet fallback
      if (window.Capacitor?.Plugins?.Share) {
        try {
          await window.Capacitor.Plugins.Share.share({
            title: safeFilename,
            text: `Download file: ${safeFilename}`,
            dialogTitle: `Save or share ${safeFilename}`
          });
          return;
        } catch (sErr) {}
      }
      showToast('Download failed');
    }
  }

  async function triggerDirectDownload(url, filename, headers = null) {
    if (!url) return;
    const safeFilename = filename || 'download_' + Date.now();
    const fullUrl = getApiUrl(url);

    // 1. Native Capacitor File Downloader Plugin (Android)
    const FileDownloader = window.Capacitor?.Plugins?.FileDownloader;
    if (FileDownloader) {
      try {
        try {
          if (typeof FileDownloader.requestFilePermissions === 'function') {
            await FileDownloader.requestFilePermissions();
          } else if (typeof FileDownloader.requestPermissions === 'function') {
            await FileDownloader.requestPermissions({ permissions: ['storage', 'notifications'] });
          }
        } catch (permErr) {
          console.warn('FileDownloader permission check notice:', permErr);
        }

        const dlOpts = { url: fullUrl, filename: safeFilename };
        if (headers && typeof headers === 'object') {
          dlOpts.headers = headers;
        }
        const result = await FileDownloader.downloadUrl(dlOpts);

        playChime('copy');
        showToast(`Downloading "${safeFilename}" to Downloads...`);
        return result;
      } catch (nativeErr) {
        console.warn('Native downloadUrl error, trying fetch blob fallback:', nativeErr);
        try {
          const resp = await fetch(fullUrl, headers ? { headers } : undefined);
          const blob = await resp.blob();
          return await downloadBlob(blob, safeFilename);
        } catch (fErr) {
          console.warn('Fetch fallback failed:', fErr);
        }
      }
    }

    // 2. Browser standard download fallback
    const a = document.createElement('a');
    a.href = fullUrl;
    if (safeFilename) a.download = safeFilename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    playChime('copy');
    showToast(`Downloading "${safeFilename}"...`);
  }

  function loadScriptOnce(src) {
    if (loadedScripts.has(src)) return loadedScripts.get(src);
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing && existing.dataset.loaded === '1') {
      return Promise.resolve();
    }
    const promise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => {
        s.dataset.loaded = '1';
        resolve();
      };
      s.onerror = () => {
        loadedScripts.delete(src);
        reject(new Error(`Failed to load ${src}`));
      };
      document.head.appendChild(s);
    });
    loadedScripts.set(src, promise);
    return promise;
  }

  function ensureQrCodeLib() {
    if (typeof window.qrcode === 'function' || typeof window.QRCode === 'function') {
      return Promise.resolve();
    }
    return loadScriptOnce('vendor/qrcode.js');
  }

  function ensureJsZipLib() {
    if (typeof window.JSZip === 'function') {
      return Promise.resolve();
    }
    return loadScriptOnce('vendor/jszip.min.js');
  }

  function ensureJsQrLib() {
    if (typeof window.jsQR === 'function') {
      return Promise.resolve();
    }
    return loadScriptOnce('vendor/jsqr.min.js');
  }

  // --- SOUND SYSTEM (LAZY ON-DEMAND LOADING) ---
  let audioCtx = null;
  const DROP_SOUND_PATHS = [
    'sounds/drop_1.mp3',
    'sounds/drop_2.mp3',
    'sounds/drop_3.mp3',
    'sounds/drop_4.mp3',
    'sounds/drop_5.mp3',
    'sounds/drop_6.mp3',
    'sounds/drop_7.mp3'
  ];
  const dropSoundCache = new Array(DROP_SOUND_PATHS.length).fill(null);
  let soundPop = null;

  let isSoundMuted = typeof window !== 'undefined' && localStorage.getItem('atmr_drop_sound_muted') === 'true';

  function getRandomDropSound() {
    const idx = Math.floor(Math.random() * DROP_SOUND_PATHS.length);
    if (!dropSoundCache[idx]) {
      const a = new Audio(DROP_SOUND_PATHS[idx]);
      a.preload = 'none';
      dropSoundCache[idx] = a;
    }
    return dropSoundCache[idx];
  }

  function getPopSound() {
    if (!soundPop) {
      soundPop = new Audio('sounds/drop_pop.mp3');
      soundPop.preload = 'none';
    }
    return soundPop;
  }

  function playChime(type) {
    if (isSoundMuted) return;
    try {
      if (type === 'success') {
        const audio = getRandomDropSound();
        if (audio) {
          audio.currentTime = 0;
          audio.volume = 0.9;
          const playPromise = audio.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch(() => playSyntheticChime('success'));
          }
          return;
        }
      } else {
        const audio = getPopSound();
        if (audio) {
          audio.currentTime = 0;
          audio.volume = 0.85;
          const playPromise = audio.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch(() => playSyntheticChime('copy'));
          }
          return;
        }
      }
    } catch (e) {}
    playSyntheticChime(type);
  }

  function playSyntheticChime(type) {
    if (isSoundMuted) return;
    if (!audioCtx && typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)) {
      try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (_) {}
    }
    if (!audioCtx) return;
    try {
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;
      if (type === 'success') {
        const osc1 = audioCtx.createOscillator();
        const osc2 = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        const filter = audioCtx.createBiquadFilter();

        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(2600, now);
        filter.frequency.exponentialRampToValueAtTime(700, now + 0.38);

        osc1.type = 'sine';
        osc1.frequency.setValueAtTime(587.33, now);
        osc1.frequency.exponentialRampToValueAtTime(880, now + 0.08);

        osc2.type = 'sine';
        osc2.frequency.setValueAtTime(1174.66, now);
        osc2.frequency.exponentialRampToValueAtTime(1760, now + 0.08);

        gain.gain.setValueAtTime(0.12, now);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);

        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(filter);
        filter.connect(audioCtx.destination);

        osc1.start(now);
        osc2.start(now);
        osc1.stop(now + 0.38);
        osc2.stop(now + 0.38);
      } else {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1100, now);
        osc.frequency.exponentialRampToValueAtTime(320, now + 0.05);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now);
        osc.stop(now + 0.05);
      }
    } catch (e) {}
  }

  // --- CRYPTO ENGINE: ZERO-KNOWLEDGE AES-256-GCM ---
  const CryptoEngine = {
    async generateKey() {
      return await crypto.subtle.generateKey(
        { name: 'AES-GCM', length: 256 },
        true,
        ['encrypt', 'decrypt']
      );
    },
    async exportKeyB64(key) {
      const raw = await crypto.subtle.exportKey('raw', key);
      return uint8ArrayToBase64(new Uint8Array(raw))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },
    async importKeyB64(b64) {
      let base64 = b64.replace(/-/g, '+').replace(/_/g, '/');
      while (base64.length % 4) base64 += '=';
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return await crypto.subtle.importKey(
        'raw',
        bytes,
        { name: 'AES-GCM', length: 256 },
        true,
        ['encrypt', 'decrypt']
      );
    },
    async encryptBytes(buffer, key) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        key,
        buffer
      );
      const result = new Uint8Array(12 + ciphertext.byteLength);
      result.set(iv, 0);
      result.set(new Uint8Array(ciphertext), 12);
      return result;
    },
    async decryptBytes(encryptedBuffer, key) {
      const bytes = new Uint8Array(encryptedBuffer);
      if (bytes.byteLength < 12) throw new Error('Encrypted payload too short');
      const iv = bytes.slice(0, 12);
      const ciphertext = bytes.slice(12);
      return await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv },
        key,
        ciphertext
      );
    },
    async encryptText(text, key) {
      const encoder = new TextEncoder();
      const encoded = encoder.encode(text);
      const encrypted = await this.encryptBytes(encoded, key);
      return uint8ArrayToBase64(encrypted);
    },
    async decryptText(b64, key) {
      const binary = atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const decrypted = await this.decryptBytes(bytes, key);
      const decoder = new TextDecoder();
      return decoder.decode(decrypted);
    },
    async packAndEncryptZeroDb(data, key) {
      const jsonStr = JSON.stringify(data);
      const encoder = new TextEncoder();
      const rawBytes = encoder.encode(jsonStr);
      let payloadBytes = rawBytes;
      let isGzipped = false;
      if (typeof CompressionStream !== 'undefined') {
        try {
          const cs = new CompressionStream('gzip');
          const stream = new Response(rawBytes).body.pipeThrough(cs);
          const compressed = await new Response(stream).arrayBuffer();
          if (compressed.byteLength < rawBytes.byteLength) {
            payloadBytes = new Uint8Array(compressed);
            isGzipped = true;
          }
        } catch (e) {}
      }
      const flagged = new Uint8Array(1 + payloadBytes.byteLength);
      flagged[0] = isGzipped ? 0x01 : 0x00;
      flagged.set(payloadBytes, 1);
      const encrypted = await this.encryptBytes(flagged, key);
      return uint8ArrayToBase64(encrypted).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },
    async unpackAndDecryptZeroDb(b64url, key) {
      let base64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
      while (base64.length % 4) base64 += '=';
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const decryptedBuf = await this.decryptBytes(bytes, key);
      const decrypted = new Uint8Array(decryptedBuf);
      const isGzipped = decrypted[0] === 0x01;
      const payloadData = decrypted.slice(1);
      let jsonBytes = payloadData;
      if (isGzipped && typeof DecompressionStream !== 'undefined') {
        const ds = new DecompressionStream('gzip');
        const stream = new Response(payloadData).body.pipeThrough(ds);
        const decompressedBuf = await new Response(stream).arrayBuffer();
        jsonBytes = new Uint8Array(decompressedBuf);
      }
      const decoder = new TextDecoder();
      return JSON.parse(decoder.decode(jsonBytes));
    }
  };

  // --- NATIVE BROWSER GZIP STREAMING UTILITIES ---
  async function compressFileIfBeneficial(fileBlob, fileName) {
    if (!fileBlob || fileBlob.size > 2 * 1024 * 1024 || fileBlob.size < 1024) {
      return { blob: fileBlob, isCompressed: false };
    }
    const lower = (fileName || '').toLowerCase();
    const alreadyCompressed = /\.(zip|gz|tar|tgz|bz2|xz|7z|rar|mp4|mov|avi|mkv|webm|mp3|m4a|aac|flac|ogg|opus|m4v|3gp|jpg|jpeg|png|webp|gif|avif|heic|apk|pdf|docx|xlsx|pptx|epub|exe|msi|dmg|iso|bin|img|deb|rpm|wasm|woff2|psd|ts)$/.test(lower);
    if (alreadyCompressed || typeof CompressionStream === 'undefined') {
      return { blob: fileBlob, isCompressed: false };
    }
    try {
      const cs = new CompressionStream('gzip');
      const stream = fileBlob.stream().pipeThrough(cs);
      const compressedBlob = await new Response(stream).blob();
      if (compressedBlob.size < fileBlob.size * 0.95) {
        return { blob: compressedBlob, isCompressed: true };
      }
    } catch (e) {}
    return { blob: fileBlob, isCompressed: false };
  }

  async function decompressFileIfCompressed(blob, isCompressed) {
    if (!isCompressed || typeof DecompressionStream === 'undefined') return blob;
    try {
      const ds = new DecompressionStream('gzip');
      const stream = blob.stream().pipeThrough(ds);
      return await new Response(stream).blob();
    } catch (e) {
      return blob;
    }
  }

  // --- DOM ELEMENTS ---
  const tabSend = document.getElementById('tab-send');
  const tabReceive = document.getElementById('tab-receive');

  const viewSend = document.getElementById('view-send');
  const viewReceive = document.getElementById('view-receive');
  const viewShare = document.getElementById('view-share');
  const viewVault = document.getElementById('view-vault');

  // Header & Vault History
  const btnOpenHistory = document.getElementById('btn-open-history');
  const historyBadgeCount = document.getElementById('history-badge-count');
  const historyModal = document.getElementById('history-modal');
  const historyModalOverlay = document.getElementById('history-modal-overlay');
  const btnCloseHistory = document.getElementById('btn-close-history');
  const historyList = document.getElementById('history-list');
  const historyEmpty = document.getElementById('history-empty');
  const btnClearHistory = document.getElementById('btn-clear-history');
  const historyFilterBtns = document.querySelectorAll('.history-filter-btn');

  // Active Drop Banner
  const activeDropBanner = document.getElementById('active-drop-banner');
  const activeBannerPin = document.getElementById('active-banner-pin');
  const activeBannerTime = document.getElementById('active-banner-time');
  const btnBannerView = document.getElementById('btn-banner-view');
  const btnBannerDismiss = document.getElementById('btn-banner-dismiss');

  // PIN inputs
  const pinCells = [
    document.getElementById('pin-digit-1'),
    document.getElementById('pin-digit-2'),
    document.getElementById('pin-digit-3'),
    document.getElementById('pin-digit-4')
  ];
  const btnFetchDrop = document.getElementById('btn-fetch-drop');
  const btnScanQr = document.getElementById('btn-scan-qr');

  // QR Scanner Modal
  const qrScannerModal = document.getElementById('qr-scanner-modal');
  const qrModalOverlay = document.getElementById('qr-modal-overlay');
  const btnCloseQrScanner = document.getElementById('btn-close-qr-scanner');
  const qrVideo = document.getElementById('qr-video');
  const qrCanvas = document.getElementById('qr-canvas');
  const qrStatusHint = document.getElementById('qr-status-hint');

  // Send elements
  const inputText = document.getElementById('input-text');
  const liveInputBar = document.getElementById('live-input-bar');
  const liveTagBadge = document.getElementById('live-tag-badge');
  const liveTagDesc = document.getElementById('live-tag-desc');
  const liveStats = document.getElementById('live-stats');
  const dropzone = document.getElementById('dropzone');
  const fileInput = document.getElementById('file-input');
  const folderInput = document.getElementById('folder-input');
  const btnFolderSnap = document.getElementById('btn-folder-snap');
  const btnCamera = document.getElementById('btn-camera');
  const stagedChipsList = document.getElementById('staged-files-list');

  // Advanced Options
  const btnToggleAdvanced = document.getElementById('btn-toggle-advanced');
  const advancedDrawer = document.getElementById('advanced-drawer');
  const inputCustomPin = document.getElementById('input-custom-pin');
  const checkE2EE = document.getElementById('check-e2ee');
  const checkZeroDb = document.getElementById('check-zero-db');

  const selectTtl = document.getElementById('select-ttl');
  const ttlLimitNotice = document.getElementById('ttl-limit-notice');
  const checkBurn = document.getElementById('check-burn');
  const btnSendDrop = document.getElementById('btn-send-drop');

  // Progress Bar
  const uploadProgressContainer = document.getElementById('upload-progress-container');
  const uploadProgressBar = document.getElementById('upload-progress-bar');
  const uploadStatusText = document.getElementById('upload-status-text');
  const uploadPercentBadge = document.getElementById('upload-percent-badge');
  const uploadBytesText = document.getElementById('upload-bytes-text');
  const uploadSpeedText = document.getElementById('upload-speed-text');

  // Share elements
  const sharePickupBanner = document.getElementById('share-pickup-banner');
  const sharePinCode = document.getElementById('share-pin-code');
  const shareTimeLeft = document.getElementById('share-time-left');
  const shareStatusDot = document.getElementById('share-status-dot');
  const shareStatusText = document.getElementById('share-status-text');
  const shareDropInfo = document.getElementById('share-drop-info');
  const sharePayloadBadge = document.getElementById('share-payload-badge');
  const shareBadgeIcon = document.getElementById('share-badge-icon');
  const shareBadgeText = document.getElementById('share-badge-text');
  const sharePayloadStat = document.getElementById('share-payload-stat');
  const shareLinkBox = document.getElementById('share-link-box');
  const shareLinkDomain = document.getElementById('share-link-domain');
  const shareLinkUrl = document.getElementById('share-link-url');
  const shareLinkOpenBtn = document.getElementById('share-link-open-btn');
  const shareTextBox = document.getElementById('share-text-box');
  const shareTextSnippet = document.getElementById('share-text-snippet');
  const shareFilesBox = document.getElementById('share-files-box');
  const shareFilesChips = document.getElementById('share-files-chips');
  const shareE2eeBadge = document.getElementById('share-e2ee-badge');
  const shareZeroDbBadge = document.getElementById('share-zero-db-badge');
  const shareP2pBadge = document.getElementById('share-p2p-badge');
  const shareP2pText = document.getElementById('share-p2p-text');
  const shareQrcodeCanvas = document.getElementById('share-qrcode-canvas');
  const shareDirectUrl = document.getElementById('share-direct-url');
  const btnCopyUrl = document.getElementById('btn-copy-url');
  const btnCopyPin = document.getElementById('btn-copy-pin');
  const shareBurnBadge = document.getElementById('share-burn-badge');
  const btnViewVaultSender = document.getElementById('btn-view-vault-sender');
  const btnCancelDrop = document.getElementById('btn-cancel-drop');
  const btnNewSend = document.getElementById('btn-new-send');

  // Vault elements
  const receiveExpiryText = document.getElementById('receive-expiry-text');
  const receiveBurnNotice = document.getElementById('receive-burn-notice');
  const vaultE2eeBadge = document.getElementById('vault-e2ee-badge');
  const vaultZeroDbBadge = document.getElementById('vault-zero-db-badge');
  const vaultP2pBadge = document.getElementById('vault-p2p-badge');
  const receivedLinkHero = document.getElementById('received-link-hero');
  const vaultLinkDomain = document.getElementById('vault-link-domain');
  const vaultLinkUrl = document.getElementById('vault-link-url');
  const vaultLinkOpenBtn = document.getElementById('vault-link-open-btn');
  const vaultLinkCopyBtn = document.getElementById('vault-link-copy-btn');
  const receivedTextContainer = document.getElementById('received-text-container');
  const receivedTextLabel = document.getElementById('received-text-label');
  const receivedTextBadge = document.getElementById('received-text-badge');
  const btnOpenReceivedLink = document.getElementById('btn-open-received-link');
  const btnCopyReceivedText = document.getElementById('btn-copy-received-text');
  const receivedTextContent = document.getElementById('received-text-content');
  const receivedImagesContainer = document.getElementById('received-images-container');
  const imagesCount = document.getElementById('images-count');
  const receivedImagesGrid = document.getElementById('received-images-grid');
  const receivedFilesContainer = document.getElementById('received-files-container');
  const filesCount = document.getElementById('files-count');
  const receivedFilesList = document.getElementById('received-files-list');
  const btnDownloadAllZip = document.getElementById('btn-download-all-zip');
  const btnReceiveAnother = document.getElementById('btn-receive-another');

  // Mobile App Banner
  const mobileAppBanner = document.getElementById('mobile-app-banner');
  const btnDismissAppBanner = document.getElementById('btn-dismiss-app-banner');

  // Camera Modal elements
  const cameraModal = document.getElementById('camera-modal');
  const cameraVideo = document.getElementById('camera-video');
  const cameraCanvas = document.getElementById('camera-canvas');
  const btnCameraClose = document.getElementById('btn-camera-close');
  const btnCameraSnap = document.getElementById('btn-camera-snap');
  let cameraStream = null;

  // Audio Recorder Modal elements
  const btnRecordAudio = document.getElementById('btn-record-audio');
  const audioRecorderModal = document.getElementById('audio-recorder-modal');
  const btnAudioClose = document.getElementById('btn-audio-close');
  const audioWaveformBars = document.getElementById('audio-waveform-bars');
  const audioRecordingPulse = document.getElementById('audio-recording-pulse');
  const audioTimerText = document.getElementById('audio-timer-text');
  const audioStatusHint = document.getElementById('audio-status-hint');
  const audioPreviewContainer = document.getElementById('audio-preview-container');
  const audioPlayerPreview = document.getElementById('audio-player-preview');
  const audioIdleControls = document.getElementById('audio-idle-controls');
  const audioRecordingControls = document.getElementById('audio-recording-controls');
  const audioReviewControls = document.getElementById('audio-review-controls');
  const btnAudioStart = document.getElementById('btn-audio-start');
  const btnAudioPause = document.getElementById('btn-audio-pause');
  const btnAudioPauseLabel = document.getElementById('btn-audio-pause-label');
  const btnAudioStop = document.getElementById('btn-audio-stop');
  const btnAudioRetake = document.getElementById('btn-audio-retake');
  const btnAudioAttach = document.getElementById('btn-audio-attach');

  // --- INITIALIZATION ---
  function triggerShake(el) {
    if (!el) return;
    el.classList.remove('anim-shake');
    void el.offsetWidth;
    el.classList.add('anim-shake');
    clearTimeout(el._shakeTimer);
    el._shakeTimer = setTimeout(() => el.classList.remove('anim-shake'), 380);
  }

  function setCardBusy(busy) {
    const card = document.querySelector('.app-card');
    if (card) card.classList.toggle('is-busy', Boolean(busy));
  }

  function setButtonLoading(btn, loading, label) {
    if (!btn) return;
    btn.disabled = Boolean(loading);
    btn.classList.toggle('is-loading', Boolean(loading));
    const spinner = btn.querySelector('.btn-spinner');
    if (spinner) spinner.classList.toggle('hidden', !loading);
    const textEl = btn.querySelector('.btn-text');
    if (label !== undefined) {
      if (textEl) textEl.textContent = label;
      else btn.textContent = label;
    }
  }

  function replayClass(el, className, durationMs = 900) {
    if (!el) return;
    el.classList.remove(className);
    void el.offsetWidth;
    el.classList.add(className);
    clearTimeout(el[`_replay_${className}`]);
    el[`_replay_${className}`] = setTimeout(() => el.classList.remove(className), durationMs);
  }

  function syncTabControlIndicator() {
    const ctrl = document.querySelector('.tab-control');
    if (ctrl) ctrl.setAttribute('data-active-tab', activeTab === 'receive' ? 'receive' : 'send');
  }

  // --- GRAVITY-TRUE LIQUID WATER-DROP CHOREOGRAPHY ENGINE ---
  const LiquidDropStage = (() => {
    let timers = [];

    function isReducedMotion() {
      try {
        return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      } catch (_) {
        return false;
      }
    }

    function getStage() {
      return document.getElementById('drop-stage-overlay');
    }

    function trackTimer(fn, ms) {
      const id = setTimeout(() => {
        timers = timers.filter(t => t !== id);
        fn();
      }, ms);
      timers.push(id);
      return id;
    }

    function clear() {
      while (timers.length > 0) {
        clearTimeout(timers.pop());
      }
      const stage = getStage();
      if (stage) stage.innerHTML = '';
      const card = document.querySelector('.app-card');
      if (card) card.classList.remove('liquid-absorbing');
    }

    function getCardCenter() {
      const card = document.querySelector('.app-card');
      if (card) {
        const r = card.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          return { x: r.left + r.width / 2, y: r.top + Math.min(r.height * 0.48, 220) };
        }
      }
      return { x: window.innerWidth / 2, y: window.innerHeight * 0.45 };
    }

    function extractWordTokens(rawText) {
      const cleaned = (rawText || '').trim();
      if (!cleaned) return [];
      const parts = cleaned.split(/\s+/).filter(Boolean);
      if (parts.length === 1 && /^https?:\/\//i.test(parts[0])) {
        try {
          const u = new URL(parts[0]);
          const segs = [u.hostname.replace(/^www\./, '')];
          const pathSegs = u.pathname.split('/').filter(Boolean).slice(0, 2);
          pathSegs.forEach(s => segs.push('/' + (s.length > 14 ? s.slice(0, 13) + '…' : s)));
          return segs.slice(0, 3);
        } catch (_) {}
      }
      return parts.slice(0, 7).map(w => (w.length > 16 ? w.slice(0, 15) + '…' : w));
    }

    function spawnRipples(x, y, count = 2, baseSize = 82, scale = 3.1) {
      const stage = getStage();
      if (!stage) return;
      for (let i = 0; i < count; i++) {
        const rip = document.createElement('div');
        rip.className = 'liquid-ripple';
        rip.style.setProperty('--rip-x', `${x}px`);
        rip.style.setProperty('--rip-y', `${y}px`);
        rip.style.setProperty('--rip-size', `${baseSize}px`);
        rip.style.setProperty('--rip-scale', String(scale - i * 0.42));
        rip.style.setProperty('--rip-delay', `${i * 90}ms`);
        rip.style.setProperty('--rip-dur', `${540 + i * 90}ms`);
        stage.appendChild(rip);
        trackTimer(() => rip.remove(), 740 + i * 90);
      }
    }

    function spawnSplashBeads(x, y, count = 9, spread = 96) {
      const stage = getStage();
      if (!stage) return;
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + ((i % 2 === 0 ? 1 : -1) * 0.16);
        const dist = spread * (0.72 + ((i * 37) % 100) / 190);
        const bx = Math.cos(angle) * dist;
        const by = Math.sin(angle) * dist * 0.84;
        const size = 6 + ((i * 5) % 6);
        const bead = document.createElement('div');
        bead.className = 'liquid-bead';
        bead.style.setProperty('--bead-x', `${x}px`);
        bead.style.setProperty('--bead-y', `${y}px`);
        bead.style.setProperty('--bead-size', `${size}px`);
        bead.style.setProperty('--bx', `${bx.toFixed(1)}px`);
        bead.style.setProperty('--by', `${by.toFixed(1)}px`);
        bead.style.setProperty('--bead-delay', `${(i % 3) * 18}ms`);
        bead.style.setProperty('--bead-dur', `${380 + (i % 4) * 36}ms`);
        stage.appendChild(bead);
        trackTimer(() => bead.remove(), 600);
      }
    }

    function createDropletEl(x, y, size = 94) {
      const el = document.createElement('div');
      el.className = 'liquid-droplet';
      el.style.setProperty('--drop-x', `${x}px`);
      el.style.setProperty('--drop-y', `${y}px`);
      el.style.setProperty('--drop-size', `${size}px`);
      el.innerHTML =
        '<div class="water-wake"></div>' +
        '<div class="water-neck"></div>' +
        '<div class="water-orb-body"></div>';
      return el;
    }

    function playBootSplash() {
      if (isReducedMotion()) return;
      const stage = getStage();
      const brandMark = document.querySelector('.brand-mark');
      if (!stage || !brandMark) return;
      const r = brandMark.getBoundingClientRect();
      if (r.width === 0) return;
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;

      const drop = document.createElement('div');
      drop.className = 'boot-droplet-wrap';
      drop.style.setProperty('--drop-x', `${x}px`);
      drop.style.setProperty('--drop-y', `${y}px`);
      drop.innerHTML = '<div class="water-orb-body"></div>';
      stage.appendChild(drop);

      trackTimer(() => {
        spawnRipples(x, y, 2, 34, 3.0);
        spawnSplashBeads(x, y, 4, 32);
      }, 340);

      trackTimer(() => {
        drop.remove();
      }, 460);
    }

    function beginSendCoalesce({ text = '', stagedFiles: files = [] } = {}) {
      if (isReducedMotion()) {
        return {
          waitReady: Promise.resolve(),
          dropDownAndClear: () => Promise.resolve(),
          launchAndClear: () => Promise.resolve(),
          abort: () => {}
        };
      }
      clear();
      const stage = getStage();
      const card = document.querySelector('.app-card');
      if (!stage || !card) {
        return {
          waitReady: Promise.resolve(),
          dropDownAndClear: () => Promise.resolve(),
          launchAndClear: () => Promise.resolve(),
          abort: () => {}
        };
      }

      const center = getCardCenter();
      card.classList.add('liquid-absorbing');

      const droplet = createDropletEl(center.x, center.y, 92);
      droplet.classList.add('forming');
      droplet.style.setProperty('--drop-prev-swell', '1');
      droplet.style.setProperty('--drop-swell', '1');
      stage.appendChild(droplet);

      let tokenIdx = 0;
      let swell = 1.0;

      // Swallow individual real words from the composer so the user sees them lift & swirl into the orb
      const words = extractWordTokens(text);
      if (words.length > 0) {
        const composer = document.querySelector('.composer-box');
        if (composer) {
          const r = composer.getBoundingClientRect();
          const usableW = Math.max(160, r.width - 36);
          const cols = Math.min(4, Math.max(2, words.length));
          words.forEach((word, wi) => {
            const row = Math.floor(wi / cols);
            const col = wi % cols;
            const rowCount = row === Math.floor((words.length - 1) / cols)
              ? ((words.length - 1) % cols) + 1
              : cols;
            const startX = r.left + 18 + (usableW * (col + 0.5)) / rowCount;
            const startY = r.top + 28 + row * 34;
            const dx = center.x - startX;
            const dy = center.y - startY;
            // Subtle curved lateral swirl into the meniscus
            const swirlSign = (wi % 2 === 0 ? -1 : 1);
            const arcX = (dx * 0.28 + swirlSign * 26).toFixed(1);
            const arcY = (dy * 0.22 - 14).toFixed(1);

            const tok = document.createElement('div');
            tok.className = 'liquid-token is-word';
            tok.style.left = `${startX}px`;
            tok.style.top = `${startY}px`;
            tok.style.marginLeft = '-38px';
            tok.style.marginTop = '-14px';
            tok.style.minWidth = '54px';
            tok.style.maxWidth = '126px';
            tok.style.setProperty('--dx', `${dx.toFixed(1)}px`);
            tok.style.setProperty('--dy', `${dy.toFixed(1)}px`);
            tok.style.setProperty('--arc-x', `${arcX}px`);
            tok.style.setProperty('--arc-y', `${arcY}px`);
            tok.style.setProperty('--rot', `${swirlSign * (8 + (wi * 5) % 12)}deg`);
            tok.style.setProperty('--tok-delay', `${tokenIdx * 42}ms`);
            tok.style.setProperty('--tok-dur', '490ms');
            tok.innerHTML = `<span class="liquid-token-label">${escapeHtml(word)}</span>`;
            stage.appendChild(tok);
            tokenIdx++;
          });
        }
      }

      // Swallow up to 6 real staged file preview cards from their exact positions
      const stagedEls = Array.from(document.querySelectorAll('#staged-files-list .staged-preview-card')).slice(0, 6);
      stagedEls.forEach((el, i) => {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return;
        const startX = r.left + r.width / 2;
        const startY = r.top + r.height / 2;
        const dx = center.x - startX;
        const dy = center.y - startY;
        const swirlSign = (tokenIdx % 2 === 0 ? 1 : -1);
        const img = el.querySelector('img');
        const tok = document.createElement('div');
        const w = Math.min(72, Math.max(48, r.width * 0.74));
        const h = img ? w : 34;
        tok.className = img ? 'liquid-token is-media' : 'liquid-token is-file';
        tok.style.left = `${startX - w / 2}px`;
        tok.style.top = `${startY - h / 2}px`;
        tok.style.width = `${w}px`;
        tok.style.height = `${h}px`;
        tok.style.setProperty('--dx', `${dx.toFixed(1)}px`);
        tok.style.setProperty('--dy', `${dy.toFixed(1)}px`);
        tok.style.setProperty('--arc-x', `${(dx * 0.3 + swirlSign * 22).toFixed(1)}px`);
        tok.style.setProperty('--arc-y', `${(dy * 0.24 - 16).toFixed(1)}px`);
        tok.style.setProperty('--rot', `${swirlSign * (10 + (tokenIdx * 5) % 14)}deg`);
        tok.style.setProperty('--tok-delay', `${Math.min(tokenIdx, 8) * 42}ms`);
        tok.style.setProperty('--tok-dur', '490ms');

        if (img && img.src) {
          tok.innerHTML = `<img src="${img.src}" class="liquid-token-img" alt="">`;
        } else {
          const fname = (files[i] && files[i].name) || 'file';
          tok.innerHTML = `${renderFileSvg(fname, false, 14)}<span class="liquid-token-label">${escapeHtml(fname.slice(0, 10))}</span>`;
        }
        stage.appendChild(tok);
        tokenIdx++;
      });

      // Swell and slosh the orb progressively as words & files enter the meniscus
      const wobbleCount = Math.min(Math.max(1, tokenIdx), 5);
      for (let k = 0; k < wobbleCount; k++) {
        trackTimer(() => {
          const prevSwell = swell;
          swell = Math.min(1.24, swell + 0.048);
          droplet.style.setProperty('--drop-prev-swell', prevSwell.toFixed(3));
          droplet.style.setProperty('--drop-swell', swell.toFixed(3));
          droplet.classList.remove('forming', 'swallowing');
          void droplet.offsetWidth;
          droplet.classList.add('swallowing');
          spawnRipples(center.x, center.y, 1, 84, 1.85);
        }, 280 + k * 66);
      }

      let aborted = false;
      const readyMs = Math.max(620, 420 + Math.min(tokenIdx, 8) * 44);
      const waitReady = new Promise((resolve) => trackTimer(resolve, readyMs));

      const dropDownAndClear = () => {
        if (aborted) return Promise.resolve();
        return new Promise((resolve) => {
          droplet.classList.remove('forming', 'swallowing');
          void droplet.offsetWidth;
          droplet.classList.add('falling-send');
          // Emit detach ripple & micro beads as the heavy drop pulls free downward
          spawnRipples(center.x, center.y + 8, 2, 86, 2.85);
          spawnSplashBeads(center.x, center.y + 12, 6, 64);
          card.classList.remove('liquid-absorbing');
          trackTimer(() => {
            resolve();
            clear();
          }, 520);
        });
      };

      return {
        waitReady,
        dropDownAndClear,
        launchAndClear: dropDownAndClear,
        abort: () => {
          aborted = true;
          clear();
        }
      };
    }

    function playQuickFall() {
      if (isReducedMotion()) return Promise.resolve();
      clear();
      const stage = getStage();
      if (!stage) return Promise.resolve();
      const center = getCardCenter();
      const droplet = createDropletEl(center.x, center.y, 88);
      droplet.style.setProperty('--drop-swell', '1.12');
      droplet.classList.add('forming');
      stage.appendChild(droplet);
      return new Promise((resolve) => {
        trackTimer(() => {
          droplet.classList.remove('forming');
          void droplet.offsetWidth;
          droplet.classList.add('falling-send');
          spawnRipples(center.x, center.y + 8, 2, 80, 2.75);
          spawnSplashBeads(center.x, center.y + 12, 5, 60);
        }, 120);
        trackTimer(() => {
          resolve();
          clear();
        }, 640);
      });
    }

    function playReceiveSplashAndRelease(vaultEl) {
      if (isReducedMotion() || !vaultEl) return;
      clear();
      const stage = getStage();
      if (!stage) return;

      const center = getCardCenter();

      // Collect visible Vault elements to burst outward from the water drop impact
      const candidates = [
        vaultEl.querySelector('#received-link-hero:not(.hidden)'),
        vaultEl.querySelector('#received-text-container:not(.hidden)'),
        vaultEl.querySelector('#vault-bulk-download-bar:not(.hidden)'),
        ...Array.from(vaultEl.querySelectorAll('#received-images-grid .gallery-item')).slice(0, 6),
        ...Array.from(vaultEl.querySelectorAll('#received-files-list .file-row')).slice(0, 5),
      ].filter(Boolean);

      // Step A: Instant FLIP invert (pack elements inside the droplet impact point)
      const inverted = [];
      candidates.forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return;
        const itemCx = r.left + r.width / 2;
        const itemCy = r.top + r.height / 2;
        const dx = center.x - itemCx;
        const dy = center.y - itemCy;
        el.classList.remove('vault-stagger-in', 'liquid-release-item');
        el.style.transition = 'none';
        el.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(0.24)`;
        el.style.opacity = '0';
        inverted.push(el);
      });

      // Step B: Refractive water drop plunging DOWN from above
      const droplet = createDropletEl(center.x, center.y, 92);
      droplet.classList.add('descending');
      stage.appendChild(droplet);

      // Step C: Impact flatten, ripples, gravity-arcing splash beads, FLIP unfurl
      trackTimer(() => {
        droplet.classList.remove('descending');
        void droplet.offsetWidth;
        droplet.classList.add('bursting');
        spawnRipples(center.x, center.y, 2, 86, 3.2);
        spawnSplashBeads(center.x, center.y, 10, 104);

        inverted.forEach((el, idx) => {
          el.classList.add('liquid-release-item');
          el.style.transition = '';
          el.style.transitionDelay = `${Math.min(idx * 24, 140)}ms`;
        });

        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            inverted.forEach((el) => {
              el.style.transform = '';
              el.style.opacity = '';
            });
          });
        });
      }, 330);

      // Step D: Full cleanup so zero inline styles or overlay nodes linger
      trackTimer(() => {
        inverted.forEach((el) => {
          el.classList.remove('liquid-release-item');
          el.style.transitionDelay = '';
          el.style.transform = '';
          el.style.opacity = '';
        });
        clear();
      }, 860);
    }

    return {
      playBootSplash,
      beginSendCoalesce,
      playQuickFall,
      playQuickLaunch: playQuickFall,
      playReceiveSplashAndRelease,
      clear
    };
  })();

  function init() {
    if (!document.documentElement.hasAttribute('data-loading-drop')) {
      document.body.classList.add('app-booting');
      setTimeout(() => document.body.classList.remove('app-booting'), 700);
      setTimeout(() => LiquidDropStage.playBootSplash(), 60);
    }
    const safeRun = (label, fn) => {
      try { fn(); } catch (err) { console.error(`[Drop init:${label}]`, err); }
    };
    safeRun('theme', setupTheme);
    safeRun('confirm', setupConfirmDialog);
    safeRun('headerMenus', setupHeaderMenus);
    safeRun('connectivity', setupConnectivityBanner);
    safeRun('globalDrop', setupGlobalWindowDrop);
    safeRun('tabs', setupTabs);
    safeRun('swipe', setupSwipeNavigation);
    safeRun('pinInputs', setupPinInputs);
    safeRun('sendForm', setupSendForm);
    safeRun('dropzone', setupDropzone);
    safeRun('advanced', setupAdvancedOptions);
    safeRun('camera', setupCamera);
    safeRun('audio', setupAudioRecorder);
    safeRun('qrScanner', setupQrScanner);
    safeRun('vaultHistory', setupVaultHistory);
    safeRun('inspector', setupFileInspector);
    safeRun('infoModal', setupInfoModal);
    safeRun('updater', setupInAppUpdater);
    safeRun('mobileBanner', setupMobileAppBanner);
    safeRun('sendIntent', setupNativeSendIntent);
    safeRun('backButton', setupAndroidBackButton);
    safeRun('statusBar', setupStatusBar);
    safeRun('nativeLifecycle', setupNativeLifecycle);
    safeRun('sound', setupSoundToggle);
    safeRun('share', setupNativeShare);
    safeRun('paste', setupGlobalPaste);
    safeRun('visibility', setupVisibilityManager);
    safeRun('apiModal', setupApiModal);
    safeRun('directUrl', checkDirectUrlOrActiveDrop);
    window.addEventListener('hashchange', checkDirectUrlOrActiveDrop);
    safeRun('historyBadge', updateHistoryBadge);
    const CURRENT_VERSION = window.APP_VERSION || (window.APP_CONFIG && window.APP_CONFIG.version) || '2.2.2';
    ['footer-version-val', 'menu-version-tag', 'info-new-badge', 'info-native-ver'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = (id === 'menu-version-tag' || id === 'info-new-badge') ? `v${CURRENT_VERSION}` : CURRENT_VERSION;
    });
    const footerHost = document.getElementById('footer-host');
    if (footerHost && !IS_NATIVE && window.location.host && !window.location.host.startsWith('127.0.0.1')) {
      footerHost.textContent = window.location.host;
    }
    if (IS_NATIVE) {
      document.documentElement.setAttribute('data-native', 'true');
    }
  }

  function setupNativeLifecycle() {
    // Intentionally lightweight: avoid SplashScreen launchAutoHide deadlocks on Android 12-16
    // and avoid Keyboard resizeOnFullScreen clashing with Capacitor 8's SystemBars inset handler.
    if (IS_NATIVE && typeof window.visualViewport !== 'undefined') {
      try {
        window.visualViewport.addEventListener('resize', () => {
          const kbOpen = window.visualViewport.height < window.innerHeight * 0.82;
          document.body.classList.toggle('keyboard-open', kbOpen);
        });
      } catch (_) {}
    }
  }

  function closeHeaderPopovers() {
    const toolsMenu = document.getElementById('tools-menu');
    const toolsBtn = document.getElementById('btn-open-tools');
    const apkPopover = document.getElementById('apk-qr-popover');
    if (toolsMenu && !toolsMenu.classList.contains('hidden')) {
      toolsMenu.classList.add('hidden');
      if (toolsBtn) toolsBtn.setAttribute('aria-expanded', 'false');
      return true;
    }
    if (apkPopover && !apkPopover.classList.contains('hidden')) {
      apkPopover.classList.add('hidden');
      return true;
    }
    return false;
  }

  function closeTopmostModal() {
    // 0. Header Popovers (Tools Menu / Desktop QR Popover)
    if (closeHeaderPopovers()) return true;

    // 0.5. Confirm Dialog
    const confirmModal = document.getElementById('confirm-modal');
    if (confirmModal && confirmModal.classList.contains('show')) {
      resolveConfirmDialog(false);
      return true;
    }

    // 1. Inspector Lightbox Modal
    const inspectorModal = document.getElementById('inspector-modal');
    if (inspectorModal && (inspectorModal.classList.contains('show') || inspectorModal.classList.contains('active'))) {
      closeFileInspector();
      return true;
    }

    // 2. Audio Recorder Modal
    const audioModal = document.getElementById('audio-recorder-modal');
    if (audioModal && (audioModal.classList.contains('show') || audioModal.classList.contains('active'))) {
      closeAudioRecorder();
      return true;
    }

    // 3. QR Scanner Viewfinder
    const qrModal = document.getElementById('qr-scanner-modal');
    if (qrModal && (qrModal.classList.contains('show') || qrModal.classList.contains('active'))) {
      closeQrScanner();
      return true;
    }

    // 4. Camera Viewfinder
    const cameraModal = document.getElementById('camera-modal');
    if (cameraModal && (cameraModal.classList.contains('show') || cameraModal.classList.contains('active'))) {
      closeCamera();
      return true;
    }

    // 5. Developer API Modal
    const apiModalEl = document.getElementById('api-modal');
    if (apiModalEl && (apiModalEl.classList.contains('show') || apiModalEl.classList.contains('active'))) {
      apiModalEl.classList.remove('active', 'show');
      apiModalEl.setAttribute('aria-hidden', 'true');
      return true;
    }

    // 6. Info / About / Changelog Modal
    const infoModal = document.getElementById('info-modal');
    if (infoModal && (infoModal.classList.contains('show') || infoModal.classList.contains('active'))) {
      infoModal.classList.remove('show', 'active');
      infoModal.setAttribute('aria-hidden', 'true');
      return true;
    }

    // 7. Vault History Modal
    const historyModal = document.getElementById('history-modal');
    if (historyModal && (historyModal.classList.contains('show') || historyModal.classList.contains('active'))) {
      closeVaultHistory();
      return true;
    }

    // 8. In-App Update Modal
    const updateModal = document.getElementById('update-modal');
    if (updateModal && (updateModal.classList.contains('show') || updateModal.classList.contains('active'))) {
      if (updateModal.dataset.downloading === '1') {
        showToast('Update download in progress...');
        return true;
      }
      updateModal.classList.remove('show', 'active');
      updateModal.setAttribute('aria-hidden', 'true');
      return true;
    }

    return false;
  }

  function renderApkQrCode() {
    const container = document.getElementById('apk-qr-canvas');
    if (!container || container._rendered) return;
    const apkUrl = 'https://drop.atmr.workers.dev/api/apk/latest';
    ensureQrCodeLib().then(() => {
      try {
        if (typeof window.qrcode === 'function' && !container._rendered) {
          const qr = window.qrcode(0, 'M');
          qr.addData(apkUrl);
          qr.make();
          container.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 1, scalable: true });
          container._rendered = true;
        }
      } catch (_) {}
    }).catch(() => {});
    fetch(getApiUrl('/api/version'))
      .then((r) => (r.ok ? r.json() : null))
      .then((info) => {
        const meta = document.getElementById('apk-qr-meta');
        if (meta && info && info.version) {
          const sizeTxt = info.size ? ` · ${formatBytes(info.size)}` : '';
          meta.textContent = `v${info.version}${sizeTxt} · Direct APK`;
        }
      })
      .catch(() => {});
  }

  function setupHeaderMenus() {
    const toolsBtn = document.getElementById('btn-open-tools');
    const toolsMenu = document.getElementById('tools-menu');
    const apkBtn = document.getElementById('btn-header-apk');
    const apkPopover = document.getElementById('apk-qr-popover');
    const closeApkQrBtn = document.getElementById('btn-close-apk-qr');

    if (toolsBtn && toolsMenu) {
      toolsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (apkPopover) apkPopover.classList.add('hidden');
        const opening = toolsMenu.classList.contains('hidden');
        toolsMenu.classList.toggle('hidden', !opening);
        toolsBtn.setAttribute('aria-expanded', opening ? 'true' : 'false');
        triggerHaptic('light');
      });
      toolsMenu.querySelectorAll('button, a').forEach((item) => {
        if (item.id === 'btn-toggle-sound') return;
        item.addEventListener('click', () => {
          toolsMenu.classList.add('hidden');
          toolsBtn.setAttribute('aria-expanded', 'false');
        });
      });
    }

    const menuCheckUpdate = document.getElementById('btn-menu-check-update');
    if (menuCheckUpdate) {
      menuCheckUpdate.addEventListener('click', () => {
        const footerBtn = document.getElementById('btn-check-update');
        if (footerBtn) footerBtn.click();
      });
    }

    // Desktop header APK button toggles crisp QR popover for instant phone scan
    if (apkBtn && apkPopover) {
      apkBtn.addEventListener('click', (e) => {
        if (IS_NATIVE) return;
        if (window.innerWidth >= 641 && !/Android/i.test(navigator.userAgent)) {
          e.preventDefault();
          e.stopPropagation();
          if (toolsMenu) {
            toolsMenu.classList.add('hidden');
            if (toolsBtn) toolsBtn.setAttribute('aria-expanded', 'false');
          }
          const opening = apkPopover.classList.contains('hidden');
          apkPopover.classList.toggle('hidden', !opening);
          if (opening) renderApkQrCode();
        }
      });
    }

    if (closeApkQrBtn && apkPopover) {
      closeApkQrBtn.addEventListener('click', () => apkPopover.classList.add('hidden'));
    }

    document.addEventListener('click', (e) => {
      if (toolsMenu && !toolsMenu.classList.contains('hidden') && !e.target.closest('.menu-anchor')) {
        toolsMenu.classList.add('hidden');
        if (toolsBtn) toolsBtn.setAttribute('aria-expanded', 'false');
      }
      if (apkPopover && !apkPopover.classList.contains('hidden') && !e.target.closest('#apk-qr-popover') && !e.target.closest('#btn-header-apk')) {
        apkPopover.classList.add('hidden');
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeTopmostModal();
      }
    });
  }

  function applyTheme(theme) {
    const isDark = theme === 'dark';
    if (isDark) {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    const metaTheme = document.getElementById('meta-theme-color');
    if (metaTheme) metaTheme.setAttribute('content', isDark ? '#0C0F15' : '#F5F6F8');

    const moon = document.getElementById('theme-icon-moon');
    const sun = document.getElementById('theme-icon-sun');
    if (moon && sun) {
      moon.classList.toggle('hidden', isDark);
      sun.classList.toggle('hidden', !isDark);
    }

    const StatusBar = window.Capacitor?.Plugins?.StatusBar;
    if (StatusBar) {
      try {
        StatusBar.setStyle({ style: isDark ? 'DARK' : 'LIGHT' }).catch(() => {});
        StatusBar.setBackgroundColor({ color: isDark ? '#0C0F15' : '#F5F6F8' }).catch(() => {});
      } catch (_) {}
    }
  }

  function setupTheme() {
    let saved = 'light';
    try {
      saved = localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
    } catch (_) {}
    applyTheme(saved);
    const btn = document.getElementById('btn-theme-toggle');
    if (btn) {
      btn.addEventListener('click', () => {
        const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        try { localStorage.setItem(THEME_STORAGE_KEY, next); } catch (_) {}
        btn.classList.remove('theme-spin');
        void btn.offsetWidth;
        btn.classList.add('theme-spin');
        clearTimeout(btn._spinTimer);
        btn._spinTimer = setTimeout(() => btn.classList.remove('theme-spin'), 360);
        applyTheme(next);
        triggerHaptic('light');
      });
    }
  }

  function setupConnectivityBanner() {
    const banner = document.getElementById('offline-banner');
    const dot = document.getElementById('header-status-dot');
    const menuDot = document.getElementById('menu-status-dot');
    const menuTxt = document.getElementById('menu-status-text');
    const applyState = (online) => {
      if (banner) banner.classList.toggle('hidden', online);
      if (dot) {
        dot.classList.toggle('offline', !online);
        dot.title = online ? 'Connected to Cloudflare Global Edge' : 'Offline — local cache only';
      }
      if (menuDot) menuDot.style.background = online ? 'var(--success)' : 'var(--warning)';
      if (menuTxt) menuTxt.textContent = online ? 'Cloudflare D1 + Sanity Edge' : 'Offline mode';
    };
    window.addEventListener('online', () => applyState(true));
    window.addEventListener('offline', () => applyState(false));
    applyState(navigator.onLine !== false);

    const Network = window.Capacitor?.Plugins?.Network;
    if (Network && typeof Network.getStatus === 'function') {
      try {
        Promise.resolve(Network.getStatus())
          .then((st) => { if (st) applyState(Boolean(st.connected)); })
          .catch(() => {});
      } catch (_) {}
      try {
        if (typeof Network.addListener === 'function') {
          const handle = Network.addListener('networkStatusChange', (st) => {
            if (st) applyState(Boolean(st.connected));
          });
          if (handle && typeof handle.catch === 'function') handle.catch(() => {});
        }
      } catch (_) {}
    }
  }

  function setupGlobalWindowDrop() {
    const overlay = document.getElementById('global-drop-overlay');
    let dragCounter = 0;
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      dragCounter++;
      if (overlay) overlay.classList.remove('hidden');
    });
    window.addEventListener('dragover', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
    });
    window.addEventListener('dragleave', () => {
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0 && overlay) overlay.classList.add('hidden');
    });
    window.addEventListener('drop', async (e) => {
      dragCounter = 0;
      if (overlay) overlay.classList.add('hidden');
      if (e.target && e.target.closest && e.target.closest('#dropzone')) return;
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        e.preventDefault();
        handleFiles(e.dataTransfer.files);
        switchTab('send');
      }
    });
  }

  // --- TABS & VIEWS ---
  function setupTabs() {
    tabSend.addEventListener('click', () => switchTab('send'));
    tabReceive.addEventListener('click', () => switchTab('receive'));

    const tabs = [tabSend, tabReceive].filter(Boolean);
    tabs.forEach((tabEl, idx) => {
      tabEl.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          const nextIdx = (idx + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
          const nextTab = tabs[nextIdx];
          switchTab(nextTab === tabReceive ? 'receive' : 'send', { focusTab: true });
          nextTab.focus();
        } else if (e.key === 'Home') {
          e.preventDefault();
          switchTab('send', { focusTab: true });
          if (tabSend) tabSend.focus();
        } else if (e.key === 'End') {
          e.preventDefault();
          switchTab('receive', { focusTab: true });
          if (tabReceive) tabReceive.focus();
        }
      });
    });
  }

  function switchTab(tab, opts = {}) {
    triggerHaptic('light');
    activeTab = tab === 'receive' ? 'receive' : 'send';
    syncTabControlIndicator();

    const dirClass = opts.direction === 'right'
      ? 'slide-from-right'
      : opts.direction === 'left'
        ? 'slide-from-left'
        : '';

    [viewSend, viewReceive].forEach(v => {
      if (v) v.classList.remove('slide-from-left', 'slide-from-right');
    });

    if (activeTab === 'send') {
      tabSend.classList.add('active');
      tabSend.setAttribute('aria-selected', 'true');
      tabReceive.classList.remove('active');
      tabReceive.setAttribute('aria-selected', 'false');
      showView('send');
      if (dirClass && viewSend) viewSend.classList.add(dirClass);
    } else {
      tabReceive.classList.add('active');
      tabReceive.setAttribute('aria-selected', 'true');
      tabSend.classList.remove('active');
      tabSend.setAttribute('aria-selected', 'false');
      showView('receive');
      if (dirClass && viewReceive) viewReceive.classList.add(dirClass);
      setTimeout(() => {
        if (!opts.focusTab && !opts.fromSwipe && pinCells[0]) pinCells[0].focus();
        checkClipboardForPin();
      }, 100);
    }
  }

  // --- MOBILE HORIZONTAL SWIPE NAVIGATION (Send <-> Receive) ---
  function setupSwipeNavigation() {
    const card = document.querySelector('.app-card');
    const tabCtrl = document.querySelector('.tab-control');
    const tabIndicator = tabCtrl ? tabCtrl.querySelector('.tab-indicator') : null;
    if (!card) return;

    const EDGE_GUARD_PX = 24;
    const AXIS_SLOP_PX = 10;
    const COMMIT_DIST_PX = 56;
    const FLICK_DIST_PX = 28;
    const FLICK_VELOCITY = 0.35;

    let tracking = false;
    let locked = null; // 'h' | 'v' | null
    let startX = 0;
    let startY = 0;
    let lastDx = 0;
    let startTime = 0;
    let activePanel = null;

    function isBlockedByOverlay() {
      return Boolean(
        document.querySelector(
          '.modal-backdrop:not(.hidden), .qr-scanner-modal:not(.hidden), .vault-drawer:not(.hidden), .popover:not(.hidden)'
        )
      );
    }

    function isInteractiveStart(target) {
      if (!target || !target.closest) return false;
      if (target.closest('textarea, input, select, option, [contenteditable="true"], [contenteditable=""]')) {
        return true;
      }
      const scrollStrip = target.closest('.staged-chips-list');
      if (scrollStrip && scrollStrip.scrollWidth > scrollStrip.clientWidth + 4) {
        return true;
      }
      return false;
    }

    function resetDragVisuals(animate) {
      card.classList.remove('is-swiping');
      if (tabCtrl) tabCtrl.classList.remove('is-swiping');

      if (tabIndicator) {
        if (animate) {
          tabIndicator.style.transition = 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)';
          tabIndicator.style.transform = '';
          setTimeout(() => { tabIndicator.style.transition = ''; }, 220);
        } else {
          tabIndicator.style.transition = '';
          tabIndicator.style.transform = '';
        }
      }

      const panel = activePanel;
      if (panel) {
        if (animate) {
          panel.style.transition = 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease';
          panel.style.transform = '';
          panel.style.opacity = '';
          setTimeout(() => {
            panel.style.transition = '';
          }, 220);
        } else {
          panel.style.transition = '';
          panel.style.transform = '';
          panel.style.opacity = '';
        }
      }
    }

    card.addEventListener('touchstart', (e) => {
      if (currentView !== 'send' && currentView !== 'receive') return;
      if (activeUploadAbort) return;
      if (e.touches.length !== 1) return;
      if (isBlockedByOverlay()) return;
      if (isInteractiveStart(e.target)) return;

      const t = e.touches[0];
      const vw = window.innerWidth || document.documentElement.clientWidth || 390;
      // Preserve Android system edge-back gesture
      if (t.clientX < EDGE_GUARD_PX || t.clientX > vw - EDGE_GUARD_PX) return;

      tracking = true;
      locked = null;
      startX = t.clientX;
      startY = t.clientY;
      lastDx = 0;
      startTime = Date.now();
      activePanel = currentView === 'send' ? viewSend : viewReceive;
    }, { passive: true });

    card.addEventListener('touchmove', (e) => {
      if (!tracking || !activePanel) return;
      if (e.touches.length !== 1) {
        tracking = false;
        resetDragVisuals(true);
        return;
      }

      const t = e.touches[0];
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;

      if (locked === null) {
        if (Math.abs(dx) < AXIS_SLOP_PX && Math.abs(dy) < AXIS_SLOP_PX) return;
        if (Math.abs(dx) > Math.abs(dy) * 1.35) {
          locked = 'h';
          card.classList.add('is-swiping');
          if (tabCtrl) tabCtrl.classList.add('is-swiping');
        } else {
          locked = 'v';
          tracking = false;
          return;
        }
      }

      if (locked !== 'h') return;
      lastDx = dx;

      const validDir = (currentView === 'send' && dx < 0) || (currentView === 'receive' && dx > 0);
      if (validDir) {
        const damped = Math.max(-96, Math.min(96, dx * 0.42));
        const op = 1 - Math.min(0.22, Math.abs(dx) / 520);
        activePanel.style.transform = `translate3d(${damped.toFixed(1)}px, 0, 0)`;
        activePanel.style.opacity = op.toFixed(3);

        if (tabIndicator) {
          const progress = Math.min(1, Math.abs(dx) / 220);
          const pct = currentView === 'send' ? progress * 100 : (1 - progress) * 100;
          tabIndicator.style.transform = `translateX(${pct.toFixed(1)}%)`;
        }
      } else {
        // Gentle rubber-band resistance at boundary
        const rubber = Math.max(-16, Math.min(16, dx * 0.08));
        activePanel.style.transform = `translate3d(${rubber.toFixed(1)}px, 0, 0)`;
        activePanel.style.opacity = '1';
      }
    }, { passive: true });

    function finishSwipe() {
      if (!tracking) return;
      const wasLockedH = locked === 'h';
      const dx = lastDx;
      const dt = Math.max(1, Date.now() - startTime);
      const velocity = Math.abs(dx) / dt;
      tracking = false;
      locked = null;

      if (!wasLockedH) {
        activePanel = null;
        return;
      }

      const validDir = (currentView === 'send' && dx < 0) || (currentView === 'receive' && dx > 0);
      const shouldCommit = validDir && (Math.abs(dx) >= COMMIT_DIST_PX || (Math.abs(dx) >= FLICK_DIST_PX && velocity >= FLICK_VELOCITY));

      if (shouldCommit) {
        const targetTab = currentView === 'send' ? 'receive' : 'send';
        const direction = targetTab === 'receive' ? 'right' : 'left';
        resetDragVisuals(false);
        activePanel = null;
        switchTab(targetTab, { direction, fromSwipe: true });
      } else {
        resetDragVisuals(true);
        activePanel = null;
      }
    }

    card.addEventListener('touchend', finishSwipe, { passive: true });
    card.addEventListener('touchcancel', () => {
      if (!tracking) return;
      tracking = false;
      locked = null;
      resetDragVisuals(true);
      activePanel = null;
    }, { passive: true });
  }

  function showView(viewName) {
    currentView = viewName;
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    try { window.scrollTo(0, 0); } catch (_) {}

    [viewSend, viewReceive, viewShare, viewVault].forEach(v => {
      if (v) v.classList.remove('active');
    });

    if (viewName === 'send') {
      viewSend.classList.add('active');
      updateActiveBanner();
    } else if (viewName === 'receive') {
      viewReceive.classList.add('active');
    } else if (viewName === 'share') {
      viewShare.classList.add('active');
    } else if (viewName === 'vault') {
      viewVault.classList.add('active');
    }
  }

  // --- 4-BOX PIN INPUTS & PASTE AUTO-DISTRIBUTION ---
  const pinClipboardHelper = document.getElementById('pin-clipboard-helper');
  const clipboardPinText = document.getElementById('clipboard-pin-text');
  const btnPastePin = document.getElementById('btn-paste-pin');

  async function checkClipboardForPin() {
    if (!navigator.clipboard || !navigator.clipboard.readText || !pinClipboardHelper) return;
    try {
      const text = (await navigator.clipboard.readText() || '').trim();
      let candidatePin = '';
      const urlMatch = text.match(/\/([A-Za-z0-9]{4})(?:\/|#|\?|$)/);
      if (urlMatch) candidatePin = urlMatch[1].toUpperCase();
      else if (/^[A-Za-z0-9]{4}$/.test(text)) candidatePin = text.toUpperCase();

      if (candidatePin && candidatePin.length === 4) {
        if (clipboardPinText) clipboardPinText.textContent = candidatePin;
        pinClipboardHelper.classList.remove('hidden');
        if (btnPastePin) {
          btnPastePin.onclick = () => {
            candidatePin.split('').forEach((c, i) => {
              if (pinCells[i]) {
                pinCells[i].value = c;
                pinCells[i].classList.toggle('filled', Boolean(c));
              }
            });
            pinClipboardHelper.classList.add('hidden');
            fetchDropByPin(candidatePin);
          };
        }
      }
    } catch (e) {}
  }

  function setupPinInputs() {
    pinCells.forEach((cell, idx) => {
      cell.addEventListener('focus', () => {
        checkClipboardForPin();
      });

      cell.addEventListener('input', (e) => {
        const val = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
        cell.value = val ? val[val.length - 1] : '';
        cell.classList.toggle('filled', Boolean(cell.value));
        const pinGroup = cell.closest('.pin-input-group');
        if (pinGroup) pinGroup.classList.remove('pin-error');
        if (cell.value) {
          replayClass(cell, 'just-typed', 220);
        }

        if (cell.value && idx < pinCells.length - 1) {
          pinCells[idx + 1].focus();
        }

        const fullPin = getEnteredPin();
        if (fullPin.length === 4) {
          if (pinClipboardHelper) pinClipboardHelper.classList.add('hidden');
          fetchDropByPin(fullPin);
        }
      });

      cell.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !cell.value && idx > 0) {
          pinCells[idx - 1].focus();
        } else if (e.key === 'ArrowLeft' && idx > 0) {
          pinCells[idx - 1].focus();
        } else if (e.key === 'ArrowRight' && idx < pinCells.length - 1) {
          pinCells[idx + 1].focus();
        } else if (e.key === 'Enter') {
          const fullPin = getEnteredPin();
          if (fullPin.length === 4) {
            fetchDropByPin(fullPin);
          }
        }
      });

      // Flawless 4-Character Alphanumeric Paste Handler
      cell.addEventListener('paste', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const rawPaste = (e.clipboardData || window.clipboardData).getData('text').trim();

        // Check if full Zero-Database Drop link was pasted
        if (rawPaste.includes('zdrop=')) {
          const parsed = parseZeroDbHash(rawPaste);
          if (parsed) {
            loadZeroDbDrop(parsed.zdrop, parsed.key, parsed.pin);
            return;
          }
        }
        
        // Extract 4-char PIN even if a full URL like https://drop.atmr.workers.dev/A4G4#key=... was pasted
        let clean = '';
        const urlMatch = rawPaste.match(/\/([A-Za-z0-9]{4})(?:\/|#|\?|$)/);
        if (urlMatch) {
          clean = urlMatch[1].toUpperCase();
        } else {
          const hashMatch = rawPaste.match(/#([A-Za-z0-9]{4})(?:$|[^A-Za-z0-9])/);
          if (hashMatch && !hashMatch[1].toLowerCase().startsWith('key')) {
            clean = hashMatch[1].toUpperCase();
          } else {
            clean = rawPaste.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
          }
        }

        // Check if paste contained E2EE key in hash
        const keyMatch = rawPaste.match(/#key=([A-Za-z0-9_-]+)/);
        if (keyMatch) {
          currentE2EEKeyB64 = keyMatch[1];
        }

        if (clean) {
          clean.split('').forEach((char, i) => {
            if (pinCells[i]) {
              pinCells[i].value = char;
              pinCells[i].classList.toggle('filled', Boolean(char));
            }
          });
          if (clean.length === 4) {
            if (pinClipboardHelper) pinClipboardHelper.classList.add('hidden');
            pinCells[3].focus();
            fetchDropByPin(clean);
          } else if (pinCells[clean.length]) {
            pinCells[clean.length].focus();
          }
        }
      });
    });

    btnFetchDrop.addEventListener('click', () => {
      const pin = getEnteredPin();
      if (pin.length !== 4) {
        showToast('Please enter the full 4-character code');
        const pinGroup = document.querySelector('.pin-input-group');
        if (pinGroup) {
          pinGroup.classList.add('pin-error');
          triggerShake(pinGroup);
          clearTimeout(pinGroup._errTimer);
          pinGroup._errTimer = setTimeout(() => pinGroup.classList.remove('pin-error'), 550);
        }
        const firstEmpty = pinCells.find((c) => !c.value.trim());
        if (firstEmpty) firstEmpty.focus();
        return;
      }
      fetchDropByPin(pin);
    });

    if (btnScanQr) {
      btnScanQr.addEventListener('click', openQrScanner);
    }

    const btnPasteReceive = document.getElementById('btn-paste-receive');
    if (btnPasteReceive) {
      btnPasteReceive.addEventListener('click', async () => {
        try {
          if (!navigator.clipboard || !navigator.clipboard.readText) {
            if (pinCells[0]) pinCells[0].focus();
            showToast('Clipboard access unavailable — paste directly into boxes');
            return;
          }
          const rawPaste = (await navigator.clipboard.readText() || '').trim();
          if (!rawPaste) {
            showToast('Clipboard is empty');
            return;
          }
          if (rawPaste.includes('zdrop=')) {
            const parsed = parseZeroDbHash(rawPaste);
            if (parsed) {
              loadZeroDbDrop(parsed.zdrop, parsed.key, parsed.pin);
              return;
            }
          }
          let clean = '';
          const urlMatch = rawPaste.match(/\/([A-Za-z0-9]{4})(?:\/|#|\?|$)/);
          if (urlMatch) clean = urlMatch[1].toUpperCase();
          else clean = rawPaste.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
          const keyMatch = rawPaste.match(/#key=([A-Za-z0-9_-]+)/);
          if (keyMatch) currentE2EEKeyB64 = keyMatch[1];
          if (clean.length === 4) {
            clean.split('').forEach((c, i) => {
              if (pinCells[i]) {
                pinCells[i].value = c;
                pinCells[i].classList.add('filled');
              }
            });
            if (pinClipboardHelper) pinClipboardHelper.classList.add('hidden');
            fetchDropByPin(clean);
          } else {
            showToast('No 4-character drop code found in clipboard');
          }
        } catch (_) {
          if (pinCells[0]) pinCells[0].focus();
          showToast('Tap and paste directly into the code boxes');
        }
      });
    }
  }

  function getEnteredPin() {
    return pinCells.map(c => c.value.trim().toUpperCase()).join('');
  }

  function clearPinInputs() {
    pinCells.forEach(c => { c.value = ''; c.classList.remove('filled'); });
  }

  // --- CAMERA QR CODE SCANNER ---
  function setupQrScanner() {
    if (!qrScannerModal) return;

    if (btnCloseQrScanner) {
      btnCloseQrScanner.addEventListener('click', closeQrScanner);
    }
    if (qrModalOverlay) {
      qrModalOverlay.addEventListener('click', closeQrScanner);
    }
  }

  async function openQrScanner() {
    qrScannerModal.classList.add('show');
    qrScannerModal.setAttribute('aria-hidden', 'false');
    qrStatusHint.textContent = 'Point camera at sender\'s QR code';

    // Lazy-load jsQR only if needed (or in background while camera opens)
    if (!('BarcodeDetector' in window)) {
      ensureJsQrLib().catch(() => {});
    }

    try {
      qrScannerStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 640 }, height: { ideal: 640 } }
      });
      qrVideo.srcObject = qrScannerStream;
      qrVideo.play();
      startQrScanningLoop();
    } catch (err) {
      qrStatusHint.textContent = 'Camera access denied or unavailable';
      showToast('Camera permission required to scan QR');
    }
  }

  function closeQrScanner() {
    if (qrScannerAnimId) {
      cancelAnimationFrame(qrScannerAnimId);
      qrScannerAnimId = null;
    }
    if (qrScannerStream) {
      qrScannerStream.getTracks().forEach(t => t.stop());
      qrScannerStream = null;
    }
    qrScannerModal.classList.remove('show');
    qrScannerModal.setAttribute('aria-hidden', 'true');
  }

  function startQrScanningLoop() {
    let barcodeDetector = null;
    if ('BarcodeDetector' in window) {
      try {
        barcodeDetector = new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch (e) {}
    }

    const ctx = qrCanvas ? qrCanvas.getContext('2d', { willReadFrequently: true }) : null;

    async function scan() {
      if (!qrScannerStream || qrVideo.readyState !== qrVideo.HAVE_ENOUGH_DATA) {
        qrScannerAnimId = requestAnimationFrame(scan);
        return;
      }

      // 1. Try Native BarcodeDetector
      if (barcodeDetector) {
        try {
          const barcodes = await barcodeDetector.detect(qrVideo);
          if (barcodes && barcodes.length > 0) {
            handleScannedQrResult(barcodes[0].rawValue);
            return;
          }
        } catch (e) {}
      }

      // 2. Fallback to embedded jsQR
      if (ctx && typeof window.jsQR === 'function') {
        qrCanvas.width = qrVideo.videoWidth;
        qrCanvas.height = qrVideo.videoHeight;
        ctx.drawImage(qrVideo, 0, 0, qrCanvas.width, qrCanvas.height);
        const imageData = ctx.getImageData(0, 0, qrCanvas.width, qrCanvas.height);
        const code = window.jsQR(imageData.data, imageData.width, imageData.height, {
          inversionAttempts: 'dontInvert'
        });
        if (code && code.data) {
          handleScannedQrResult(code.data);
          return;
        }
      }

      qrScannerAnimId = requestAnimationFrame(scan);
    }

    qrScannerAnimId = requestAnimationFrame(scan);
  }

  function handleScannedQrResult(qrText) {
    if (!qrText) return;
    playChime('copy');
    closeQrScanner();

    const raw = String(qrText).trim();

    // 0. Handle Zero-DB URL hash links directly
    if (raw.includes('zdrop=')) {
      const parsedZero = parseZeroDbHash(raw);
      if (parsedZero) {
        loadZeroDbDrop(parsedZero.zdrop, parsedZero.key, parsedZero.pin);
        return;
      }
    }

    // 0b. Handle Direct Link QR codes pointing outside Drop
    try {
      const parsedUrl = new URL(raw);
      if (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') {
        const host = parsedUrl.host.toLowerCase();
        const ownHost = (typeof window !== 'undefined' && window.location && window.location.host) ? window.location.host.toLowerCase() : '';
        if (host && host !== 'drop.atmr.workers.dev' && host !== ownHost) {
          showToast(`Opening ${parsedUrl.hostname}...`);
          openExternalUrl(raw);
          return;
        }
      }
    } catch (_) {}

    let pin = '';

    // 1. Match URL path (e.g. https://drop.atmr.workers.dev/ABCD, /ABCD)
    const urlMatch = raw.match(/\/([A-Za-z0-9]{4})(?:\/|#|\?|$)/);
    if (urlMatch) {
      pin = urlMatch[1].toUpperCase();
    } else {
      // 2. Match hash prefix (e.g. #ABCD)
      const hashMatch = raw.match(/#([A-Za-z0-9]{4})(?:$|[^A-Za-z0-9])/);
      if (hashMatch && !hashMatch[1].toLowerCase().startsWith('key')) {
        pin = hashMatch[1].toUpperCase();
      } else {
        // 3. Match pure 4-char string
        const clean = raw.replace(/[^A-Za-z0-9]/g, '');
        if (clean.length === 4) {
          pin = clean.toUpperCase();
        } else {
          // 4. Match prefix like "PIN: ABCD" or "Drop: ABCD"
          const prefixMatch = raw.match(/(?:pin|drop|code)[:\s#]*([A-Za-z0-9]{4})/i);
          if (prefixMatch) {
            pin = prefixMatch[1].toUpperCase();
          }
        }
      }
    }

    // Extract cryptographic E2EE key from URL fragment if present
    const keyMatch = raw.match(/#key=([A-Za-z0-9_-]+)/);
    if (keyMatch) {
      currentE2EEKeyB64 = keyMatch[1];
    }

    if (pin && pin.length === 4) {
      pin.split('').forEach((char, i) => {
        if (pinCells[i]) {
          pinCells[i].value = char;
          pinCells[i].classList.toggle('filled', Boolean(char));
        }
      });
      if (pinClipboardHelper) pinClipboardHelper.classList.add('hidden');
      showToast(`Scanned code: ${pin}`);
      fetchDropByPin(pin);
    } else {
      showToast('Scanned QR does not contain a valid Drop code');
    }
  }

  // --- DIRECT LINK QR (PURE SINGLE-URL) PREFERENCE & HELPERS ---
  function extractPureSingleUrl(text, files = []) {
    if (files && files.length > 0) return null;
    const trimmed = String(text || '').trim();
    if (!trimmed || /\s/.test(trimmed)) return null;
    try {
      const parsed = new URL(trimmed);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
        return trimmed;
      }
    } catch (_) {}
    return null;
  }

  function isDirectLinkQrEnabled() {
    const check = document.getElementById('check-direct-link-qr');
    if (check) return Boolean(check.checked);
    try {
      return localStorage.getItem(DIRECT_LINK_QR_STORAGE_KEY) === 'true';
    } catch (_) {
      return false;
    }
  }

  function setDirectLinkQrEnabled(enabled) {
    const val = Boolean(enabled);
    const checkAdv = document.getElementById('check-direct-link-qr');
    const checkQuick = document.getElementById('check-direct-qr-quick');
    if (checkAdv) checkAdv.checked = val;
    if (checkQuick) checkQuick.checked = val;
    try {
      localStorage.setItem(DIRECT_LINK_QR_STORAGE_KEY, val ? 'true' : 'false');
    } catch (_) {}
    syncAdvancedIndicators();
  }

  function updateDirectQrStripVisibility() {
    const strip = document.getElementById('direct-qr-strip');
    if (!strip) return;
    const pureUrl = extractPureSingleUrl(inputText ? inputText.value : '', stagedFiles);
    if (!pureUrl) {
      strip.classList.add('hidden');
      return;
    }
    const checkQuick = document.getElementById('check-direct-qr-quick');
    const desc = document.getElementById('direct-qr-strip-desc');
    if (checkQuick) checkQuick.checked = isDirectLinkQrEnabled();
    if (desc) {
      try {
        const host = new URL(pureUrl).hostname;
        desc.textContent = `QR scan opens ${host} directly instead of Drop`;
      } catch (_) {
        desc.textContent = 'QR scan opens link directly instead of Drop';
      }
    }
    strip.classList.remove('hidden');
  }

  // --- ADVANCED OPTIONS (CUSTOM 4-CHAR PIN, E2EE, ZERO-DB & DIRECT LINK QR) ---
  function syncAdvancedIndicators() {
    const dots = document.getElementById('advanced-active-dots');
    const customVal = inputCustomPin ? inputCustomPin.value.trim() : '';
    const checkDirectQr = document.getElementById('check-direct-link-qr');
    const hasActive = Boolean(
      customVal ||
      (checkE2EE && checkE2EE.checked) ||
      (checkZeroDb && checkZeroDb.checked) ||
      (checkDirectQr && checkDirectQr.checked)
    );
    if (dots) dots.classList.toggle('hidden', !hasActive);
    checkTotalStagedSize();
  }

  function setupAdvancedOptions() {
    const checkDirectAdv = document.getElementById('check-direct-link-qr');
    const checkDirectQuick = document.getElementById('check-direct-qr-quick');
    let savedDirectQr = false;
    try {
      savedDirectQr = localStorage.getItem(DIRECT_LINK_QR_STORAGE_KEY) === 'true';
    } catch (_) {}
    if (checkDirectAdv) {
      checkDirectAdv.checked = savedDirectQr;
      checkDirectAdv.addEventListener('change', () => setDirectLinkQrEnabled(checkDirectAdv.checked));
    }
    if (checkDirectQuick) {
      checkDirectQuick.checked = savedDirectQr;
      checkDirectQuick.addEventListener('change', () => setDirectLinkQrEnabled(checkDirectQuick.checked));
    }
    updateDirectQrStripVisibility();
    syncAdvancedIndicators();
    if (btnToggleAdvanced && advancedDrawer) {
      btnToggleAdvanced.addEventListener('click', () => {
        const isHidden = advancedDrawer.classList.contains('hidden');
        advancedDrawer.classList.toggle('hidden', !isHidden);
        btnToggleAdvanced.classList.toggle('open', isHidden);
        btnToggleAdvanced.setAttribute('aria-expanded', isHidden ? 'true' : 'false');
        const chev = document.getElementById('advanced-chevron');
        if (chev) chev.classList.toggle('open', isHidden);
      });
    }

    if (inputCustomPin) {
      inputCustomPin.addEventListener('input', (e) => {
        inputCustomPin.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
        syncAdvancedIndicators();
      });
    }

    if (checkE2EE) {
      checkE2EE.addEventListener('change', syncAdvancedIndicators);
    }

    if (checkZeroDb) {
      const burnWrap = document.getElementById('burn-toggle-wrap');
      const e2eeWrap = document.getElementById('e2ee-toggle-wrap');
      checkZeroDb.addEventListener('change', () => {
        const zeroOn = checkZeroDb.checked;
        if (checkBurn) {
          if (zeroOn) {
            checkBurn.checked = false;
            checkBurn.disabled = true;
            if (burnWrap) {
              burnWrap.classList.add('disabled');
              burnWrap.title = 'Burn-after-reading is unavailable for serverless URL fragment links';
            }
          } else {
            checkBurn.disabled = false;
            if (burnWrap) {
              burnWrap.classList.remove('disabled');
              burnWrap.title = '';
            }
          }
        }
        if (checkE2EE) {
          if (zeroOn) {
            checkE2EE.dataset.prevChecked = checkE2EE.checked ? '1' : '0';
            checkE2EE.checked = true;
            checkE2EE.disabled = true;
            if (e2eeWrap) e2eeWrap.classList.add('disabled');
          } else {
            checkE2EE.disabled = false;
            checkE2EE.checked = checkE2EE.dataset.prevChecked === '1';
            if (e2eeWrap) e2eeWrap.classList.remove('disabled');
          }
        }
        syncAdvancedIndicators();
      });
    }
  }

  // --- NATIVE ANDROID SHARE SHEET (SendIntent Plugin) ---
  function setupNativeSendIntent() {
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SendIntent) {
      const SendIntent = window.Capacitor.Plugins.SendIntent;

      // Handle initial shared data on cold startup
      SendIntent.getSharedData().then(result => {
        if (result && result.hasData) {
          processIncomingSendIntent(result);
        }
      }).catch(() => {});

      // Handle subsequent shared data when app is already in memory
      SendIntent.addListener('sendIntentReceived', (data) => {
        processIncomingSendIntent(data);
      });
    }
  }

  async function processIncomingSendIntent(data) {
    if (!data) return;
    switchTab('send');

    if (data.type === 'text' && data.text) {
      inputText.value = data.text;
      detectLiveInput();
      showToast('Shared text received from Android Sheet');
    } else if (data.type === 'files' && Array.isArray(data.files)) {
      const SendIntent = window.Capacitor?.Plugins?.SendIntent;
      for (const f of data.files) {
        const id = createFileId();
        let blobOrHandle = null;

        if (f.blob instanceof Blob) {
          blobOrHandle = f.blob;
        } else if (f.dataUrl) {
          blobOrHandle = dataUrlToBlob(f.dataUrl);
        } else if (f.dataBase64) {
          blobOrHandle = base64ToBlob(f.dataBase64, f.type);
        } else if (f.filePath) {
          try {
            if (window.Capacitor && typeof window.Capacitor.convertFileSrc === 'function') {
              const converted = window.Capacitor.convertFileSrc(f.filePath);
              const resp = await fetch(converted);
              if (resp.ok) {
                blobOrHandle = await resp.blob();
              }
            }
          } catch (convErr) {
            console.warn('convertFileSrc read failed, trying SendIntent.readSharedFile:', convErr);
          }
          if ((!blobOrHandle || blobOrHandle.size === 0) && SendIntent && typeof SendIntent.readSharedFile === 'function') {
            try {
              const parts = [];
              let offset = 0;
              const chunkBytes = 2 * 1024 * 1024;
              const expectedSize = f.size || 0;
              while (true) {
                const res = await SendIntent.readSharedFile({ filePath: f.filePath, offset, length: chunkBytes });
                if (!res || !res.dataBase64) break;
                const b = base64ToBlob(res.dataBase64, f.type || 'application/octet-stream');
                if (b && b.size > 0) parts.push(b);
                if (res.eof || !res.bytesRead || (expectedSize > 0 && offset + res.bytesRead >= expectedSize)) break;
                offset += res.bytesRead;
              }
              if (parts.length > 0) {
                blobOrHandle = new Blob(parts, { type: f.type || 'application/octet-stream' });
              }
            } catch (readErr) {
              console.warn('SendIntent.readSharedFile failed:', readErr);
            }
          }
        }
        if (!blobOrHandle) {
          blobOrHandle = new Blob([new Uint8Array(0)], { type: f.type || 'application/octet-stream' });
        }

        stagedFiles.push({
          id,
          name: f.name || 'shared_file',
          path: f.path || '',
          type: f.type || 'application/octet-stream',
          size: blobOrHandle.size || f.size || 0,
          fileHandle: blobOrHandle
        });
      }

      renderStagedChips();
      checkTotalStagedSize();
      showToast(`Staged ${data.files.length} file(s) from Share Sheet`);
    }
  }

  // --- DROPZONE & FOLDER UPLOADS ---
  function setupDropzone() {
    fileInput.addEventListener('click', (e) => {
      e.stopPropagation();
    });
    if (folderInput) {
      folderInput.addEventListener('click', (e) => {
        e.stopPropagation();
      });
    }

    dropzone.addEventListener('click', (e) => {
      if (e.target.closest('#btn-camera') || e.target.closest('#btn-folder-snap') || e.target === fileInput || e.target === folderInput) return;
      fileInput.click();
    });

    dropzone.addEventListener('keydown', (e) => {
      if (e.target === dropzone && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        fileInput.click();
      }
    });

    fileInput.addEventListener('change', () => {
      if (fileInput.files && fileInput.files.length > 0) {
        handleFiles(fileInput.files);
      }
      fileInput.value = '';
    });

    if (folderInput && btnFolderSnap) {
      btnFolderSnap.addEventListener('click', (e) => {
        e.stopPropagation();
        folderInput.click();
      });

      folderInput.addEventListener('change', () => {
        if (folderInput.files && folderInput.files.length > 0) {
          handleFiles(folderInput.files, true);
        }
        folderInput.value = '';
      });
    }

    // Drag & Drop with Recursive Directory Traversal
    ['dragenter', 'dragover'].forEach(name => {
      dropzone.addEventListener(name, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add('dragover');
      });
    });

    ['dragleave', 'drop'].forEach(name => {
      dropzone.addEventListener(name, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('dragover');
      });
    });

    dropzone.addEventListener('drop', async (e) => {
      const items = e.dataTransfer.items;
      if (items && items.length > 0) {
        const filesWithPaths = [];
        const queue = [];

        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (item.webkitGetAsEntry) {
            const entry = item.webkitGetAsEntry();
            if (entry) queue.push(traverseFileTree(entry, ''));
          } else if (item.getAsFile) {
            const f = item.getAsFile();
            if (f) filesWithPaths.push({ file: f, path: '' });
          }
        }

        const results = await Promise.all(queue);
        results.flat().forEach(f => filesWithPaths.push(f));

        if (filesWithPaths.length > 0) {
          handleTraversedFiles(filesWithPaths);
        }
      } else if (e.dataTransfer.files) {
        handleFiles(e.dataTransfer.files);
      }
    });
  }

  // Recursive Directory Traversal via webkitGetAsEntry
  async function traverseFileTree(item, path) {
    if (item.isFile) {
      return new Promise(resolve => {
        item.file(file => {
          resolve([{ file, path: path + file.name }]);
        });
      });
    } else if (item.isDirectory) {
      const dirReader = item.createReader();
      const entries = await new Promise(resolve => {
        const allEntries = [];
        function read() {
          dirReader.readEntries(result => {
            if (result.length === 0) resolve(allEntries);
            else {
              allEntries.push(...result);
              read();
            }
          });
        }
        read();
      });

      const subFiles = await Promise.all(
        entries.map(e => traverseFileTree(e, path + item.name + '/'))
      );
      return subFiles.flat();
    }
    return [];
  }

  function handleTraversedFiles(filesWithPaths) {
    filesWithPaths.forEach(({ file, path }) => {
      const id = 'f_' + Math.random().toString(36).substring(2, 9);
      stagedFiles.push({
        id,
        name: file.name,
        path: path || '',
        type: file.type || 'application/octet-stream',
        size: file.size,
        fileHandle: file
      });
    });
    renderStagedChips();
    checkTotalStagedSize();
  }

  function handleFiles(fileList, isFolder = false) {
    Array.from(fileList).forEach(file => {
      const id = 'f_' + Math.random().toString(36).substring(2, 9);
      const relativePath = file.webkitRelativePath || '';
      stagedFiles.push({
        id,
        name: file.name,
        path: relativePath,
        type: file.type || 'application/octet-stream',
        size: file.size,
        fileHandle: file
      });
    });
    renderStagedChips();
    checkTotalStagedSize();
  }

  function renderStagedChips() {
    while (activeStagedObjectUrls.length > 0) {
      const oldUrl = activeStagedObjectUrls.pop();
      try { URL.revokeObjectURL(oldUrl); } catch (_) {}
    }
    const stagedHeader = document.getElementById('staged-files-header');
    const stagedSummary = document.getElementById('staged-summary-text');
    stagedChipsList.innerHTML = '';
    if (stagedFiles.length === 0) {
      stagedChipsList.classList.add('hidden');
      if (stagedHeader) stagedHeader.classList.add('hidden');
      updateDirectQrStripVisibility();
      return;
    }
    updateDirectQrStripVisibility();
    stagedChipsList.classList.remove('hidden');
    if (stagedHeader) stagedHeader.classList.remove('hidden');
    if (stagedSummary) {
      const totalBytes = stagedFiles.reduce((acc, f) => acc + (f.size || 0), 0);
      stagedSummary.textContent = `${stagedFiles.length} file${stagedFiles.length === 1 ? '' : 's'} · ${formatBytes(totalBytes)}`;
    }

    const grid = document.createElement('div');
    grid.className = 'staged-preview-grid';

    stagedFiles.forEach((f, idx) => {
      const card = document.createElement('div');
      card.className = 'staged-preview-card';
      card.style.setProperty('--chip-i', Math.min(idx, 8));
      const fname = (f.name || '').toLowerCase();
      const ftype = (f.type || '').toLowerCase();
      const isVideo = ftype.startsWith('video/') || ['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v'].some(ext => fname.endsWith('.' + ext));
      const isAudio = ftype.startsWith('audio/') || ['mp3', 'm4a', 'wav', 'ogg', 'aac', 'flac', 'opus'].some(ext => fname.endsWith('.' + ext));
      const isImage = ftype.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].some(ext => fname.endsWith('.' + ext));
      const isPdf = fname.endsWith('.pdf');
      const isZip = ['zip', 'rar', '7z', 'tar', 'gz'].some(ext => fname.endsWith('.' + ext));
      const isCode = ['js', 'ts', 'jsx', 'tsx', 'html', 'css', 'json', 'py', 'go', 'rs', 'c', 'cpp', 'sh'].some(ext => fname.endsWith('.' + ext));
      const isDir = Boolean(f.path && f.path.includes('/'));

      let glyphSvg = renderFileSvg(isDir ? 'dir' : (isZip ? 'zip' : (isPdf ? 'pdf' : (isCode ? 'code' : (isAudio ? 'audio' : (isVideo ? 'video' : (isImage ? 'image' : 'file')))))), isDir, 24);

      if (isImage && f.fileHandle) {
        let thumbUrl = '';
        try {
          thumbUrl = URL.createObjectURL(f.fileHandle);
          activeStagedObjectUrls.push(thumbUrl);
        } catch (e) {}
        card.innerHTML = `
          <div class="staged-thumb-container" style="cursor: pointer;" title="Click to inspect: ${escapeHtml(f.name)}">
            ${thumbUrl ? `<img src="${thumbUrl}" class="staged-thumb-img" alt="${escapeHtml(f.name)}" loading="lazy">` : `<span class="staged-file-glyph">${renderFileSvg('image', false, 24)}</span>`}
          </div>
          <div class="staged-card-meta">
            <span class="staged-card-name" title="${escapeHtml(f.path || f.name)}">${escapeHtml(f.name)}</span>
            <span class="staged-card-size">${formatBytes(f.size)}</span>
          </div>
          <button type="button" class="staged-card-remove" data-idx="${idx}" title="Remove file">&times;</button>
        `;
      } else {
        card.innerHTML = `
          <div class="staged-thumb-container" style="cursor: pointer;" title="Click to inspect: ${escapeHtml(f.name)}">
            <span class="staged-file-glyph">${glyphSvg}</span>
          </div>
          <div class="staged-card-meta">
            <span class="staged-card-name" title="${escapeHtml(f.path || f.name)}">${escapeHtml(f.name)}</span>
            <span class="staged-card-size">${formatBytes(f.size)}</span>
          </div>
          <button type="button" class="staged-card-remove" data-idx="${idx}" title="Remove file">&times;</button>
        `;
      }

      const thumbClickTarget = card.querySelector('.staged-thumb-container');
      if (thumbClickTarget) {
        thumbClickTarget.onclick = () => {
          openFileInspector(f.fileHandle || f, null, null);
        };
      }

      grid.appendChild(card);
    });

    stagedChipsList.appendChild(grid);

    stagedChipsList.querySelectorAll('.staged-card-remove').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = parseInt(e.currentTarget.getAttribute('data-idx'), 10);
        stagedFiles.splice(idx, 1);
        renderStagedChips();
        checkTotalStagedSize();
      });
    });
  }

  function checkTotalStagedSize() {
    const totalBytes = stagedFiles.reduce((acc, f) => acc + (f.size || 0), 0);
    const ONE_GB = 1024 * 1024 * 1024;
    const ZERO_LIMIT = 2.5 * 1024 * 1024;

    if (totalBytes >= ONE_GB) {
      ttlLimitNotice.classList.remove('hidden');
      if (selectTtl.value === '86400') {
        selectTtl.value = '3600';
      }
      selectTtl.querySelector('option[value="86400"]').disabled = true;
    } else {
      ttlLimitNotice.classList.add('hidden');
      const opt24 = selectTtl.querySelector('option[value="86400"]');
      if (opt24) opt24.disabled = false;
    }

    const meter = document.getElementById('zero-db-meter');
    const meterVal = document.getElementById('zero-db-meter-val');
    const meterFill = document.getElementById('zero-db-meter-fill');
    if (meter && meterVal && meterFill) {
      const showMeter = Boolean(checkZeroDb && checkZeroDb.checked);
      meter.classList.toggle('hidden', !showMeter);
      if (showMeter) {
        const textBytes = inputText ? inputText.value.length : 0;
        const used = totalBytes + textBytes;
        const pct = Math.min(100, Math.round((used / ZERO_LIMIT) * 100));
        meterVal.textContent = `${formatBytes(used)} / 2.5 MB`;
        meterFill.style.width = `${pct}%`;
        meterFill.classList.toggle('warn', used > ZERO_LIMIT * 0.75 && used <= ZERO_LIMIT);
        meterFill.classList.toggle('over', used > ZERO_LIMIT);
      }
    }
  }

  // --- SEND FORM SUBMISSION & RESUMABLE CHUNK STREAMING ---
  function setupSendForm() {
    inputText.addEventListener('input', () => {
      detectLiveInput();
      inputText.style.height = 'auto';
      inputText.style.height = Math.min(240, Math.max(92, inputText.scrollHeight)) + 'px';
      if (checkZeroDb && checkZeroDb.checked) checkTotalStagedSize();
    });
    inputText.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (!btnSendDrop.disabled) btnSendDrop.click();
      }
    });

    const btnPasteSend = document.getElementById('btn-paste-send');
    if (btnPasteSend) {
      btnPasteSend.addEventListener('click', async () => {
        try {
          if (!navigator.clipboard || !navigator.clipboard.readText) {
            inputText.focus();
            showToast('Clipboard access unavailable — paste inside the field');
            return;
          }
          const txt = await navigator.clipboard.readText();
          if (!txt) {
            showToast('Clipboard is empty');
            return;
          }
          inputText.value = inputText.value ? `${inputText.value}\n${txt}` : txt;
          inputText.dispatchEvent(new Event('input'));
          showToast('Pasted from clipboard', 'clipboard');
        } catch (_) {
          inputText.focus();
          showToast('Long-press or press Ctrl+V to paste');
        }
      });
    }

    const btnClearSend = document.getElementById('btn-clear-send');
    if (btnClearSend) {
      btnClearSend.addEventListener('click', () => {
        inputText.value = '';
        inputText.style.height = '92px';
        detectLiveInput();
        if (checkZeroDb && checkZeroDb.checked) checkTotalStagedSize();
        inputText.focus();
      });
    }

    const btnClearStaged = document.getElementById('btn-clear-staged');
    if (btnClearStaged) {
      btnClearStaged.addEventListener('click', () => {
        stagedFiles = [];
        renderStagedChips();
        checkTotalStagedSize();
      });
    }

    const btnCancelUpload = document.getElementById('btn-cancel-upload');
    if (btnCancelUpload) {
      btnCancelUpload.addEventListener('click', () => {
        if (activeUploadAbort) {
          activeUploadAbort.aborted = true;
          if (activeUploadAbort.xhrs && activeUploadAbort.xhrs.size > 0) {
            for (const xhr of activeUploadAbort.xhrs) {
              try { xhr.abort(); } catch (_) {}
            }
            activeUploadAbort.xhrs.clear();
          }
          if (activeUploadAbort.currentXhr) {
            try { activeUploadAbort.currentXhr.abort(); } catch (_) {}
          }
        }
      });
    }

    btnSendDrop.addEventListener('click', async () => {
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
      const text = inputText.value.trim();
      if (!text && stagedFiles.length === 0) {
        triggerShake(document.querySelector('.composer-box'));
        if (inputText) inputText.focus();
        showToast('Please add text or select files');
        return;
      }

      setCardBusy(true);
      setButtonLoading(btnSendDrop, true, 'Creating Drop...');
      let coalesceAnim = null;

      try {
        coalesceAnim = LiquidDropStage.beginSendCoalesce({ text, stagedFiles });
        const isZeroDb = Boolean(checkZeroDb && checkZeroDb.checked);
        let isEncrypted = checkE2EE ? checkE2EE.checked : false;
        let e2eeKey = null;
        let e2eeKeyB64 = null;

        if (isEncrypted || isZeroDb) {
          e2eeKey = await CryptoEngine.generateKey();
          e2eeKeyB64 = await CryptoEngine.exportKeyB64(e2eeKey);
          currentE2EEKey = e2eeKey;
          currentE2EEKeyB64 = e2eeKeyB64;
        }

        const customPin = inputCustomPin ? inputCustomPin.value.trim().toUpperCase() : '';
        const ttlSeconds = parseInt(selectTtl.value, 10);
        const burnAfterRead = checkBurn.checked;

        // --- OPTION A: ZERO-DATABASE LINK (100% SERVERLESS, 0 DATABASE WRITES) ---
        if (isZeroDb) {
          setButtonLoading(btnSendDrop, true, 'Encrypting URL Link...');

          const totalFileSize = stagedFiles.reduce((acc, f) => acc + f.size, 0) + (text ? text.length : 0);
          if (totalFileSize > 2.5 * 1024 * 1024) {
            throw new Error('Zero-Database Links are optimized for notes and files under 2.5 MB. Please uncheck "Zero-Database Link" to use 24MB Cloudflare storage chunks for larger files.');
          }

          const zeroFiles = [];
          for (const file of stagedFiles) {
            let b64 = '';
            let compressed = undefined;
            if (file.fileHandle) {
              const compRes = await compressFileIfBeneficial(file.fileHandle, file.name);
              b64 = await fileToBase64(compRes.blob);
              if (compRes.isCompressed) compressed = 'gzip';
            }
            zeroFiles.push({
              id: file.id,
              name: file.name,
              path: file.path || '',
              type: file.type || 'application/octet-stream',
              size: file.size,
              dataBase64: b64,
              inlineDataBase64: b64,
              compressed
            });
          }

          const pin = customPin || ('Z' + Math.random().toString(36).substring(2, 5).toUpperCase());
          const zeroPayload = {
            pin,
            text: text || undefined,
            textType: detectTextType(text),
            files: zeroFiles,
            createdAt: Date.now(),
            expiresAt: Date.now() + ttlSeconds * 1000,
            ttlSeconds,
            title: text ? text.slice(0, 40) : (zeroFiles.length ? `${zeroFiles.length} file(s)` : 'Zero-DB Drop'),
            isZeroDb: true,
          };

          const payloadB64 = await CryptoEngine.packAndEncryptZeroDb(zeroPayload, e2eeKey);
          const directUrl = `${PUBLIC_ORIGIN}/#zdrop=${payloadB64}&k=${e2eeKeyB64}&p=${pin}`;

          const pureSingleUrl = extractPureSingleUrl(text, stagedFiles);
          const data = {
            code: pin,
            directUrl,
            expiresAt: zeroPayload.expiresAt,
            ttlSeconds,
            burnAfterRead: false,
            isEncrypted: true,
            isZeroDb: true,
            rawText: text,
            files: zeroFiles,
            e2eeKeyB64,
            pureSingleUrl: pureSingleUrl || undefined,
            directLinkQr: Boolean(pureSingleUrl && isDirectLinkQrEnabled()),
            itemCount: (text ? 1 : 0) + zeroFiles.length,
            fileCount: zeroFiles.length,
          };

          playChime('success');
          activeDropData = data;
          isExplicitNewSend = false;

          localStorage.setItem(SENDER_STORAGE_KEY, JSON.stringify(data));
          addDropToVaultHistory({
            code: pin,
            createdAt: Date.now(),
            expiresAt: data.expiresAt,
            ttlSeconds,
            burnAfterRead: false,
            isEncrypted: true,
            isZeroDb: true,
            zdropB64: payloadB64,
            e2eeKeyB64,
            direction: 'sent',
            title: text ? text.slice(0, 40) : `${stagedFiles.length} file(s)`,
            fileCount: stagedFiles.length,
            status: 'active'
          });

          if (coalesceAnim) {
            await coalesceAnim.waitReady;
            await coalesceAnim.launchAndClear();
            coalesceAnim = null;
          }
          renderShareScreen(data);
          showView('share');
          showToast(`Zero-Database Drop #${pin} created! 0 DB writes used.`);
          return;
        }

        // --- OPTION B: CLOUDFLARE D1 + BACKBLAZE B2 DIRECT S3 (128 KB INLINE + ADAPTIVE PARALLEL CHUNKS + E2EE V2) ---
        const MAX_CIPHER_CHUNK = 24 * 1024 * 1024;
        const E2EE_OVERHEAD = 28; // 12B IV + 16B AES-GCM Auth Tag
        const INLINE_THRESHOLD = 128 * 1024;
        const manifestFiles = [];

        function chooseChunkSizes(effectiveSize, encryptedFlag) {
          const overhead = encryptedFlag ? E2EE_OVERHEAD : 0;
          let cipherChunkSize = MAX_CIPHER_CHUNK;
          if (effectiveSize <= 8 * 1024 * 1024) {
            cipherChunkSize = MAX_CIPHER_CHUNK; // single chunk, zero split overhead
          } else if (effectiveSize <= 64 * 1024 * 1024) {
            cipherChunkSize = 4 * 1024 * 1024; // parallelize across 4 concurrent streams
          } else if (effectiveSize <= 256 * 1024 * 1024) {
            cipherChunkSize = 8 * 1024 * 1024;
          } else {
            cipherChunkSize = Math.min(MAX_CIPHER_CHUNK, Math.max(16 * 1024 * 1024, Math.ceil(effectiveSize / 490) + E2EE_OVERHEAD));
          }
          const plainChunkSize = cipherChunkSize - overhead;
          return { cipherChunkSize, plainChunkSize };
        }

        for (const file of stagedFiles) {
          let inlineDataBase64 = undefined;
          let fileToUpload = file.fileHandle;
          let isGzipped = false;
          let fileE2eeMode = undefined;

          if (file.fileHandle) {
            const compRes = await compressFileIfBeneficial(file.fileHandle, file.name);
            if (compRes.isCompressed) {
              fileToUpload = compRes.blob;
              isGzipped = true;
            }
          }

          const effectiveSize = fileToUpload ? fileToUpload.size : (file.size || 0);

          if (effectiveSize === 0) {
            inlineDataBase64 = '';
            fileE2eeMode = isEncrypted ? 'single' : undefined;
          } else if (fileToUpload && effectiveSize <= INLINE_THRESHOLD) {
            try {
              if (isEncrypted && e2eeKey) {
                const buffer = await fileToUpload.arrayBuffer();
                const encrypted = await CryptoEngine.encryptBytes(buffer, e2eeKey);
                if (encrypted.byteLength <= INLINE_THRESHOLD) {
                  inlineDataBase64 = uint8ArrayToBase64(encrypted);
                  fileE2eeMode = 'single';
                }
              } else {
                inlineDataBase64 = await fileToBase64(fileToUpload);
              }
            } catch (e) {
              inlineDataBase64 = undefined;
            }
          }

          const isInlined = inlineDataBase64 !== undefined;
          if (!isInlined && isEncrypted) {
            fileE2eeMode = 'chunked-v2';
          }
          const { cipherChunkSize, plainChunkSize } = chooseChunkSizes(effectiveSize, isEncrypted);
          const chunkCount = isInlined ? 0 : Math.max(1, Math.ceil(effectiveSize / plainChunkSize));
          manifestFiles.push({
            id: file.id,
            name: file.name,
            path: file.path || '',
            type: file.type,
            size: file.size,
            chunkCount,
            chunkSize: isInlined ? 0 : cipherChunkSize,
            plainChunkSize: isInlined ? 0 : plainChunkSize,
            e2eeMode: fileE2eeMode,
            inlineDataBase64,
            compressed: isGzipped ? 'gzip' : undefined,
            uploadHandle: fileToUpload
          });
        }

        // Encrypt text note if E2EE
        let processedText = text;
        if (text && isEncrypted && e2eeKey) {
          processedText = await CryptoEngine.encryptText(text, e2eeKey);
        }

        // Step 1: POST metadata manifest
        const payload = {
          customPin: customPin || undefined,
          text: processedText || undefined,
          textType: detectTextType(text),
          ttlSeconds,
          burnAfterRead,
          isEncrypted,
          files: manifestFiles.map(f => {
            const copy = Object.assign({}, f);
            delete copy.uploadHandle;
            delete copy.plainChunkSize;
            return copy;
          })
        };

        const dropHeaders = { 'Content-Type': 'application/json' };
        try {
          const storedKeyObj = JSON.parse(localStorage.getItem('atmr_drop_client_api_key') || '{}');
          if (storedKeyObj && storedKeyObj.apiKey) {
            dropHeaders['Authorization'] = `Bearer ${storedKeyObj.apiKey}`;
          }
        } catch (_) {}

        const res = await fetch(getApiUrl('/api/drop'), {
          method: 'POST',
          headers: dropHeaders,
          body: JSON.stringify(payload)
        });

        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Failed to create drop');
        }

        if (Array.isArray(data.files)) {
          data.files.forEach((sf, i) => {
            if (manifestFiles[i] && sf && sf.id) {
              manifestFiles[i].id = sf.id;
            }
          });
        }

        // Step 2: Stream binary chunks ONLY for files that were not inlined (match strictly by file id!)
        const filesToChunk = manifestFiles.filter(f => f.inlineDataBase64 === undefined).map((f, idx) => ({
          ...f,
          fileHandle: f.uploadHandle || stagedFiles.find(s => s.id === f.id)?.fileHandle || (stagedFiles[idx] ? stagedFiles[idx].fileHandle : null)
        }));
        if (filesToChunk.length > 0) {
          if (coalesceAnim) {
            coalesceAnim.abort();
            coalesceAnim = null;
          }
          await uploadFileChunksWithProgress(data.code, filesToChunk, e2eeKey, data.uploadToken, data.directUpload);
          await LiquidDropStage.playQuickFall();
        } else if (coalesceAnim) {
          await coalesceAnim.waitReady;
          await coalesceAnim.dropDownAndClear();
          coalesceAnim = null;
        }

        playChime('success');
        const pureSingleUrl = extractPureSingleUrl(text, stagedFiles);
        data.rawText = text;
        data.files = manifestFiles.length > 0 ? manifestFiles : (data.files || []);
        data.pureSingleUrl = pureSingleUrl || undefined;
        data.directLinkQr = Boolean(pureSingleUrl && isDirectLinkQrEnabled());
        activeDropData = data;
        isExplicitNewSend = false;

        // Embed E2EE key in URL hash fragment
        if (isEncrypted && e2eeKeyB64) {
          data.directUrl += `#key=${e2eeKeyB64}`;
          data.e2eeKeyB64 = e2eeKeyB64;
        }

        // Persist sender state and add to Vault History
        localStorage.setItem(SENDER_STORAGE_KEY, JSON.stringify(data));
        addDropToVaultHistory({
          code: data.code,
          uploadToken: data.uploadToken,
          createdAt: Date.now(),
          expiresAt: data.expiresAt,
          ttlSeconds: data.ttlSeconds,
          burnAfterRead: data.burnAfterRead,
          isEncrypted,
          e2eeKeyB64,
          direction: 'sent',
          title: text ? text.slice(0, 40) : `${stagedFiles.length} file(s)`,
          fileCount: stagedFiles.length,
          status: 'active'
        });

        renderShareScreen(data);
        showView('share');
        showToast(`Drop #${data.code} created!`);

        // Start WebRTC P2P listener & pickup watcher
        initWebRTCSender(data.code);
        startPickupWatcher(data.code);

      } catch (err) {
        if (coalesceAnim) {
          coalesceAnim.abort();
          coalesceAnim = null;
        }
        LiquidDropStage.clear();
        console.error('CREATE DROP ERROR:', err);
        showToast(err.message || 'Error creating drop');
        uploadProgressContainer.classList.add('hidden');
      } finally {
        setCardBusy(false);
        setButtonLoading(btnSendDrop, false, 'Create Drop');
      }
    });
  }

  // Multi-Part Concurrent Chunk Upload (Direct Backblaze B2 S3 Presigned PUT + 4x Worker Pool + Proxy Fallback)
  async function uploadFileChunksWithProgress(code, files, e2eeKey, uploadToken, directUpload) {
    uploadProgressContainer.classList.remove('hidden');
    uploadProgressBar.style.width = '0%';
    uploadPercentBadge.textContent = '0%';

    const abortCtrl = { aborted: false, xhrs: new Set(), currentXhr: null };
    activeUploadAbort = abortCtrl;

    const useDirectB2 = Boolean(directUpload && directUpload.provider === 'b2');
    const urlMap = new Map();
    if (useDirectB2 && directUpload.urls && typeof directUpload.urls === 'object') {
      for (const [fId, list] of Object.entries(directUpload.urls)) {
        if (Array.isArray(list)) {
          list.forEach((u, idx) => {
            if (u) urlMap.set(`${fId}:${idx}`, u);
          });
        }
      }
    }

    // Build flat task queue across all files & chunks
    const tasks = [];
    const fileMetaStats = new Map(); // fileId -> { chunkCount, directCount, proxyCount }
    let totalBytes = 0;

    for (const file of files) {
      const actualSize = file.fileHandle ? file.fileHandle.size : file.size;
      const plainSliceSize = file.plainChunkSize || file.chunkSize || (24 * 1024 * 1024);
      const chunkCount = Math.max(1, Math.ceil(actualSize / plainSliceSize));
      fileMetaStats.set(file.id, { file, chunkCount, directCount: 0, proxyCount: 0 });
      totalBytes += actualSize;

      for (let cIdx = 0; cIdx < chunkCount; cIdx++) {
        const start = cIdx * plainSliceSize;
        const end = Math.min(actualSize, start + plainSliceSize);
        tasks.push({
          key: `${file.id}:${cIdx}`,
          file,
          fileId: file.id,
          chunkIndex: cIdx,
          chunkCount,
          start,
          end,
          plainBytes: end - start,
        });
      }
    }

    // Fetch any missing presigned URLs in batches of 100 (e.g. drops with > 200 chunks)
    if (useDirectB2) {
      const missingRefs = tasks
        .filter((t) => !urlMap.has(t.key))
        .map((t) => ({ fileId: t.fileId, chunkIndex: t.chunkIndex }));
      const presignPath = directUpload.presignEndpoint || `/api/drop/${code}/presign`;
      for (let i = 0; i < missingRefs.length; i += 100) {
        if (abortCtrl.aborted) throw new Error('Upload cancelled');
        const batch = missingRefs.slice(i, i + 100);
        const pRes = await fetch(getApiUrl(presignPath), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(uploadToken ? { 'X-Upload-Token': uploadToken } : {})
          },
          body: JSON.stringify({ chunks: batch })
        });
        if (!pRes.ok) {
          throw new Error(`Failed to presign upload URLs (${pRes.status})`);
        }
        const pData = await pRes.json();
        if (pData && pData.urls) {
          for (const [k, u] of Object.entries(pData.urls)) {
            if (u) urlMap.set(k, u);
          }
        }
      }
    }

    const loadedByTask = new Map();
    let completedTasks = 0;
    const startTime = Date.now();
    const directCommittedRefs = [];
    const proxyFallbackFiles = new Set();

    function refreshAggregateProgress(label) {
      let loadedSum = 0;
      for (const v of loadedByTask.values()) loadedSum += v;
      const pct = Math.min(99, Math.round((loadedSum / (totalBytes || 1)) * 100));
      uploadProgressBar.style.width = pct + '%';
      uploadPercentBadge.textContent = pct + '%';
      uploadBytesText.textContent = `${formatBytes(loadedSum)} / ${formatBytes(totalBytes)}`;
      const elapsedSec = (Date.now() - startTime) / 1000;
      if (elapsedSec > 0.25) {
        uploadSpeedText.textContent = `${formatBytes(loadedSum / elapsedSec)}/s`;
      }
      if (label) {
        uploadStatusText.textContent = label;
      }
    }

    const CONCURRENCY = Math.min(4, tasks.length || 1);
    let nextTaskIdx = 0;

    async function runWorker() {
      while (true) {
        if (abortCtrl.aborted) throw new Error('Upload cancelled');
        const idx = nextTaskIdx++;
        if (idx >= tasks.length) return;

        const task = tasks[idx];
        let chunkBlob = task.file.fileHandle.slice(task.start, task.end);
        if (e2eeKey) {
          const buffer = await chunkBlob.arrayBuffer();
          const encrypted = await CryptoEngine.encryptBytes(buffer, e2eeKey);
          chunkBlob = new Blob([encrypted], { type: 'application/octet-stream' });
        }

        const directUrl = useDirectB2 ? urlMap.get(task.key) : null;
        let uploadedDirect = false;
        let uploadedProxy = false;

        refreshAggregateProgress(
          `Uploading ${tasks.length} ${tasks.length === 1 ? 'chunk' : 'chunks'} (${completedTasks}/${tasks.length} done)...`
        );

        if (directUrl) {
          let attempt = 0;
          let fallbackToProxy = false;
          while (!uploadedDirect && attempt < 3) {
            if (abortCtrl.aborted) throw new Error('Upload cancelled');
            attempt++;
            try {
              await uploadChunkToDirectUrlXHR(directUrl, chunkBlob, (chunkLoaded) => {
                const scaled = task.plainBytes > 0 ? Math.min(task.plainBytes, chunkLoaded) : 0;
                loadedByTask.set(task.key, scaled);
                refreshAggregateProgress();
              }, abortCtrl);
              uploadedDirect = true;
            } catch (err) {
              if (abortCtrl.aborted) throw err;
              if (err && err.isCorsOrNetwork) {
                if (attempt >= 2) {
                  fallbackToProxy = true;
                  break;
                }
              } else if (err && err.noRetry) {
                throw err;
              }
              await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt - 1)));
            }
          }
          if (uploadedDirect) {
            directCommittedRefs.push({ fileId: task.fileId, chunkIndex: task.chunkIndex });
            const st = fileMetaStats.get(task.fileId);
            if (st) st.directCount++;
          } else if (fallbackToProxy) {
            proxyFallbackFiles.add(task.fileId);
          }
        }

        if (!uploadedDirect) {
          let attempt = 0;
          while (!uploadedProxy && attempt < 3) {
            if (abortCtrl.aborted) throw new Error('Upload cancelled');
            attempt++;
            try {
              await uploadSingleChunkXHR(code, task.fileId, task.chunkIndex, chunkBlob, uploadToken, (chunkLoaded) => {
                const scaled = task.plainBytes > 0 ? Math.min(task.plainBytes, chunkLoaded) : 0;
                loadedByTask.set(task.key, scaled);
                refreshAggregateProgress();
              }, abortCtrl);
              uploadedProxy = true;
            } catch (chunkErr) {
              if (abortCtrl.aborted || attempt >= 3 || (chunkErr && chunkErr.noRetry)) {
                throw chunkErr;
              }
              await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt - 1)));
            }
          }
          if (uploadedProxy) {
            const st = fileMetaStats.get(task.fileId);
            if (st) st.proxyCount++;
          }
        }

        loadedByTask.set(task.key, task.plainBytes);
        completedTasks++;
        refreshAggregateProgress(
          `Uploading (${completedTasks}/${tasks.length} ${tasks.length === 1 ? 'chunk' : 'chunks'})...`
        );
      }
    }

    try {
      const workers = [];
      for (let w = 0; w < CONCURRENCY; w++) {
        workers.push(runWorker());
      }
      await Promise.all(workers);

      // Commit directly uploaded B2 chunks to D1 in batches of 20 (finalizing multi-chunk files on the last batch)
      const directMultiChunkToFinalize = [];
      for (const [fId, st] of fileMetaStats.entries()) {
        if (st.chunkCount > 1 && st.proxyCount === 0 && st.directCount === st.chunkCount) {
          directMultiChunkToFinalize.push(fId);
        }
      }

      if (directCommittedRefs.length > 0) {
        uploadStatusText.textContent = 'Finalizing drop...';
        const commitPath = (directUpload && directUpload.commitEndpoint) || `/api/drop/${code}/commit-direct`;
        const BATCH = 20;
        for (let i = 0; i < directCommittedRefs.length; i += BATCH) {
          if (abortCtrl.aborted) throw new Error('Upload cancelled');
          const chunkBatch = directCommittedRefs.slice(i, i + BATCH);
          const isLastBatch = i + BATCH >= directCommittedRefs.length;
          const bodyObj = {
            chunks: chunkBatch,
            ...(isLastBatch && directMultiChunkToFinalize.length > 0
              ? { finalizeFiles: directMultiChunkToFinalize }
              : {})
          };

          let ok = false;
          let attempts = 0;
          let backoff = 200;
          while (!ok && attempts < 4) {
            if (abortCtrl.aborted) throw new Error('Upload cancelled');
            attempts++;
            const cRes = await fetch(getApiUrl(commitPath), {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(uploadToken ? { 'X-Upload-Token': uploadToken } : {})
              },
              body: JSON.stringify(bodyObj)
            });
            if (cRes.ok) {
              ok = true;
              break;
            }
            if ((cRes.status === 409 || cRes.status === 429 || cRes.status >= 500) && attempts < 4) {
              await new Promise((r) => setTimeout(r, backoff));
              backoff = Math.min(2000, backoff * 2);
              continue;
            }
            const errBody = await cRes.json().catch(() => ({}));
            throw new Error(errBody.error || `Commit failed (${cRes.status})`);
          }
        }
      }

      // Call /complete for any multi-chunk files that used the proxy fallback (or mixed direct+proxy)
      for (const [fId, st] of fileMetaStats.entries()) {
        if (st.chunkCount > 1 && st.proxyCount > 0) {
          let compSuccess = false;
          let compAttempts = 0;
          let backoff = 150;
          while (!compSuccess && compAttempts < 6) {
            if (abortCtrl.aborted) throw new Error('Upload cancelled');
            compAttempts++;
            try {
              const compRes = await fetch(getApiUrl(`/api/drop/${code}/file/${fId}/complete`), {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(uploadToken ? { 'X-Upload-Token': uploadToken } : {})
                }
              });
              if (compRes.ok) {
                compSuccess = true;
                break;
              }
              if (compRes.status === 409 && compAttempts < 6) {
                await new Promise((r) => setTimeout(r, backoff));
                backoff = Math.min(2000, backoff * 2);
                continue;
              }
              throw new Error(`Finalize failed (${compRes.status})`);
            } catch (e) {
              if (compAttempts >= 6) throw e;
              await new Promise((r) => setTimeout(r, backoff));
              backoff = Math.min(2000, backoff * 2);
            }
          }
        }
      }

      uploadProgressBar.style.width = '100%';
      uploadPercentBadge.textContent = '100%';
      uploadStatusText.textContent = 'Upload complete!';
      setTimeout(() => { uploadProgressContainer.classList.add('hidden'); }, 800);
    } catch (err) {
      if (abortCtrl.aborted && uploadToken) {
        fetch(getApiUrl(`/api/drop/${code}`), {
          method: 'DELETE',
          headers: { 'X-Upload-Token': uploadToken }
        }).catch(() => {});
      }
      throw err;
    } finally {
      activeUploadAbort = null;
    }
  }

  function uploadChunkToDirectUrlXHR(presignedUrl, blob, onProgress, abortCtrl) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      if (abortCtrl && abortCtrl.xhrs) abortCtrl.xhrs.add(xhr);
      if (abortCtrl) abortCtrl.currentXhr = xhr;
      xhr.open('PUT', presignedUrl, true);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');

      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) {
          onProgress(e.loaded);
        }
      };

      const cleanup = () => {
        if (abortCtrl && abortCtrl.xhrs) abortCtrl.xhrs.delete(xhr);
      };

      xhr.onload = () => {
        cleanup();
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(xhr.response);
        } else {
          const err = new Error(`Direct upload failed with status ${xhr.status}`);
          if (xhr.status >= 400 && xhr.status < 500 && xhr.status !== 429) {
            err.noRetry = true;
          }
          reject(err);
        }
      };

      xhr.onabort = () => {
        cleanup();
        const err = new Error('Upload cancelled');
        err.noRetry = true;
        reject(err);
      };

      xhr.onerror = () => {
        cleanup();
        const err = new Error('Direct upload network/CORS error');
        err.isCorsOrNetwork = true;
        reject(err);
      };

      xhr.send(blob);
    });
  }

  function uploadSingleChunkXHR(code, fileId, chunkIndex, blob, uploadToken, onProgress, abortCtrl) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      if (abortCtrl && abortCtrl.xhrs) abortCtrl.xhrs.add(xhr);
      if (abortCtrl) abortCtrl.currentXhr = xhr;
      const url = getApiUrl(`/api/drop/${code}/file/${fileId}/chunk/${chunkIndex}`);
      xhr.open('PUT', url, true);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      if (uploadToken) {
        xhr.setRequestHeader('X-Upload-Token', uploadToken);
      }
      try {
        const storedKeyObj = JSON.parse(localStorage.getItem('atmr_drop_client_api_key') || '{}');
        if (storedKeyObj && storedKeyObj.apiKey) {
          xhr.setRequestHeader('Authorization', `Bearer ${storedKeyObj.apiKey}`);
        }
      } catch (_) {}

      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) {
          onProgress(e.loaded);
        }
      };

      const cleanup = () => {
        if (abortCtrl && abortCtrl.xhrs) abortCtrl.xhrs.delete(xhr);
      };

      xhr.onload = () => {
        cleanup();
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(xhr.response);
        } else {
          const err = new Error(`Chunk upload failed with status ${xhr.status}`);
          if (xhr.status >= 400 && xhr.status < 500 && xhr.status !== 429) {
            err.noRetry = true;
          }
          reject(err);
        }
      };

      xhr.onabort = () => {
        cleanup();
        const err = new Error('Upload cancelled');
        err.noRetry = true;
        reject(err);
      };
      xhr.onerror = () => {
        cleanup();
        reject(new Error('Network error uploading chunk'));
      };
      xhr.send(blob);
    });
  }

  // --- WEBRTC P2P DIRECT LAN ACCELERATOR ("ZERO CLOUD" MODE) ---
  const rtcConfig = {
    iceServers: [
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun.l.google.com:19302' }
    ]
  };

  let rtcPollInterval = null;
  let rtcCandidateQueue = [];
  let rtcCandidateTimer = null;
  let rtcSendPromiseChain = Promise.resolve();

  function stopWebRTCPolling() {
    if (rtcPollInterval) {
      clearInterval(rtcPollInterval);
      rtcPollInterval = null;
    }
    if (rtcCandidateTimer) {
      clearTimeout(rtcCandidateTimer);
      rtcCandidateTimer = null;
    }
  }

  function queueWebRTCSignal(code, from, type, payload) {
    const sig = {
      id: `${type}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      type,
      payload,
      timestamp: Date.now()
    };

    if (type === 'offer' || type === 'answer') {
      // Immediate flush for critical SDP negotiation
      sendWebRTCBatch(code, from, [sig]);
    } else if (type === 'candidate') {
      // 450ms debounce flush for Trickle ICE candidates (aggregates all host/srflx candidates into 1 single KV write)
      rtcCandidateQueue.push(sig);
      if (!rtcCandidateTimer) {
        rtcCandidateTimer = setTimeout(() => {
          rtcCandidateTimer = null;
          if (rtcCandidateQueue.length > 0) {
            const batch = rtcCandidateQueue.slice();
            rtcCandidateQueue = [];
            sendWebRTCBatch(code, from, batch);
          }
        }, 450);
      }
    }
  }

  function sendWebRTCBatch(code, from, signals) {
    if (!signals || signals.length === 0) return;
    // Chain sequentially to guarantee client-side serialized delivery without self-clobbering
    rtcSendPromiseChain = rtcSendPromiseChain.then(async () => {
      try {
        await fetch(getApiUrl(`/api/webrtc/${code}/signal`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ from, signals })
        });
      } catch (e) {
        console.warn('WebRTC signal send failed:', e);
      }
    });
  }

  function initWebRTCSender(code) {
    if (!window.RTCPeerConnection) return;
    stopWebRTCPolling();
    try {
      activePeerConnection = new RTCPeerConnection(rtcConfig);
      activeDataChannel = activePeerConnection.createDataChannel('atmr_p2p_channel');

      activeDataChannel.onopen = () => {
        isP2PConnected = true;
        stopWebRTCPolling();
        setupDataChannelHandlers(activeDataChannel, true);
        shareP2pBadge.classList.remove('hidden');
        shareP2pText.textContent = 'Direct P2P Connected (100 MB/s)';
        showToast('Direct P2P LAN Channel Established!');
      };

      activePeerConnection.onicecandidate = (e) => {
        if (e.candidate) {
          queueWebRTCSignal(code, 'sender', 'candidate', e.candidate);
        }
      };

      activePeerConnection.onconnectionstatechange = () => {
        if (activePeerConnection.connectionState === 'connected') {
          stopWebRTCPolling();
        }
      };

      // Listen for incoming offers from receiver
      pollWebRTCSignals(code, 'sender', async (signal) => {
        if (signal.type === 'offer') {
          if (activePeerConnection && (activePeerConnection.signalingState === 'stable' || activePeerConnection.signalingState === 'have-local-offer')) {
            try {
              await activePeerConnection.setRemoteDescription(new RTCSessionDescription(signal.payload));
              const answer = await activePeerConnection.createAnswer();
              await activePeerConnection.setLocalDescription(answer);
              queueWebRTCSignal(code, 'sender', 'answer', answer);
            } catch (e) {
              console.warn('Error handling WebRTC offer:', e);
            }
          }
        } else if (signal.type === 'candidate' && signal.payload) {
          try {
            await activePeerConnection.addIceCandidate(new RTCIceCandidate(signal.payload));
          } catch (e) {}
        }
      });
    } catch (e) {}
  }

  async function initWebRTCReceiver(code) {
    if (!window.RTCPeerConnection) return;
    stopWebRTCPolling();
    try {
      activePeerConnection = new RTCPeerConnection(rtcConfig);

      activePeerConnection.ondatachannel = (e) => {
        activeDataChannel = e.channel;
        const handleOpen = () => {
          isP2PConnected = true;
          stopWebRTCPolling();
          setupDataChannelHandlers(activeDataChannel, false);
          vaultP2pBadge.classList.remove('hidden');
          showToast('Direct P2P LAN Connected!');
        };
        activeDataChannel.onopen = handleOpen;
        if (activeDataChannel.readyState === 'open') {
          handleOpen();
        }
      };

      activePeerConnection.onicecandidate = (e) => {
        if (e.candidate) {
          queueWebRTCSignal(code, 'receiver', 'candidate', e.candidate);
        }
      };

      activePeerConnection.onconnectionstatechange = () => {
        if (activePeerConnection.connectionState === 'connected') {
          stopWebRTCPolling();
        }
      };

      const offer = await activePeerConnection.createOffer();
      await activePeerConnection.setLocalDescription(offer);
      queueWebRTCSignal(code, 'receiver', 'offer', offer);

      // Poll for answer
      pollWebRTCSignals(code, 'receiver', async (signal) => {
        if (signal.type === 'answer') {
          if (activePeerConnection && activePeerConnection.signalingState === 'have-local-offer') {
            try {
              await activePeerConnection.setRemoteDescription(new RTCSessionDescription(signal.payload));
            } catch (e) {
              console.warn('Error setting remote description:', e);
            }
          }
        } else if (signal.type === 'candidate' && signal.payload) {
          try {
            await activePeerConnection.addIceCandidate(new RTCIceCandidate(signal.payload));
          } catch (e) {}
        }
      });
    } catch (e) {}
  }

  function pollWebRTCSignals(code, forPeer, onSignal) {
    stopWebRTCPolling();
    const seenSignalIds = new Set();
    let pollCount = 0;
    let lastSignalTimestamp = 0;

    const tick = async () => {
      if (isP2PConnected) {
        stopWebRTCPolling();
        return;
      }
      if (document.hidden) {
        // Paused while tab is in background
        return;
      }
      pollCount++;
      try {
        const sinceQuery = lastSignalTimestamp > 0 ? `&since=${lastSignalTimestamp}` : '';
        const res = await fetch(getApiUrl(`/api/webrtc/${code}/signal?for=${forPeer}${sinceQuery}`));
        if (res.ok) {
          const data = await res.json();
          if (data.latestTimestamp && data.latestTimestamp > lastSignalTimestamp) {
            lastSignalTimestamp = data.latestTimestamp;
          }
          if (data.signals && Array.isArray(data.signals)) {
            for (const sig of data.signals) {
              const sigId = sig.id || `${sig.type}_${sig.timestamp}`;
              if (!seenSignalIds.has(sigId)) {
                seenSignalIds.add(sigId);
                onSignal(sig);
              }
            }
          }
        }
      } catch (e) {}

      // Adaptive polling timeout (30 seconds max = 20 polls)
      if (pollCount >= 20) {
        stopWebRTCPolling();
      }
    };

    rtcPollInterval = setInterval(tick, 1500);
    // Initial immediate tick
    setTimeout(tick, 200);
  }

  // --- WEBRTC P2P DATA CHANNEL ACCELERATOR & PROTOCOL ---
  const pendingP2PRequests = new Map();
  const p2pIncomingBuffers = new Map();

  function setupDataChannelHandlers(channel, isSender) {
    if (!channel) return;
    channel.binaryType = 'arraybuffer';
    try {
      channel.bufferedAmountLowThreshold = 262144; // 256KB buffer
    } catch (e) {}

    channel.onmessage = async (event) => {
      // Control messages (JSON strings)
      if (typeof event.data === 'string') {
        try {
          const msg = JSON.parse(event.data);
          if (isSender && msg.type === 'P2P_REQ_FILE') {
            const target = stagedFiles.find(f => f.id === msg.fileId) ||
              (activeDropData && activeDropData.files && activeDropData.files.find(f => f.id === msg.fileId));
            const handle = target ? (target.fileHandle || target) : null;
            if (handle && (handle instanceof File || handle instanceof Blob)) {
              await sendFileViaDataChannel(channel, handle, msg.fileId);
            } else {
              try {
                channel.send(JSON.stringify({ type: 'P2P_FILE_ERROR', fileId: msg.fileId, error: 'File handle not in memory' }));
              } catch (e) {}
            }
          } else if (!isSender && msg.type === 'P2P_FILE_START') {
            p2pIncomingBuffers.set(msg.fileId, {
              meta: msg,
              chunks: [],
              receivedBytes: 0,
              totalBytes: msg.size
            });
          } else if (!isSender && msg.type === 'P2P_FILE_DONE') {
            const transfer = p2pIncomingBuffers.get(msg.fileId);
            if (transfer) {
              const mime = transfer.meta.mimeType || 'application/octet-stream';
              const assembledBlob = new Blob(transfer.chunks, { type: mime });
              p2pIncomingBuffers.delete(msg.fileId);
              const req = pendingP2PRequests.get(msg.fileId);
              if (req) {
                pendingP2PRequests.delete(msg.fileId);
                req.resolve(assembledBlob);
              }
            }
          } else if (!isSender && msg.type === 'P2P_FILE_ERROR') {
            const req = pendingP2PRequests.get(msg.fileId);
            if (req) {
              pendingP2PRequests.delete(msg.fileId);
              req.reject(new Error(msg.error || 'P2P file error'));
            }
          }
        } catch (e) {
          console.warn('P2P control message error:', e);
        }
      } else if (!isSender && event.data instanceof ArrayBuffer) {
        // Binary chunk: 4 bytes id length, UTF-8 fileId, then chunk binary
        const dv = new DataView(event.data);
        const idLen = dv.getUint32(0);
        const idBytes = new Uint8Array(event.data, 4, idLen);
        const fileId = new TextDecoder().decode(idBytes);
        const chunkData = event.data.slice(4 + idLen);

        const transfer = p2pIncomingBuffers.get(fileId);
        if (transfer) {
          transfer.chunks.push(chunkData);
          transfer.receivedBytes += chunkData.byteLength;
        }
      }
    };
  }

  async function sendFileViaDataChannel(channel, fileBlob, fileId) {
    const CHUNK_SIZE = 64 * 1024; // 64KB chunks
    const totalSize = fileBlob.size;
    const idEncoded = new TextEncoder().encode(fileId);
    const idLen = idEncoded.byteLength;

    channel.send(JSON.stringify({
      type: 'P2P_FILE_START',
      fileId,
      size: totalSize,
      mimeType: fileBlob.type || 'application/octet-stream'
    }));

    let offset = 0;
    while (offset < totalSize) {
      const nextOffset = Math.min(offset + CHUNK_SIZE, totalSize);
      const slice = fileBlob.slice(offset, nextOffset);
      const buf = await slice.arrayBuffer();

      const frame = new Uint8Array(4 + idLen + buf.byteLength);
      const dv = new DataView(frame.buffer);
      dv.setUint32(0, idLen);
      frame.set(idEncoded, 4);
      frame.set(new Uint8Array(buf), 4 + idLen);

      if (channel.bufferedAmount > channel.bufferedAmountLowThreshold) {
        await new Promise(res => {
          const onLow = () => {
            channel.removeEventListener('bufferedamountlow', onLow);
            res();
          };
          channel.addEventListener('bufferedamountlow', onLow);
        });
      }

      channel.send(frame.buffer);
      offset = nextOffset;
    }

    channel.send(JSON.stringify({ type: 'P2P_FILE_DONE', fileId }));
  }

  function requestFileViaP2P(fileId, timeoutMs = 3500) {
    if (!isP2PConnected || !activeDataChannel || activeDataChannel.readyState !== 'open') {
      return Promise.reject(new Error('P2P not connected'));
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingP2PRequests.delete(fileId);
        reject(new Error('P2P request timed out'));
      }, timeoutMs);

      pendingP2PRequests.set(fileId, {
        resolve: (blob) => {
          clearTimeout(timer);
          resolve(blob);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        }
      });

      try {
        activeDataChannel.send(JSON.stringify({ type: 'P2P_REQ_FILE', fileId }));
      } catch (err) {
        clearTimeout(timer);
        pendingP2PRequests.delete(fileId);
        reject(err);
      }
    });
  }

  // Unified File Resolver (P2P + E2EE + Inlined + KV Stream)
  async function resolveFileBlob(file, dropCode = null, e2eeKey = null, downloadToken = null) {
    if (!file) throw new Error('No file provided');

    // 1. Direct local handle (already on device or staged in memory)
    if (file instanceof File || file instanceof Blob) {
      return file;
    }
    if (file.fileHandle instanceof File || file.fileHandle instanceof Blob) {
      return file.fileHandle;
    }

    const mimeType = file.type || 'application/octet-stream';

    // 2. Inlined Data (0-byte, Small D1 Inline, or Zero-DB Drops)
    if (file.inlineDataBase64 !== undefined || file.dataBase64 !== undefined) {
      const rawB64 = file.inlineDataBase64 !== undefined ? file.inlineDataBase64 : file.dataBase64;
      const rawBlob = rawB64 === ''
        ? new Blob([new Uint8Array(0)], { type: mimeType })
        : base64ToBlob(rawB64, mimeType);
      let blob = rawBlob;
      if (e2eeKey && rawB64 !== '') {
        const cipherBuf = await rawBlob.arrayBuffer();
        const plainBuf = await CryptoEngine.decryptBytes(cipherBuf, e2eeKey);
        blob = new Blob([plainBuf], { type: mimeType });
      }
      blob = await decompressFileIfCompressed(blob, file.compressed === 'gzip');
      return blob;
    }

    // 3. WebRTC Direct P2P LAN Transfer (Zero Cloud)
    if (isP2PConnected && activeDataChannel && activeDataChannel.readyState === 'open' && file.id) {
      try {
        let p2pBlob = await requestFileViaP2P(file.id, 3500);
        if (e2eeKey) {
          const cipherBuf = await p2pBlob.arrayBuffer();
          const plainBuf = await CryptoEngine.decryptBytes(cipherBuf, e2eeKey);
          p2pBlob = new Blob([plainBuf], { type: mimeType });
        }
        p2pBlob = await decompressFileIfCompressed(p2pBlob, file.compressed === 'gzip');
        return p2pBlob;
      } catch (p2pErr) {
        // Fallback transparently to edge download below
      }
    }

    // 4. Remote D1 + Sanity CDN Download (Supports Chunked E2EE v2 Byte-Range Decryption)
    if (dropCode && file.id) {
      let fileUrl = getApiUrl(`/api/file/${dropCode}/${file.id}`);
      if (downloadToken) {
        fileUrl += (fileUrl.includes('?') ? '&' : '?') + `dt=${encodeURIComponent(downloadToken)}`;
      }
      const fetchHeaders = {};
      if (downloadToken) {
        fetchHeaders['X-Download-Token'] = downloadToken;
      }

      const declaredChunkCount = file.chunkCount || 1;
      const declaredChunkSize = file.chunkSize || (24 * 1024 * 1024);

      if (e2eeKey && (file.e2eeMode === 'chunked-v2' || declaredChunkCount > 1) && declaredChunkCount > 1) {
        const decryptedParts = [];
        const firstRes = await fetch(fileUrl, {
          headers: { ...fetchHeaders, 'Range': `bytes=0-${declaredChunkSize - 1}` }
        });
        if (!firstRes.ok) throw new Error(`HTTP ${firstRes.status}`);

        if (firstRes.status === 200) {
          const singleBuf = await firstRes.arrayBuffer();
          try {
            decryptedParts.push(await CryptoEngine.decryptBytes(singleBuf, e2eeKey));
          } catch (_) {
            for (let off = 0; off < singleBuf.byteLength; off += declaredChunkSize) {
              const slice = singleBuf.slice(off, Math.min(singleBuf.byteLength, off + declaredChunkSize));
              decryptedParts.push(await CryptoEngine.decryptBytes(slice, e2eeKey));
            }
          }
        } else {
          const contentRange = firstRes.headers.get('Content-Range') || '';
          const totalMatch = contentRange.match(/\/(\d+)$/);
          const totalCipherLen = totalMatch ? parseInt(totalMatch[1], 10) : (declaredChunkCount * declaredChunkSize);
          decryptedParts.push(await CryptoEngine.decryptBytes(await firstRes.arrayBuffer(), e2eeKey));

          for (let cIdx = 1; cIdx < declaredChunkCount; cIdx++) {
            const start = cIdx * declaredChunkSize;
            if (start >= totalCipherLen) break;
            const end = Math.min(totalCipherLen - 1, (cIdx + 1) * declaredChunkSize - 1);
            const cRes = await fetch(fileUrl, {
              headers: { ...fetchHeaders, 'Range': `bytes=${start}-${end}` }
            });
            if (!cRes.ok) throw new Error(`HTTP ${cRes.status}`);
            decryptedParts.push(await CryptoEngine.decryptBytes(await cRes.arrayBuffer(), e2eeKey));
          }
        }

        let blob = new Blob(decryptedParts, { type: mimeType });
        blob = await decompressFileIfCompressed(blob, file.compressed === 'gzip');
        return blob;
      }

      const res = await fetch(fileUrl, { headers: fetchHeaders });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      let blob = null;
      if (e2eeKey) {
        const cipherBuf = await res.arrayBuffer();
        const plainBuf = await CryptoEngine.decryptBytes(cipherBuf, e2eeKey);
        blob = new Blob([plainBuf], { type: mimeType });
      } else {
        blob = await res.blob();
      }
      blob = await decompressFileIfCompressed(blob, file.compressed === 'gzip');
      return blob;
    }

    throw new Error('File data could not be loaded');
  }

  function getVaultBlobCacheKey(file, dropCode, e2eeKey) {
    return `${dropCode || 'local'}:${file.id || file.name}:${e2eeKey ? '1' : '0'}`;
  }

  async function resolveFileBlobCached(file, dropCode = null, e2eeKey = null, downloadToken = null) {
    if (!file) throw new Error('No file provided');
    if (file instanceof File || file instanceof Blob) return file;
    if (file.fileHandle instanceof File || file.fileHandle instanceof Blob) return file.fileHandle;

    const key = getVaultBlobCacheKey(file, dropCode, e2eeKey);
    if (vaultBlobCache.has(key)) {
      return vaultBlobCache.get(key);
    }
    if (vaultInflightFetches.has(key)) {
      return vaultInflightFetches.get(key);
    }

    const promise = resolveFileBlob(file, dropCode, e2eeKey, downloadToken)
      .then((blob) => {
        if (blob) vaultBlobCache.set(key, blob);
        vaultInflightFetches.delete(key);
        return blob;
      })
      .catch((err) => {
        vaultInflightFetches.delete(key);
        throw err;
      });
    vaultInflightFetches.set(key, promise);
    return promise;
  }

  async function runWithConcurrency(items, concurrency, workerFn) {
    if (!items || items.length === 0) return;
    let cursor = 0;
    const workers = [];
    const limit = Math.min(concurrency, items.length);
    for (let i = 0; i < limit; i++) {
      workers.push((async () => {
        while (cursor < items.length) {
          const idx = cursor++;
          await workerFn(items[idx], idx);
        }
      })());
    }
    await Promise.all(workers);
  }

  function uniqueZipPath(usedPaths, rawPath) {
    const clean = (rawPath || 'file').replace(/^\/+/, '') || 'file';
    if (!usedPaths.has(clean)) {
      usedPaths.add(clean);
      return clean;
    }
    const slashIdx = clean.lastIndexOf('/');
    const dir = slashIdx >= 0 ? clean.slice(0, slashIdx + 1) : '';
    const base = slashIdx >= 0 ? clean.slice(slashIdx + 1) : clean;
    const dotIdx = base.lastIndexOf('.');
    const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
    const ext = dotIdx > 0 ? base.slice(dotIdx) : '';
    let n = 2;
    let candidate = `${dir}${stem} (${n})${ext}`;
    while (usedPaths.has(candidate)) {
      n++;
      candidate = `${dir}${stem} (${n})${ext}`;
    }
    usedPaths.add(candidate);
    return candidate;
  }

  function setVaultLoadingState(isLoading, pin = '') {
    const skeleton = document.getElementById('vault-loading-skeleton');
    const statusText = document.getElementById('vault-status-text');
    const loaderPin = document.getElementById('vault-loader-pin');
    const bulkBar = document.getElementById('vault-bulk-download-bar');
    if (isLoading) {
      if (skeleton) skeleton.classList.remove('hidden');
      if (statusText) statusText.textContent = pin ? `Loading #${pin}...` : 'Loading...';
      if (loaderPin) loaderPin.textContent = pin || '----';
      if (receiveExpiryText) receiveExpiryText.textContent = '--:--';
      [receiveBurnNotice, vaultE2eeBadge, vaultZeroDbBadge, vaultP2pBadge,
       receivedLinkHero, receivedTextContainer, receivedImagesContainer, receivedFilesContainer, bulkBar]
        .forEach(el => { if (el) el.classList.add('hidden'); });
      const e2eePrompt = document.getElementById('vault-e2ee-unlock');
      if (e2eePrompt) e2eePrompt.classList.add('hidden');
    } else {
      document.documentElement.removeAttribute('data-loading-drop');
      if (skeleton) skeleton.classList.add('hidden');
      if (statusText) statusText.textContent = 'Ready';
    }
  }

  // --- RETRIEVE DROP & ZERO-KNOWLEDGE DECRYPTION ---
  async function fetchDropByPin(pin) {
    // Check if this PIN belongs to a locally stored Zero-DB drop in Vault History
    const historyItem = getVaultHistory().find(h => h.code === pin && h.isZeroDb && h.zdropB64 && h.e2eeKeyB64);
    if (historyItem) {
      document.documentElement.removeAttribute('data-loading-drop');
      clearPinInputs();
      loadZeroDbDrop(historyItem.zdropB64, historyItem.e2eeKeyB64, pin);
      return;
    }

    setCardBusy(true);
    setButtonLoading(btnFetchDrop, true, 'Loading...');

    // Show instant vault loading skeleton immediately (zero flash)
    setVaultLoadingState(true, pin);
    showView('vault');

    try {
      let ok = false;
      let data = null;

      // Consume <head> prefetched request if matching PIN (eliminates JS/API waterfall)
      if (window.__prefetchedDrop && window.__prefetchedDrop.pin === pin) {
        const prefetched = window.__prefetchedDrop;
        window.__prefetchedDrop = null;
        const result = await prefetched.promise;
        if (result && result.error) throw result.error;
        ok = Boolean(result && result.ok);
        data = (result && result.data) || {};
      } else {
        const res = await fetch(getApiUrl(`/api/drop/${pin}`));
        ok = res.ok;
        data = await res.json();
      }

      if (!ok || !data || !data.success) {
        throw new Error((data && data.error) || 'Drop not found or expired');
      }

      playChime('success');
      clearPinInputs();

      if (data.downloadToken) {
        data.drop.downloadToken = data.downloadToken;
      }

      // Check for E2EE key in URL hash or prompt
      let e2eeKey = null;
      if (data.drop.text) {
        data.drop.rawEncryptedText = data.drop.text;
      }
      if (data.drop.isEncrypted) {
        const hashKey = window.location.hash.match(/key=([A-Za-z0-9_-]+)/);
        const keyB64 = currentE2EEKeyB64 || (hashKey ? hashKey[1] : null);
        if (keyB64) {
          try {
            e2eeKey = await CryptoEngine.importKeyB64(keyB64);
          } catch (_) {}
        }
      }

      // Decrypt text if E2EE
      if (data.drop.isEncrypted && data.drop.text && e2eeKey) {
        try {
          data.drop.text = await CryptoEngine.decryptText(data.drop.text, e2eeKey);
        } catch (e) {}
      }

      // Add to Vault History
      addDropToVaultHistory({
        code: data.drop.code,
        createdAt: data.drop.createdAt || Date.now(),
        expiresAt: data.drop.expiresAt,
        ttlSeconds: data.drop.ttlSeconds,
        burnAfterRead: data.drop.burnAfterRead,
        isEncrypted: data.drop.isEncrypted,
        direction: 'received',
        title: (data.drop.text && (!data.drop.isEncrypted || e2eeKey)) ? data.drop.text.slice(0, 40) : `${data.drop.files?.length || 0} file(s)`,
        fileCount: data.drop.files?.length || 0,
        status: data.drop.burnAfterRead ? 'burned' : 'active'
      });

      setVaultLoadingState(false);
      renderVaultScreen(data.drop, e2eeKey);
      showView('vault');
      LiquidDropStage.playReceiveSplashAndRelease(viewVault);
      showToast(data.drop.isEncrypted && !e2eeKey
        ? `Drop #${data.drop.code} loaded — paste decryption key to unlock`
        : `Drop #${data.drop.code} decrypted!`);

      // Defer WebRTC signaling slightly so it never contends with initial media/file loads
      const dropCodeForRtc = data.drop.code;
      setTimeout(() => {
        if (currentView === 'vault') initWebRTCReceiver(dropCodeForRtc);
      }, 350);

    } catch (err) {
      setVaultLoadingState(false);
      switchTab('receive');
      const pinGroup = document.querySelector('.pin-input-group');
      if (pinGroup) {
        pinGroup.classList.add('pin-error');
        triggerShake(pinGroup);
        clearTimeout(pinGroup._errTimer);
        pinGroup._errTimer = setTimeout(() => pinGroup.classList.remove('pin-error'), 600);
      }
      showToast(err.message || 'Failed to retrieve drop');
    } finally {
      setCardBusy(false);
      setButtonLoading(btnFetchDrop, false, 'Retrieve Drop');
    }
  }

  // --- SHARE SCREEN RENDERING ---
  function renderShareScreen(data) {
    const codeStr = String(data.code || '----');
    sharePinCode.innerHTML = codeStr.split('').map((ch, idx) =>
      `<span class="pin-char" style="--char-i:${idx}">${escapeHtml(ch)}</span>`
    ).join('');
    replayClass(viewShare, 'just-created', 950);
    shareDirectUrl.value = data.directUrl;

    if (data.burnAfterRead) {
      shareBurnBadge.classList.remove('hidden');
    } else {
      shareBurnBadge.classList.add('hidden');
    }

    if (data.isEncrypted) {
      shareE2eeBadge.classList.remove('hidden');
    } else {
      shareE2eeBadge.classList.add('hidden');
    }

    if (data.isZeroDb) {
      if (shareZeroDbBadge) shareZeroDbBadge.classList.remove('hidden');
    } else {
      if (shareZeroDbBadge) shareZeroDbBadge.classList.add('hidden');
    }

    // --- CREATOR DROP PAYLOAD OVERVIEW ---
    const displayText = data.rawText || data.text || '';
    const files = data.files || [];
    const hasText = Boolean(displayText && displayText.trim());
    const hasFiles = Boolean(files && files.length > 0);

    if (shareDropInfo) {
      if (!hasText && !hasFiles) {
        shareDropInfo.classList.add('hidden');
      } else {
        shareDropInfo.classList.remove('hidden');

        // 1. Text & Web Link Preview
        if (hasText) {
          const urls = extractUrls(displayText);
          if (urls.length > 0) {
            shareLinkBox.classList.remove('hidden');
            try {
              const parsed = new URL(urls[0]);
              shareLinkDomain.textContent = parsed.hostname;
            } catch (e) {
              shareLinkDomain.textContent = urls[0].slice(0, 30);
            }
            shareLinkUrl.textContent = urls[0];
            shareLinkOpenBtn.href = urls[0];

            sharePayloadBadge.className = 'payload-badge';
            shareBadgeIcon.innerHTML = renderFileSvg('link', false, 14);
            shareBadgeText.textContent = 'Web Link';
            sharePayloadStat.textContent = urls.length > 1 ? `${urls.length} URLs` : '1 URL';
          } else {
            shareLinkBox.classList.add('hidden');
          }

          const isPureUrl = urls.length === 1 && displayText.trim() === urls[0];
          if (!isPureUrl) {
            shareTextBox.classList.remove('hidden');
            shareTextSnippet.textContent = displayText;

            if (urls.length === 0) {
              const isCode = /[{};<>()=\[\]]|\b(function|const|let|var|import|class|return|def|SELECT|FROM)\b/.test(displayText);
              if (isCode) {
                sharePayloadBadge.className = 'payload-badge code';
                shareBadgeIcon.innerHTML = renderFileSvg('code', false, 14);
                shareBadgeText.textContent = 'Code Snippet';
              } else {
                sharePayloadBadge.className = 'payload-badge note';
                shareBadgeIcon.innerHTML = renderFileSvg('file', false, 14);
                shareBadgeText.textContent = 'Text Note';
              }
              sharePayloadStat.textContent = `${displayText.length} chars`;
            }
          } else {
            shareTextBox.classList.add('hidden');
          }
        } else {
          shareLinkBox.classList.add('hidden');
          shareTextBox.classList.add('hidden');
        }

        // 2. Attached Files Breakdown
        if (hasFiles) {
          shareFilesBox.classList.remove('hidden');
          const totalBytes = files.reduce((acc, f) => acc + (f.size || 0), 0);

          if (!hasText) {
            sharePayloadBadge.className = 'payload-badge files';
            shareBadgeIcon.innerHTML = renderFileSvg('zip', false, 14);
            shareBadgeText.textContent = `${files.length} File${files.length > 1 ? 's' : ''}`;
            sharePayloadStat.textContent = formatBytes(totalBytes);
          } else {
            sharePayloadStat.textContent = `${files.length} file${files.length > 1 ? 's' : ''} · ${formatBytes(totalBytes)}`;
          }

          shareFilesChips.innerHTML = files.map((file, idx) => {
            const fileName = file.name || 'file';
            const ext = fileName.includes('.') ? fileName.split('.').pop().toLowerCase() : '';
            const mimeType = file.type || '';
            const isDir = Boolean(file.path && file.path.includes('/'));
            const fileSvg = renderFileSvg(ext || mimeType, isDir, 14);

            return `
              <div class="share-file-chip clickable-chip" data-file-idx="${idx}" style="cursor:pointer;" title="Click to inspect: ${escapeHtml(fileName)}">
                <span class="chip-icon">${fileSvg}</span>
                <span class="chip-name">${escapeHtml(fileName)}</span>
                <span class="chip-size">${formatBytes(file.size || 0)}</span>
                <span class="chip-inspect-hint" style="display:inline-flex;align-items:center;opacity:0.75;margin-left:2px;">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
                </span>
              </div>
            `;
          }).join('');

          shareFilesChips.querySelectorAll('.share-file-chip').forEach(chip => {
            chip.onclick = () => {
              const idx = parseInt(chip.getAttribute('data-file-idx'), 10);
              const file = files[idx];
              if (file) {
                const localStaged = stagedFiles.find(sf => sf.name === file.name && sf.size === file.size);
                const fileToInspect = localStaged ? (localStaged.fileHandle || localStaged) : file;
                openFileInspector(fileToInspect, data.code, data.isEncrypted ? currentE2EEKey : null);
              }
            };
          });
        } else {
          shareFilesBox.classList.add('hidden');
          shareFilesChips.innerHTML = '';
        }
      }
    }

    // Generate Vector SVG QR Code (lazy-loaded on demand; supports Direct Link QR for pure single URLs)
    const qrWrapper = shareQrcodeCanvas ? shareQrcodeCanvas.closest('.share-qr-wrapper') : null;
    const qrHintEl = document.getElementById('share-qr-hint');
    const btnToggleShareQr = document.getElementById('btn-toggle-share-qr-mode');
    const pureUrl = data.pureSingleUrl || extractPureSingleUrl(displayText, files);
    let useDirectQr = Boolean(pureUrl && data.directLinkQr);

    function renderShareQrTarget(targetUrl) {
      if (!shareQrcodeCanvas) return;
      shareQrcodeCanvas.dataset.qrTarget = targetUrl;
      shareQrcodeCanvas.innerHTML = '';
      ensureQrCodeLib().then(() => {
        try {
          if (typeof window.qrcode === 'function') {
            const qr = window.qrcode(0, 'M');
            qr.addData(targetUrl);
            qr.make();
            shareQrcodeCanvas.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
          } else if (typeof window.QRCode === 'function') {
            new window.QRCode(shareQrcodeCanvas, {
              text: targetUrl,
              width: 140,
              height: 140,
              colorDark: '#000000',
              colorLight: '#ffffff',
              correctLevel: (window.QRCode.CorrectLevel && window.QRCode.CorrectLevel.M) || 0
            });
          }
        } catch (err) {
          console.error('Failed to generate vector SVG QR code:', err);
          try {
            if (typeof window.qrcode === 'function') {
              const qr = window.qrcode(0, 'M');
              qr.addData(targetUrl);
              qr.make();
              shareQrcodeCanvas.innerHTML = qr.createImgTag(4, 8);
            }
          } catch (imgErr) {
            console.error('Failed to generate fallback IMG QR code:', imgErr);
          }
        }
      }).catch((err) => {
        console.error('Failed to load QR library:', err);
      });
    }

    function applyShareQrMode() {
      const targetUrl = (useDirectQr && pureUrl) ? pureUrl : data.directUrl;
      renderShareQrTarget(targetUrl);
      if (qrWrapper) qrWrapper.classList.toggle('is-direct-qr', Boolean(useDirectQr && pureUrl));
      if (qrHintEl) {
        if (useDirectQr && pureUrl) {
          try {
            qrHintEl.textContent = `Scans directly to ${new URL(pureUrl).hostname}`;
          } catch (_) {
            qrHintEl.textContent = 'Scans directly to link';
          }
        } else {
          qrHintEl.textContent = 'Scan to open on another device';
        }
      }
      if (btnToggleShareQr) {
        if (pureUrl) {
          btnToggleShareQr.classList.remove('hidden');
          btnToggleShareQr.textContent = useDirectQr ? 'Direct QR: On' : 'Direct QR: Off';
          btnToggleShareQr.className = useDirectQr ? 'composer-mini-btn accent' : 'composer-mini-btn';
        } else {
          btnToggleShareQr.classList.add('hidden');
        }
      }
    }

    if (btnToggleShareQr) {
      btnToggleShareQr.onclick = () => {
        if (!pureUrl) return;
        useDirectQr = !useDirectQr;
        data.directLinkQr = useDirectQr;
        if (activeDropData && activeDropData.code === data.code) {
          activeDropData.directLinkQr = useDirectQr;
          try { localStorage.setItem(SENDER_STORAGE_KEY, JSON.stringify(activeDropData)); } catch (_) {}
        }
        applyShareQrMode();
        showToast(useDirectQr ? 'QR now opens the link directly' : 'QR now opens the Drop page');
      };
    }

    applyShareQrMode();

    // Start Countdown
    startCountdown(data.expiresAt, shareTimeLeft, () => {
      shareStatusText.textContent = 'Expired';
      shareStatusDot.style.background = '#ef4444';
      showToast(`Drop #${data.code} has expired`);
    });

    btnCopyPin.onclick = () => {
      copyTextSafe(data.code, `Code ${data.code} copied`);
      replayClass(btnCopyPin, 'just-copied', 650);
      const hint = document.getElementById('pin-copy-hint');
      if (hint) {
        hint.textContent = 'Copied!';
        clearTimeout(btnCopyPin._hintTimer);
        btnCopyPin._hintTimer = setTimeout(() => { hint.textContent = 'Tap to copy'; }, 1400);
      }
    };

    btnCopyUrl.onclick = () => {
      copyTextSafe(data.directUrl, 'Direct link copied');
      flashButtonLabel(btnCopyUrl, 'Copied!');
    };

    const btnSaveQr = document.getElementById('btn-save-qr');
    if (btnSaveQr) {
      btnSaveQr.onclick = () => {
        const svgEl = shareQrcodeCanvas ? shareQrcodeCanvas.querySelector('svg') : null;
        if (!svgEl) {
          showToast('QR code unavailable to save');
          return;
        }
        try {
          const serializer = new XMLSerializer();
          const svgStr = serializer.serializeToString(svgEl);
          const img = new Image();
          const svgBlob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
          const url = URL.createObjectURL(svgBlob);
          img.onload = () => {
            const canvas = document.createElement('canvas');
            const size = 640;
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, size, size);
            ctx.drawImage(img, 40, 40, size - 80, size - 80);
            URL.revokeObjectURL(url);
            canvas.toBlob((blob) => {
              if (blob) downloadBlob(blob, `drop-qr-${data.code}.png`);
            }, 'image/png');
          };
          img.onerror = () => {
            URL.revokeObjectURL(url);
            showToast('Could not export QR image', 'error');
          };
          img.src = url;
        } catch (_) {
          showToast('Could not export QR image', 'error');
        }
      };
    }

    if (btnViewVaultSender) {
      btnViewVaultSender.onclick = () => {
        renderVaultScreen({
          code: data.code,
          text: data.rawText || data.text,
          files: data.files || [],
          burnAfterRead: data.burnAfterRead,
          isEncrypted: data.isEncrypted,
          isZeroDb: data.isZeroDb,
          expiresAt: data.expiresAt,
          ttlSeconds: data.ttlSeconds
        }, currentE2EEKey);
        showView('vault');
      };
    }

    btnCancelDrop.onclick = async () => {
      const ok = await confirmDialog({
        title: `Delete drop #${data.code}?`,
        message: data.isZeroDb
          ? 'This clears the active link from this device.'
          : 'This immediately revokes the drop and purges its stored data from the server.',
        confirmLabel: 'Delete Drop',
        danger: true
      });
      if (!ok) return;
      if (!data.isZeroDb) {
        try {
          const uploadToken = data.uploadToken || (activeDropData && activeDropData.uploadToken);
          await fetch(getApiUrl(`/api/drop/${data.code}`), {
            method: 'DELETE',
            headers: uploadToken ? { 'X-Upload-Token': uploadToken } : {}
          });
        } catch (e) {}
      }
      localStorage.removeItem(SENDER_STORAGE_KEY);
      activeDropData = null;
      updateVaultHistoryStatus(data.code, 'burned');
      showToast(`Drop #${data.code} deleted`);
      switchTab('send');
    };

    btnNewSend.onclick = () => {
      isExplicitNewSend = true;
      stagedFiles = [];
      inputText.value = '';
      renderStagedChips();
      detectLiveInput();
      showView('send');
    };
  }

  // --- VAULT SCREEN RENDERING ---
  function renderVaultScreen(drop, e2eeKey) {
    const gen = ++vaultRenderGeneration;
    vaultBlobCache.clear();
    vaultInflightFetches.clear();
    setVaultLoadingState(false);
    replayClass(viewVault, 'just-loaded', 900);

    while (activeVaultObjectUrls.length > 0) {
      const oldUrl = activeVaultObjectUrls.pop();
      try { URL.revokeObjectURL(oldUrl); } catch (_) {}
    }

    if (drop.burnAfterRead) {
      receiveBurnNotice.classList.remove('hidden');
    } else {
      receiveBurnNotice.classList.add('hidden');
    }

    if (drop.isEncrypted) {
      vaultE2eeBadge.classList.remove('hidden');
    } else {
      vaultE2eeBadge.classList.add('hidden');
    }

    if (drop.isZeroDb) {
      vaultZeroDbBadge.classList.remove('hidden');
    } else {
      vaultZeroDbBadge.classList.add('hidden');
    }

    const e2eePrompt = document.getElementById('vault-e2ee-unlock');
    const e2eeInput = document.getElementById('input-vault-e2ee-key');
    const e2eeUnlockBtn = document.getElementById('btn-vault-unlock-e2ee');
    if (e2eePrompt) {
      if (drop.isEncrypted && !e2eeKey) {
        e2eePrompt.classList.remove('hidden');
        if (e2eeUnlockBtn) {
          e2eeUnlockBtn.onclick = async () => {
            const rawVal = (e2eeInput?.value || '').trim();
            const match = rawVal.match(/key=([A-Za-z0-9_-]+)/);
            const cleaned = match ? match[1] : rawVal.replace(/^#/, '');
            if (!cleaned) {
              showToast('Paste a valid decryption key');
              return;
            }
            try {
              const unlockedKey = await CryptoEngine.importKeyB64(cleaned);
              const encSource = drop.rawEncryptedText || drop.text;
              if (encSource) {
                drop.text = await CryptoEngine.decryptText(encSource, unlockedKey);
              }
              currentE2EEKey = unlockedKey;
              currentE2EEKeyB64 = cleaned;
              renderVaultScreen(drop, unlockedKey);
              showToast(`Drop #${drop.code} decrypted!`);
            } catch (_) {
              showToast('Invalid decryption key');
            }
          };
        }
      } else {
        e2eePrompt.classList.add('hidden');
      }
    }

    // Text & Links
    if (drop.text) {
      receivedTextContainer.classList.remove('hidden');
      receivedTextContainer.classList.add('vault-stagger-in');
      receivedTextContainer.style.setProperty('--stagger-idx', 0);
      receivedTextContent.textContent = drop.text;
      const urls = extractUrls(drop.text);
      if (urls.length > 0) {
        btnOpenReceivedLink.classList.remove('hidden');
        btnOpenReceivedLink.href = urls[0];
        receivedTextBadge.classList.remove('hidden');
      } else {
        btnOpenReceivedLink.classList.add('hidden');
        receivedTextBadge.classList.add('hidden');
      }

      btnCopyReceivedText.onclick = () => {
        navigator.clipboard.writeText(drop.text);
        playChime('copy');
        showToast('Text copied to clipboard!');
      };
    } else {
      receivedTextContainer.classList.add('hidden');
    }

    // Photos & Videos (Media Showcase)
    const files = drop.files || [];
    const mediaFiles = files.filter(f => {
      const name = (f.name || '').toLowerCase();
      const type = (f.type || '').toLowerCase();
      return type.startsWith('image/') || type.startsWith('video/') ||
        ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v'].some(ext => name.endsWith('.' + ext));
    });
    const nonMediaFiles = files.filter(f => !mediaFiles.includes(f));

    // Media Gallery (Photos + Videos) — synchronous DOM append + direct streaming + bounded decryption
    const dlToken = drop.downloadToken || null;
    const isLockedEncrypted = Boolean(drop.isEncrypted && !e2eeKey);

    // Unified Top-Level Bulk Download Bar (ALL dropped files: images, videos, docs, folders, mixed)
    const bulkBar = document.getElementById('vault-bulk-download-bar');
    const bulkTitle = document.getElementById('vault-bulk-title');
    const bulkMeta = document.getElementById('vault-bulk-meta');
    const btnDownloadAllSeparate = document.getElementById('btn-download-all-separate');
    const bulkProgress = document.getElementById('vault-bulk-progress');
    const bulkProgressBar = document.getElementById('vault-bulk-progress-bar');
    const bulkProgressText = document.getElementById('vault-bulk-progress-text');

    if (bulkBar) {
      if (files.length >= 2) {
        bulkBar.classList.remove('hidden');
        bulkBar.classList.add('vault-stagger-in');
        bulkBar.style.setProperty('--stagger-idx', 1);
        const totalBytes = files.reduce((acc, f) => acc + (f.size || 0), 0);
        if (bulkTitle) bulkTitle.textContent = `${files.length} files ready`;
        if (bulkMeta) {
          bulkMeta.textContent = isLockedEncrypted
            ? `${formatBytes(totalBytes)} · Unlock key required`
            : `${formatBytes(totalBytes)} total`;
        }
        if (bulkProgress) bulkProgress.classList.add('hidden');
        if (bulkProgressBar) bulkProgressBar.style.width = '0%';

        const setBulkBusy = (busy) => {
          if (btnDownloadAllZip) btnDownloadAllZip.disabled = busy || isLockedEncrypted;
          if (btnDownloadAllSeparate) btnDownloadAllSeparate.disabled = busy || isLockedEncrypted;
        };
        setBulkBusy(false);

        if (!isLockedEncrypted) {
          // Softly prefetch JSZip during idle so clicking Download All (.zip) is instantaneous
          const prefetchZip = () => { ensureJsZipLib().catch(() => {}); };
          if (typeof window.requestIdleCallback === 'function') {
            window.requestIdleCallback(prefetchZip, { timeout: 1500 });
          } else {
            setTimeout(prefetchZip, 800);
          }
        }

        if (btnDownloadAllZip) {
          btnDownloadAllZip.onclick = async () => {
            if (isLockedEncrypted) return;
            setBulkBusy(true);
            if (bulkProgress) bulkProgress.classList.remove('hidden');
            if (bulkProgressBar) bulkProgressBar.style.width = '4%';
            if (bulkProgressText) bulkProgressText.textContent = 'Preparing ZIP...';
            try {
              await ensureJsZipLib();
              const zip = new window.JSZip();
              const usedPaths = new Set();
              let doneCount = 0;

              await runWithConcurrency(files, 4, async (file) => {
                const blob = await resolveFileBlobCached(file, drop.code, e2eeKey, dlToken);
                const zipPath = uniqueZipPath(usedPaths, file.path || file.name);
                zip.file(zipPath, blob);
                doneCount++;
                const pct = Math.round((doneCount / files.length) * 75);
                if (bulkProgressBar) bulkProgressBar.style.width = `${pct}%`;
                if (bulkProgressText) bulkProgressText.textContent = `Downloading ${doneCount}/${files.length}...`;
              });

              if (bulkProgressText) bulkProgressText.textContent = 'Packing archive...';
              const zipBlob = await zip.generateAsync(
                { type: 'blob', compression: 'STORE' },
                (meta) => {
                  const pct = 75 + Math.round((meta.percent || 0) * 0.25);
                  if (bulkProgressBar) bulkProgressBar.style.width = `${pct}%`;
                }
              );
              await downloadBlob(zipBlob, `drop-${drop.code}-files.zip`);
              showToast(`Downloaded ${files.length} files as ZIP!`);
            } catch (err) {
              console.error('ZIP bundle error:', err);
              showToast('Failed to bundle ZIP', 'error');
            } finally {
              if (bulkProgress) bulkProgress.classList.add('hidden');
              if (bulkProgressBar) bulkProgressBar.style.width = '0%';
              setBulkBusy(false);
            }
          };
        }

        if (btnDownloadAllSeparate) {
          btnDownloadAllSeparate.onclick = async () => {
            if (isLockedEncrypted) return;
            setBulkBusy(true);
            if (bulkProgress) bulkProgress.classList.remove('hidden');
            if (bulkProgressBar) bulkProgressBar.style.width = '0%';
            let succeeded = 0;
            let failed = 0;
            try {
              for (let i = 0; i < files.length; i++) {
                const file = files[i];
                const pct = Math.round((i / files.length) * 100);
                if (bulkProgressBar) bulkProgressBar.style.width = `${pct}%`;
                if (bulkProgressText) bulkProgressText.textContent = `Saving ${i + 1}/${files.length}: ${file.name}`;

                try {
                  const isRemoteRaw = !drop.isEncrypted && file.compressed !== 'gzip' &&
                    file.inlineDataBase64 === undefined && file.dataBase64 === undefined &&
                    !(file instanceof File || file instanceof Blob) &&
                    !(file.fileHandle instanceof File || file.fileHandle instanceof Blob);
                  const cacheKey = getVaultBlobCacheKey(file, drop.code, e2eeKey);

                  if (isRemoteRaw && !vaultBlobCache.has(cacheKey) && (file.size || 0) > 15 * 1024 * 1024) {
                    const dlUrl = getApiUrl(`/api/file/${drop.code}/${file.id}?download=true${dlToken ? `&dt=${encodeURIComponent(dlToken)}` : ''}`);
                    await triggerDirectDownload(dlUrl, file.name);
                  } else {
                    const blob = await resolveFileBlobCached(file, drop.code, e2eeKey, dlToken);
                    await downloadBlob(blob, file.name);
                  }
                  succeeded++;
                } catch (fileErr) {
                  console.error('Individual save error:', file.name, fileErr);
                  failed++;
                }

                if (!IS_NATIVE && i < files.length - 1) {
                  await new Promise((r) => setTimeout(r, 250));
                }
              }

              if (bulkProgressBar) bulkProgressBar.style.width = '100%';
              if (failed === 0) {
                showToast(`Saved all ${succeeded} files!`);
              } else {
                showToast(`Saved ${succeeded} files (${failed} failed)`, 'warning');
              }
            } finally {
              if (bulkProgress) bulkProgress.classList.add('hidden');
              if (bulkProgressBar) bulkProgressBar.style.width = '0%';
              setBulkBusy(false);
            }
          };
        }
      } else {
        bulkBar.classList.add('hidden');
      }
    }

    if (mediaFiles.length > 0) {
      receivedImagesContainer.classList.remove('hidden');
      imagesCount.textContent = mediaFiles.length;
      receivedImagesGrid.innerHTML = '';

      const fragment = document.createDocumentFragment();
      const asyncDecryptQueue = [];

      mediaFiles.forEach((media, mediaIdx) => {
        const name = (media.name || '').toLowerCase();
        const type = (media.type || '').toLowerCase();
        const isVideo = type.startsWith('video/') || ['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v'].some(ext => name.endsWith('.' + ext));
        const fileUrl = getApiUrl(`/api/file/${drop.code}/${media.id}${dlToken ? `?dt=${encodeURIComponent(dlToken)}` : ''}`);
        const hasLocalOrInline = media instanceof File || media instanceof Blob ||
          media.fileHandle instanceof File || media.fileHandle instanceof Blob ||
          media.inlineDataBase64 !== undefined || media.dataBase64 !== undefined;
        const canStreamDirect = !drop.isEncrypted && media.compressed !== 'gzip' && !hasLocalOrInline && Boolean(drop.code && media.id);

        const item = document.createElement('div');
        item.className = (isVideo ? 'gallery-item video-gallery-item' : 'gallery-item') + ' vault-stagger-in';
        item.style.setProperty('--stagger-idx', Math.min(mediaIdx + 2, 8));
        item.title = isVideo ? 'Click to play / inspect video' : 'Click to inspect in full-screen lightbox';

        const wrap = document.createElement('div');
        wrap.className = 'gallery-img-wrap';

        if (isLockedEncrypted) {
          const lockedEl = document.createElement('div');
          lockedEl.className = 'gallery-locked-placeholder';
          lockedEl.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg><span>Locked</span>`;
          wrap.appendChild(lockedEl);
        } else if (isVideo) {
          const playOverlay = document.createElement('div');
          playOverlay.className = 'video-play-overlay';
          playOverlay.innerHTML = `
            <div class="video-play-btn-circle">
              <svg width="16" height="16" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
            </div>
          `;

          const badgeOverlay = document.createElement('div');
          badgeOverlay.className = 'video-badge-overlay';
          const extMatch = (media.name || '').match(/\.([a-zA-Z0-9]+)$/);
          const ext = extMatch ? extMatch[1].toUpperCase() : 'VIDEO';
          badgeOverlay.innerHTML = `<span style="display:inline-flex;align-items:center;">${renderFileSvg('video', false, 12)}</span><span>${ext}</span>`;

          const isLargeEncryptedVideo = !canStreamDirect && !hasLocalOrInline && (media.size || 0) > 12 * 1024 * 1024;
          if (isLargeEncryptedVideo) {
            const poster = document.createElement('div');
            poster.className = 'gallery-video-poster';
            poster.innerHTML = `<span>${formatBytes(media.size || 0)}</span>`;
            wrap.appendChild(poster);
          } else {
            const videoEl = document.createElement('video');
            videoEl.className = 'gallery-video-thumb';
            videoEl.muted = true;
            videoEl.playsInline = true;
            videoEl.preload = 'metadata';
            wrap.classList.add('is-loading');

            const clearLoading = () => wrap.classList.remove('is-loading');
            videoEl.onloadedmetadata = clearLoading;
            videoEl.onloadeddata = clearLoading;
            videoEl.onerror = clearLoading;

            wrap.appendChild(videoEl);

            if (canStreamDirect) {
              videoEl.src = fileUrl;
            } else {
              asyncDecryptQueue.push({ media, el: videoEl, wrap, isVideo: true, fileUrl });
            }
          }

          wrap.appendChild(playOverlay);
          wrap.appendChild(badgeOverlay);
        } else {
          const imgEl = document.createElement('img');
          imgEl.className = 'gallery-img';
          imgEl.alt = media.name;
          imgEl.loading = 'lazy';
          imgEl.decoding = 'async';
          wrap.classList.add('is-loading');

          imgEl.onload = () => {
            wrap.classList.remove('is-loading');
            imgEl.classList.add('loaded');
          };
          imgEl.onerror = () => {
            wrap.classList.remove('is-loading');
            imgEl.classList.add('loaded');
          };

          const hoverBadge = document.createElement('div');
          hoverBadge.className = 'gallery-hover-badge';
          hoverBadge.innerHTML = `<span class="badge-icon" style="display:inline-flex;align-items:center;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg></span><span>Inspect</span>`;

          wrap.appendChild(imgEl);
          wrap.appendChild(hoverBadge);

          if (canStreamDirect) {
            imgEl.src = fileUrl;
          } else {
            asyncDecryptQueue.push({ media, el: imgEl, wrap, isVideo: false, fileUrl });
          }
        }

        const footer = document.createElement('div');
        footer.className = 'gallery-item-footer';
        footer.innerHTML = `
          <span class="gallery-item-name" title="${escapeHtml(media.name)}">${escapeHtml(media.name)}</span>
          <div class="gallery-item-actions">
            <button type="button" class="btn-gallery-action btn-inspect-action" title="${isVideo ? 'Play video' : 'Inspect image'}">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
              <span>${isVideo ? 'Play' : 'Inspect'}</span>
            </button>
            <button type="button" class="btn-gallery-action btn-save-action" title="Save file"${isLockedEncrypted ? ' disabled' : ''}>
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
              <span>Save</span>
            </button>
          </div>
        `;

        item.onclick = (e) => {
          if (!e.target.closest('.btn-save-action')) {
            if (isLockedEncrypted) {
              showToast('Paste the decryption key first');
              return;
            }
            openFileInspector(media, drop.code, e2eeKey, dlToken);
          }
        };

        footer.querySelector('.btn-save-action').onclick = async (e) => {
          e.stopPropagation();
          if (isLockedEncrypted) return;
          const btn = e.currentTarget;
          btn.disabled = true;
          try {
            const blob = await resolveFileBlobCached(media, drop.code, e2eeKey, dlToken);
            await downloadBlob(blob, media.name);
          } catch (err) {
            showToast('Download failed');
          } finally {
            btn.disabled = false;
          }
        };

        item.appendChild(wrap);
        item.appendChild(footer);
        fragment.appendChild(item);
      });

      // Append ALL cards synchronously so layout renders immediately with zero blank-grid lag
      receivedImagesGrid.appendChild(fragment);

      // Hydrate encrypted / compressed / inlined media with bounded concurrency (4)
      if (asyncDecryptQueue.length > 0) {
        runWithConcurrency(asyncDecryptQueue, 4, async ({ media, el, wrap, isVideo, fileUrl }) => {
          if (gen !== vaultRenderGeneration) return;
          try {
            const blob = await resolveFileBlobCached(media, drop.code, e2eeKey, dlToken);
            if (gen !== vaultRenderGeneration) return;
            const blobUrl = URL.createObjectURL(blob);
            activeVaultObjectUrls.push(blobUrl);
            el.src = blobUrl;
            if (!isVideo) el.classList.add('loaded');
            wrap.classList.remove('is-loading');
          } catch (e) {
            if (gen !== vaultRenderGeneration) return;
            wrap.classList.remove('is-loading');
            if (!isVideo) el.classList.add('loaded');
            if (!drop.isEncrypted && fileUrl) {
              el.src = fileUrl;
            }
          }
        });
      }
    } else {
      receivedImagesContainer.classList.add('hidden');
    }

    // Files & Documents List (Preserves Directory Structure + Instant Inspection)
    if (nonMediaFiles.length > 0) {
      receivedFilesContainer.classList.remove('hidden');
      filesCount.textContent = nonMediaFiles.length;
      receivedFilesList.innerHTML = '';

      const filesFragment = document.createDocumentFragment();
      nonMediaFiles.forEach((file, fileIdx) => {
        const row = document.createElement('div');
        row.className = 'file-row vault-stagger-in';
        row.style.setProperty('--stagger-idx', Math.min(fileIdx + 2, 8));
        const isDir = Boolean(file.path && file.path.includes('/'));

        const fname = (file.name || '').toLowerCase();
        const fileSvg = renderFileSvg(fname, isDir, 16);

        row.innerHTML = `
          <div class="file-row-left" style="cursor:pointer;" title="Click to inspect preview">
            <span class="file-icon" style="display:inline-flex;align-items:center;">${fileSvg}</span>
            <div class="file-info">
              <span class="file-name" title="${escapeHtml(file.path || file.name)}">${escapeHtml(file.name)}</span>
              <span class="file-meta">${isDir ? escapeHtml(file.path) + ' • ' : ''}${formatBytes(file.size)}</span>
            </div>
          </div>
          <div class="file-row-actions">
            <button type="button" class="btn-ghost sm btn-inspect-file" title="Inspect / preview without downloading" style="display:inline-flex;align-items:center;gap:4px;">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
              <span>Inspect</span>
            </button>
            <button type="button" class="btn-secondary sm btn-download-file"${isLockedEncrypted ? ' disabled' : ''}>Download</button>
          </div>
        `;

        row.querySelector('.file-row-left').onclick = () => {
          if (isLockedEncrypted) {
            showToast('Paste the decryption key first');
            return;
          }
          openFileInspector(file, drop.code, e2eeKey, dlToken);
        };

        row.querySelector('.btn-inspect-file').onclick = () => {
          if (isLockedEncrypted) {
            showToast('Paste the decryption key first');
            return;
          }
          openFileInspector(file, drop.code, e2eeKey, dlToken);
        };

        row.querySelector('.btn-download-file').onclick = async (e) => {
          if (isLockedEncrypted) return;
          const btn = e.currentTarget;
          btn.disabled = true;
          btn.textContent = 'Saving...';
          try {
            const blob = await resolveFileBlobCached(file, drop.code, e2eeKey, dlToken);
            await downloadBlob(blob, file.name);
          } catch (err) {
            showToast('Download failed');
          } finally {
            btn.disabled = false;
            btn.textContent = 'Download';
          }
        };

        filesFragment.appendChild(row);
      });
      receivedFilesList.appendChild(filesFragment);
    } else {
      receivedFilesContainer.classList.add('hidden');
    }

    // Start Countdown on Receiver Vault
    if (receiveExpiryText) {
      startCountdown(drop.expiresAt, receiveExpiryText, () => {
        receiveExpiryText.textContent = 'Expired';
        receiveExpiryText.style.color = '#ef4444';
        showToast(`Drop #${drop.code} has expired`);
      });
    }

    // Delete Drop From Server button: ONLY visible and usable by the Drop Creator (Sender)
    const btnDeleteVault = document.getElementById('btn-delete-vault-drop');
    const isSender = isSenderOfDrop(drop.code);

    if (btnDeleteVault) {
      if (drop.isZeroDb) {
        btnDeleteVault.classList.remove('hidden');
        btnDeleteVault.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg> Clear From Vault';
        btnDeleteVault.onclick = () => {
          updateVaultHistoryStatus(drop.code, 'burned');
          showToast(`Zero-DB drop #${drop.code} cleared from vault`);
          switchTab('send');
        };
      } else if (isSender) {
        btnDeleteVault.classList.remove('hidden');
        btnDeleteVault.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg> Delete From Server';
        btnDeleteVault.onclick = async () => {
          const ok = await confirmDialog({
            title: `Delete drop #${drop.code}?`,
            message: 'Permanently delete and burn this drop from the server?',
            confirmLabel: 'Delete',
            danger: true
          });
          if (!ok) return;
          btnDeleteVault.disabled = true;
          btnDeleteVault.textContent = 'Deleting...';
          try {
            const uploadToken = drop.uploadToken || (activeDropData && activeDropData.code === drop.code ? activeDropData.uploadToken : null);
            await fetch(getApiUrl(`/api/drop/${drop.code}`), {
              method: 'DELETE',
              headers: uploadToken ? { 'X-Upload-Token': uploadToken } : {}
            });
            localStorage.removeItem(SENDER_STORAGE_KEY);
            activeDropData = null;
            updateVaultHistoryStatus(drop.code, 'burned');
            showToast(`Drop #${drop.code} permanently deleted`);
            switchTab('send');
          } catch (err) {
            showToast('Failed to delete drop', 'error');
          } finally {
            btnDeleteVault.disabled = false;
            btnDeleteVault.textContent = 'Delete From Server';
          }
        };
      } else {
        btnDeleteVault.classList.add('hidden');
      }
    }

    btnReceiveAnother.onclick = () => {
      switchTab('receive');
    };
  }

  function isSenderOfDrop(code) {
    if (!code) return false;
    if (activeDropData && activeDropData.code === code) return true;
    try {
      const activeSaved = localStorage.getItem(SENDER_STORAGE_KEY);
      if (activeSaved) {
        const parsed = JSON.parse(activeSaved);
        if (parsed && parsed.code === code) return true;
      }
      const history = getVaultHistory();
      const item = history.find(h => h.code === code);
      if (item && item.direction === 'sent') return true;
    } catch (e) {}
    return false;
  }

  // --- DEDICATED VAULT HISTORY SYSTEM ---
  function setupVaultHistory() {
    if (!btnOpenHistory) return;

    btnOpenHistory.addEventListener('click', openVaultHistory);
    if (btnCloseHistory) btnCloseHistory.addEventListener('click', closeVaultHistory);
    if (historyModalOverlay) historyModalOverlay.addEventListener('click', closeVaultHistory);

    if (btnClearHistory) {
      btnClearHistory.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Clear local history?',
          message: 'This removes the local list of drops from this device without deleting active drops on the server.',
          confirmLabel: 'Clear History',
          danger: true
        });
        if (!ok) return;
        localStorage.removeItem(VAULT_HISTORY_KEY);
        renderVaultHistoryList('all');
        updateHistoryBadge();
        showToast('History cleared');
      });
    }

    historyFilterBtns.forEach(btn => {
      btn.addEventListener('click', (e) => {
        historyFilterBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const filter = btn.getAttribute('data-filter');
        renderVaultHistoryList(filter);
      });
    });
  }

  function getVaultHistory() {
    try {
      const raw = localStorage.getItem(VAULT_HISTORY_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (e) {
      return [];
    }
  }

  function addDropToVaultHistory(item) {
    const list = getVaultHistory().filter(h => h.code !== item.code);
    list.unshift(item);
    if (list.length > 50) list.pop();
    localStorage.setItem(VAULT_HISTORY_KEY, JSON.stringify(list));
    updateHistoryBadge();
  }

  function updateVaultHistoryStatus(code, status) {
    const list = getVaultHistory();
    const item = list.find(h => h.code === code);
    if (item) {
      item.status = status;
      localStorage.setItem(VAULT_HISTORY_KEY, JSON.stringify(list));
      updateHistoryBadge();
    }
  }

  function updateHistoryBadge() {
    const list = getVaultHistory();
    const activeCount = list.filter(h => h.status === 'active' && (!h.expiresAt || h.expiresAt > Date.now())).length;
    if (historyBadgeCount) {
      if (activeCount > 0) {
        historyBadgeCount.textContent = activeCount;
        historyBadgeCount.classList.remove('hidden');
      } else {
        historyBadgeCount.classList.add('hidden');
      }
    }
  }

  function openVaultHistory() {
    historyModal.classList.add('show');
    historyModal.setAttribute('aria-hidden', 'false');
    renderVaultHistoryList('all');
  }

  function closeVaultHistory() {
    historyModal.classList.remove('show');
    historyModal.setAttribute('aria-hidden', 'true');
  }

  function renderVaultHistoryList(filter = 'all') {
    const list = getVaultHistory();
    const now = Date.now();

    const filtered = list.filter(item => {
      if (filter === 'sent') return item.direction === 'sent';
      if (filter === 'received') return item.direction === 'received';
      return true;
    });

    historyList.innerHTML = '';
    if (filtered.length === 0) {
      historyEmpty.classList.remove('hidden');
      return;
    }
    historyEmpty.classList.add('hidden');

    filtered.forEach(item => {
      const card = document.createElement('div');
      card.className = 'history-card';
      const isExpired = item.expiresAt && item.expiresAt <= now;
      let statusClass = item.status || 'active';
      if (isExpired && statusClass === 'active') statusClass = 'expired';

      card.innerHTML = `
        <div class="history-card-top">
          <div class="history-pin-wrap">
            <span class="history-pin-badge">#${item.code}</span>
            <span class="history-direction-tag">${item.direction || 'drop'}</span>
          </div>
          <span class="history-status-pill ${statusClass}">${statusClass.toUpperCase()}</span>
        </div>
        <div class="history-card-content">${escapeHtml(item.title || 'Drop Payload')}</div>
        <div class="history-card-actions">
          <span>${formatTimeAgo(item.createdAt)}</span>
          ${item.direction === 'sent' && statusClass === 'active' ? `<button type="button" class="history-btn-revoke" data-code="${item.code}">Revoke</button>` : ''}
        </div>
      `;

      card.addEventListener('click', (e) => {
        if (e.target.closest('.history-btn-revoke')) return;
        closeVaultHistory();
        if (item.isZeroDb && item.zdropB64 && item.e2eeKeyB64) {
          loadZeroDbDrop(item.zdropB64, item.e2eeKeyB64, item.code);
        } else {
          fetchDropByPin(item.code);
        }
      });

      const revokeBtn = card.querySelector('.history-btn-revoke');
      if (revokeBtn) {
        revokeBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const code = revokeBtn.getAttribute('data-code');
          const ok = await confirmDialog({
            title: `Revoke drop #${code}?`,
            message: 'This immediately removes the drop so nobody else can open it.',
            confirmLabel: 'Revoke',
            danger: true
          });
          if (!ok) return;
          if (!item.isZeroDb) {
            try {
              const uploadToken = item.uploadToken || (activeDropData && activeDropData.code === code ? activeDropData.uploadToken : null);
              await fetch(getApiUrl(`/api/drop/${code}`), {
                method: 'DELETE',
                headers: uploadToken ? { 'X-Upload-Token': uploadToken } : {}
              });
            } catch (err) {}
          }
          updateVaultHistoryStatus(code, 'burned');
          renderVaultHistoryList(filter);
          showToast(`Drop #${code} revoked`);
        });
      }

      historyList.appendChild(card);
    });
  }

  // --- PICKUP WATCHER (ADAPTIVE BACKOFF + PAGE VISIBILITY SHIELD) ---
  let pickupWatcherTimeout = null;

  function stopPickupWatcher() {
    if (pickupWatcherTimeout) {
      clearTimeout(pickupWatcherTimeout);
      pickupWatcherTimeout = null;
    }
  }

  function startPickupWatcher(code) {
    stopPickupWatcher();
    let pollCount = 0;

    const poll = async () => {
      if (!activeDropData || activeDropData.code !== code) {
        stopPickupWatcher();
        return;
      }
      if (document.hidden) {
        // Paused while tab is in background; will resume on visibilitychange
        return;
      }
      pollCount++;

      try {
        const res = await fetch(getApiUrl(`/api/drop/${code}?peek=true`));
        if (res.ok) {
          const data = await res.json();
          if (data.drop && data.drop.pickedUp) {
            sharePickupBanner.classList.remove('hidden');
            shareStatusText.textContent = 'Picked up';
            shareStatusDot.style.background = '#38bdf8';
            updateVaultHistoryStatus(code, 'pickedUp');
            playChime('success');
            stopPickupWatcher();
            return;
          }
        } else if (res.status === 404 || res.status === 410) {
          shareStatusText.textContent = 'Expired or burned';
          shareStatusDot.style.background = '#94a3b8';
          try {
            const saved = JSON.parse(localStorage.getItem(SENDER_STORAGE_KEY) || 'null');
            if (saved && saved.code === code) localStorage.removeItem(SENDER_STORAGE_KEY);
          } catch (e) {}
          stopPickupWatcher();
          return;
        }
      } catch (e) {}

      // Stop polling after 10 minutes (max 100 polls)
      if (pollCount >= 100) {
        stopPickupWatcher();
        return;
      }

      // Adaptive Backoff: 2s (first 10 polls) -> 4s (next 15 polls) -> 8s (thereafter)
      // Eliminates ~75% of wasted KV reads on idle drop shares
      const delay = pollCount < 10 ? 2000 : (pollCount < 25 ? 4000 : 8000);
      pickupWatcherTimeout = setTimeout(poll, delay);
    };

    pickupWatcherTimeout = setTimeout(poll, 1500);
  }

  // --- HELPERS ---
  function detectLiveInput() {
    const val = inputText.value.trim();
    const hintEl = document.getElementById('composer-hint');
    const clearBtn = document.getElementById('btn-clear-send');
    if (!val) {
      liveInputBar.classList.add('hidden');
      if (liveStats) liveStats.classList.add('hidden');
      if (hintEl) hintEl.classList.remove('hidden');
      if (clearBtn) clearBtn.classList.add('hidden');
      updateDirectQrStripVisibility();
      return;
    }
    updateDirectQrStripVisibility();
    if (hintEl) hintEl.classList.add('hidden');
    if (clearBtn) clearBtn.classList.remove('hidden');
    liveInputBar.classList.remove('hidden');
    if (liveStats) {
      liveStats.classList.remove('hidden');
      liveStats.textContent = `${val.length} ch`;
    }

    const urls = extractUrls(val);
    if (urls.length > 0) {
      liveTagBadge.textContent = 'Link';
      try {
        liveTagDesc.textContent = new URL(urls[0]).hostname;
      } catch (e) {
        liveTagDesc.textContent = 'URL';
      }
    } else if (/[{};<>()=\[\]]|\b(function|const|let|var|import|class|return|def|SELECT|FROM)\b/.test(val)) {
      liveTagBadge.textContent = 'Code';
      liveTagDesc.textContent = `${val.split('\n').length} lines`;
    } else {
      liveTagBadge.textContent = 'Note';
      liveTagDesc.textContent = '';
    }
  }

  function detectTextType(text) {
    if (!text) return 'plain';
    const urls = extractUrls(text);
    if (urls.length > 0 && urls[0] === text.trim()) return 'url';
    return 'plain';
  }

  function extractUrls(text) {
    if (!text) return [];
    const matches = text.match(/https?:\/\/[^\s]+/g);
    return matches || [];
  }

  function startCountdown(expiresAt, element, onExpire) {
    if (!element) return;
    if (element._countdownInterval) {
      clearInterval(element._countdownInterval);
      element._countdownInterval = null;
    }

    if (!expiresAt) {
      element.textContent = '--:--';
      return;
    }

    const exp = typeof expiresAt === 'string' ? parseInt(expiresAt, 10) : expiresAt;
    const expMs = exp < 10000000000 ? exp * 1000 : exp;

    function formatTime(remainingSec) {
      if (remainingSec <= 0) return '00:00';
      if (remainingSec >= 3600) {
        const h = Math.floor(remainingSec / 3600);
        const m = Math.floor((remainingSec % 3600) / 60);
        const s = remainingSec % 60;
        return `${h}h ${m < 10 ? '0' : ''}${m}m ${s < 10 ? '0' : ''}${s}s`;
      }
      const m = Math.floor(remainingSec / 60);
      const s = remainingSec % 60;
      return `${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
    }

    function tick() {
      const now = Date.now();
      const remainingSec = Math.max(0, Math.floor((expMs - now) / 1000));
      element.textContent = formatTime(remainingSec);
      if (remainingSec <= 0) {
        clearInterval(element._countdownInterval);
        element._countdownInterval = null;
        if (typeof onExpire === 'function') onExpire();
      }
    }

    tick();
    element._countdownInterval = setInterval(tick, 1000);
  }

  function updateActiveBanner() {
    try {
      const raw = localStorage.getItem(SENDER_STORAGE_KEY);
      if (raw) {
        const drop = JSON.parse(raw);
        if (drop && drop.expiresAt > Date.now()) {
          activeBannerPin.textContent = drop.code;
          activeDropBanner.classList.remove('hidden');

          const activeBannerTime = document.getElementById('active-banner-time');
          if (activeBannerTime) {
            startCountdown(drop.expiresAt, activeBannerTime, () => {
              activeDropBanner.classList.add('hidden');
            });
          }

          btnBannerView.onclick = () => {
            activeDropData = drop;
            renderShareScreen(drop);
            showView('share');
          };

          if (btnBannerDelete) {
            btnBannerDelete.onclick = async (e) => {
              e.stopPropagation();
              const ok = await confirmDialog({
                title: `Delete drop #${drop.code}?`,
                message: 'This immediately removes the active drop.',
                confirmLabel: 'Delete',
                danger: true
              });
              if (!ok) return;
              try {
                const uploadToken = drop.uploadToken || (activeDropData && activeDropData.code === drop.code ? activeDropData.uploadToken : null);
                await fetch(getApiUrl(`/api/drop/${drop.code}`), {
                  method: 'DELETE',
                  headers: uploadToken ? { 'X-Upload-Token': uploadToken } : {}
                });
              } catch (_) {}
              localStorage.removeItem(SENDER_STORAGE_KEY);
              activeDropData = null;
              activeDropBanner.classList.add('hidden');
              updateVaultHistoryStatus(drop.code, 'burned');
              showToast(`Drop #${drop.code} deleted`);
            };
          }

          btnBannerDismiss.onclick = () => {
            activeDropBanner.classList.add('hidden');
          };
        } else {
          activeDropBanner.classList.add('hidden');
        }
      }
    } catch (e) {}
  }

  function parseZeroDbHash(str) {
    if (!str) return null;
    let hash = str;
    if (hash.includes('#')) hash = hash.split('#')[1];
    let zdrop = null;
    let key = null;
    let pin = null;

    try {
      const params = new URLSearchParams(hash);
      zdrop = params.get('zdrop');
      key = params.get('k') || params.get('key');
      pin = params.get('p') || params.get('pin');
    } catch (e) {}

    if (!zdrop) {
      const mZdrop = hash.match(/zdrop=([A-Za-z0-9_-]+)/);
      if (mZdrop) zdrop = mZdrop[1];
    }
    if (!key) {
      const mKey = hash.match(/(?:k|key)=([A-Za-z0-9_-]+)/);
      if (mKey) key = mKey[1];
    }
    if (!pin) {
      const mPin = hash.match(/(?:p|pin)=([A-Za-z0-9_-]+)/);
      if (mPin) pin = mPin[1];
    }

    if (zdrop && key) {
      return { zdrop, key, pin: pin || 'ZERO' };
    }
    return null;
  }

  async function loadZeroDbDrop(zdropB64, keyB64, pin = 'ZERO') {
    try {
      showToast('Decrypting Zero-DB Drop...');
      const e2eeKey = await CryptoEngine.importKeyB64(keyB64);
      const payload = await CryptoEngine.unpackAndDecryptZeroDb(zdropB64, e2eeKey);

      const drop = {
        code: payload.pin || pin || 'ZERO',
        text: payload.text,
        files: payload.files || [],
        createdAt: payload.createdAt || Date.now(),
        expiresAt: payload.expiresAt || (Date.now() + (payload.ttlSeconds || 600) * 1000),
        ttlSeconds: payload.ttlSeconds || 600,
        isEncrypted: true,
        isZeroDb: true,
        burnAfterRead: false,
        itemCount: (payload.text ? 1 : 0) + (payload.files ? payload.files.length : 0),
        fileCount: payload.files ? payload.files.length : 0,
      };

      addDropToVaultHistory({
        code: drop.code,
        createdAt: drop.createdAt,
        expiresAt: drop.expiresAt,
        itemCount: drop.itemCount,
        fileCount: drop.fileCount,
        title: payload.title || (drop.text ? drop.text.slice(0, 30) : `${drop.fileCount} file(s)`),
        isEncrypted: true,
        isZeroDb: true,
        directUrl: window.location.href,
        e2eeKeyB64: keyB64,
        zdropB64,
        status: 'active'
      });

      renderVaultScreen(drop, e2eeKey);
      showView('vault');
      LiquidDropStage.playReceiveSplashAndRelease(viewVault);
      playChime('success');
      showToast('Zero-DB Drop unlocked!  (0 server requests)');
    } catch (err) {
      console.error('Failed to decrypt Zero-DB drop:', err);
      showToast('Failed to decrypt Zero-DB link (corrupted or invalid key)');
    }
  }

  function checkDirectUrlOrActiveDrop() {
    // 1. Check for Zero-DB URL hash link (#zdrop=...&k=...&p=...)
    if (window.location.hash.includes('zdrop=')) {
      const parsed = parseZeroDbHash(window.location.hash);
      if (parsed) {
        loadZeroDbDrop(parsed.zdrop, parsed.key, parsed.pin);
        return;
      }
    }

    let path = window.location.pathname.replace(/^\//, '').toUpperCase();
    if (!path || path.length !== 4 || !/^[A-Z0-9]{4}$/.test(path)) {
      const hashMatch = window.location.hash.match(/^#([A-Za-z0-9]{4})(?:$|[^A-Za-z0-9])/);
      if (hashMatch && !hashMatch[1].toLowerCase().startsWith('key')) {
        path = hashMatch[1].toUpperCase();
      }
    }

    const keyMatch = window.location.hash.match(/#key=([A-Za-z0-9_-]+)/);
    if (keyMatch) {
      currentE2EEKeyB64 = keyMatch[1];
    }

    if (path.length === 4 && /^[A-Z0-9]{4}$/.test(path)) {
      activeTab = 'receive';
      syncTabControlIndicator();
      if (tabReceive) {
        tabReceive.classList.add('active');
        tabReceive.setAttribute('aria-selected', 'true');
      }
      if (tabSend) {
        tabSend.classList.remove('active');
        tabSend.setAttribute('aria-selected', 'false');
      }
      path.split('').forEach((c, i) => { if (pinCells[i]) pinCells[i].value = c; });
      fetchDropByPin(path);
    }
  }

  const TOAST_ICONS = {
    check: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>',
    clipboard: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>',
    download: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>',
    error: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#f87171" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>',
    warning: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>',
    info: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>'
  };

  function renderFileSvg(typeOrExt = '', isDir = false, size = 16) {
    if (isDir) {
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>`;
    }
    const t = String(typeOrExt).toLowerCase();
    if (t === 'link' || t === 'url') {
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>`;
    }
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'image'].some(x => t.includes(x))) {
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#a78bfa" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>`;
    }
    if (['pdf'].some(x => t.includes(x))) {
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#f87171" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="9" y1="15" x2="15" y2="15"></line></svg>`;
    }
    if (['audio', 'mp3', 'wav', 'ogg', 'm4a'].some(x => t.includes(x))) {
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#ec4899" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>`;
    }
    if (['video', 'mp4', 'webm', 'mov'].some(x => t.includes(x))) {
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"></rect><line x1="7" y1="2" x2="7" y2="22"></line><line x1="17" y1="2" x2="17" y2="22"></line><line x1="2" y1="12" x2="22" y2="12"></line><line x1="2" y1="7" x2="7" y2="7"></line><line x1="2" y1="17" x2="7" y2="17"></line><line x1="17" y1="17" x2="22" y2="17"></line><line x1="17" y1="7" x2="22" y2="7"></line></svg>`;
    }
    if (['zip', 'rar', '7z', 'tar', 'gz', 'archive'].some(x => t.includes(x))) {
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="21 8 21 21 3 21 3 8"></polyline><rect x="1" y="3" width="22" height="5"></rect><line x1="10" y1="12" x2="14" y2="12"></line></svg>`;
    }
    if (['js', 'ts', 'json', 'html', 'css', 'py', 'java', 'c', 'cpp', 'rs', 'go', 'code'].some(x => t.includes(x))) {
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"></polyline><polyline points="8 6 2 12 8 18"></polyline></svg>`;
    }
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line></svg>`;
  }

  function showToast(msg, durationOrType = 2800, onClick = null) {
    const container = document.getElementById('toast-container');
    if (!container) return;

    let duration = 2800;
    let explicitType = null;
    if (typeof durationOrType === 'number') {
      duration = durationOrType;
    } else if (typeof durationOrType === 'string') {
      explicitType = durationOrType;
    }

    // Keep clean text without legacy emoji prefixes
    const cleanText = String(msg || '').replace(/\s+/g, ' ').trim();

    // Determine semantic icon
    let iconSvg = TOAST_ICONS.info;
    const lower = cleanText.toLowerCase();
    if (explicitType && TOAST_ICONS[explicitType]) {
      iconSvg = TOAST_ICONS[explicitType];
    } else if (lower.includes('error') || lower.includes('failed') || lower.includes('invalid')) {
      iconSvg = TOAST_ICONS.error;
    } else if (lower.includes('warn') || lower.includes('needed') || lower.includes('required') || lower.includes('capped')) {
      iconSvg = TOAST_ICONS.warning;
    } else if (lower.includes('copi') || lower.includes('clip') || lower.includes('curl') || lower.includes('code ')) {
      iconSvg = TOAST_ICONS.clipboard;
    } else if (lower.includes('download') || lower.includes('saved')) {
      iconSvg = TOAST_ICONS.download;
    } else if (lower.includes('generated') || lower.includes('success') || lower.includes('created') || lower.includes('decrypted') || lower.includes('unlocked') || lower.includes('connected') || lower.includes('revoked') || lower.includes('deleted')) {
      iconSvg = TOAST_ICONS.check;
    }

    // Deduplicate identical active message and cap stack at 2 toasts
    const existing = Array.from(container.querySelectorAll('.clean-toast'));
    for (const el of existing) {
      if (el.dataset.msg === cleanText) {
        el.remove();
      }
    }
    while (container.children.length >= 2) {
      container.firstElementChild.remove();
    }

    const toast = document.createElement('div');
    toast.className = 'clean-toast';
    toast.dataset.msg = cleanText;
    toast.innerHTML = `<span class="toast-icon-wrap" style="display:inline-flex;align-items:center;flex-shrink:0;">${iconSvg}</span><span class="toast-text-wrap">${escapeHtml(cleanText)}</span>`;

    if (typeof onClick === 'function') {
      toast.style.cursor = 'pointer';
      toast.addEventListener('click', () => {
        try { onClick(); } catch (e) {}
        toast.remove();
      });
    }

    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(10px)';
      setTimeout(() => toast.remove(), 300);
    }, duration);
  }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, m => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
    })[m]);
  }

  function formatBytes(bytes) {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }

  function formatTimeAgo(ts) {
    const diff = Math.floor((Date.now() - ts) / 1000);
    if (diff < 60) return 'Just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  }

  // --- CAMERA PHOTO SNAP ---
  function setupCamera() {
    if (!btnCamera || !cameraModal) return;
    btnCamera.addEventListener('click', openCamera);
    btnCameraClose.addEventListener('click', closeCamera);
    btnCameraSnap.addEventListener('click', capturePhoto);
  }

  async function openCamera() {
    cameraModal.classList.add('show');
    cameraModal.setAttribute('aria-hidden', 'false');
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      cameraVideo.srcObject = cameraStream;
      cameraVideo.play();
    } catch (e) {
      showToast('Camera access failed');
      closeCamera();
    }
  }

  function closeCamera() {
    if (cameraStream) {
      cameraStream.getTracks().forEach(t => t.stop());
      cameraStream = null;
    }
    cameraModal.classList.remove('show');
    cameraModal.setAttribute('aria-hidden', 'true');
  }

  function capturePhoto() {
    if (!cameraStream) return;
    cameraCanvas.width = cameraVideo.videoWidth;
    cameraCanvas.height = cameraVideo.videoHeight;
    const ctx = cameraCanvas.getContext('2d');
    ctx.drawImage(cameraVideo, 0, 0);

    cameraCanvas.toBlob(blob => {
      if (blob) {
        const id = 'f_' + Math.random().toString(36).substring(2, 9);
        const fileName = `photo_${Date.now()}.jpg`;
        const file = new File([blob], fileName, { type: 'image/jpeg' });
        stagedFiles.push({
          id,
          name: fileName,
          path: '',
          type: 'image/jpeg',
          size: file.size,
          fileHandle: file
        });
        renderStagedChips();
        checkTotalStagedSize();
        playChime('copy');
        showToast('Photo captured!');
      }
      closeCamera();
    }, 'image/jpeg', 0.9);
  }

  // --- VOICE AUDIO RECORDER ENGINE ---
  let audioStream = null;
  let mediaRecorder = null;
  let recordedAudioChunks = [];
  let recordedAudioBlob = null;
  let audioTimerInterval = null;
  let audioSecondsElapsed = 0;
  let isAudioPaused = false;

  function setupAudioRecorder() {
    if (!btnRecordAudio || !audioRecorderModal) return;

    btnRecordAudio.addEventListener('click', openAudioRecorder);
    if (btnAudioClose) btnAudioClose.addEventListener('click', closeAudioRecorder);
    const overlay = document.getElementById('audio-recorder-overlay');
    if (overlay) overlay.addEventListener('click', closeAudioRecorder);

    if (btnAudioStart) btnAudioStart.addEventListener('click', startAudioRecording);
    if (btnAudioPause) btnAudioPause.addEventListener('click', toggleAudioPause);
    if (btnAudioStop) btnAudioStop.addEventListener('click', stopAudioRecording);
    if (btnAudioRetake) btnAudioRetake.addEventListener('click', retakeAudioRecording);
    if (btnAudioAttach) btnAudioAttach.addEventListener('click', attachAudioRecording);
  }

  function resetAudioRecorderUI() {
    if (audioWaveformBars) {
      audioWaveformBars.className = 'waveform-bars-wrapper idle';
    }
    if (audioRecordingPulse) audioRecordingPulse.classList.add('hidden');
    if (audioTimerText) audioTimerText.textContent = '00:00';
    if (audioStatusHint) audioStatusHint.textContent = 'Tap Start to record high-clarity voice note';

    if (audioIdleControls) audioIdleControls.classList.remove('hidden');
    if (audioRecordingControls) audioRecordingControls.classList.add('hidden');
    if (audioReviewControls) audioReviewControls.classList.add('hidden');
    if (audioPreviewContainer) audioPreviewContainer.classList.add('hidden');

    if (audioPlayerPreview) {
      audioPlayerPreview.pause();
      audioPlayerPreview.removeAttribute('src');
      audioPlayerPreview.load();
    }

    if (audioTimerInterval) {
      clearInterval(audioTimerInterval);
      audioTimerInterval = null;
    }
    audioSecondsElapsed = 0;
    isAudioPaused = false;
    recordedAudioChunks = [];
    recordedAudioBlob = null;
  }

  function openAudioRecorder() {
    resetAudioRecorderUI();
    audioRecorderModal.classList.add('show');
    audioRecorderModal.setAttribute('aria-hidden', 'false');
  }

  function closeAudioRecorder() {
    stopMediaStream();
    resetAudioRecorderUI();
    audioRecorderModal.classList.remove('show');
    audioRecorderModal.setAttribute('aria-hidden', 'true');
  }

  function stopMediaStream() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      try { mediaRecorder.stop(); } catch (e) {}
    }
    if (audioStream) {
      audioStream.getTracks().forEach(track => {
        try { track.stop(); } catch (e) {}
      });
      audioStream = null;
    }
  }

  async function startAudioRecording() {
    try {
      // Proactively request permissions if on native Android
      const FileDownloader = window.Capacitor?.Plugins?.FileDownloader;
      if (FileDownloader) {
        if (typeof FileDownloader.requestMicrophonePermission === 'function') {
          try {
            await FileDownloader.requestMicrophonePermission();
          } catch (e) {}
        } else if (typeof FileDownloader.requestPermissionForAlias === 'function') {
          try {
            await FileDownloader.requestPermissionForAlias({ alias: 'microphone' });
          } catch (e) {}
        }
      }

      audioStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
    } catch (err) {
      console.error('Microphone access failed:', err);
      showToast('Microphone permission required to record audio');
      return;
    }

    recordedAudioChunks = [];
    let options = {};
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported) {
      if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
        options = { mimeType: 'audio/webm;codecs=opus' };
      } else if (MediaRecorder.isTypeSupported('audio/webm')) {
        options = { mimeType: 'audio/webm' };
      } else if (MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')) {
        options = { mimeType: 'audio/ogg;codecs=opus' };
      } else if (MediaRecorder.isTypeSupported('audio/mp4')) {
        options = { mimeType: 'audio/mp4' };
      }
    }

    try {
      mediaRecorder = new MediaRecorder(audioStream, options);
    } catch (e) {
      mediaRecorder = new MediaRecorder(audioStream);
    }

    mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        recordedAudioChunks.push(event.data);
      }
    };

    mediaRecorder.onstop = () => {
      const mime = mediaRecorder.mimeType || 'audio/webm';
      recordedAudioBlob = new Blob(recordedAudioChunks, { type: mime });
      if (audioPlayerPreview && recordedAudioBlob) {
        const audioUrl = URL.createObjectURL(recordedAudioBlob);
        audioPlayerPreview.src = audioUrl;
        audioPreviewContainer.classList.remove('hidden');
      }
    };

    mediaRecorder.start(250); // collect in 250ms chunks

    // Update UI to active Recording
    if (audioIdleControls) audioIdleControls.classList.add('hidden');
    if (audioRecordingControls) audioRecordingControls.classList.remove('hidden');
    if (audioReviewControls) audioReviewControls.classList.add('hidden');
    if (audioWaveformBars) {
      audioWaveformBars.className = 'waveform-bars-wrapper recording';
    }
    if (audioRecordingPulse) audioRecordingPulse.classList.remove('hidden');
    if (audioStatusHint) audioStatusHint.textContent = 'Recording microphone audio...';

    audioSecondsElapsed = 0;
    isAudioPaused = false;
    updateAudioTimerDisplay();
    audioTimerInterval = setInterval(() => {
      if (!isAudioPaused) {
        audioSecondsElapsed++;
        updateAudioTimerDisplay();
      }
    }, 1000);
  }

  function toggleAudioPause() {
    if (!mediaRecorder) return;
    if (mediaRecorder.state === 'recording') {
      mediaRecorder.pause();
      isAudioPaused = true;
      if (btnAudioPauseLabel) btnAudioPauseLabel.textContent = 'Resume';
      if (audioWaveformBars) audioWaveformBars.className = 'waveform-bars-wrapper idle';
      if (audioStatusHint) audioStatusHint.textContent = 'Recording paused';
    } else if (mediaRecorder.state === 'paused') {
      mediaRecorder.resume();
      isAudioPaused = false;
      if (btnAudioPauseLabel) btnAudioPauseLabel.textContent = 'Pause';
      if (audioWaveformBars) audioWaveformBars.className = 'waveform-bars-wrapper recording';
      if (audioStatusHint) audioStatusHint.textContent = 'Recording microphone audio...';
    }
  }

  function stopAudioRecording() {
    if (audioTimerInterval) {
      clearInterval(audioTimerInterval);
      audioTimerInterval = null;
    }

    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    }

    if (audioStream) {
      audioStream.getTracks().forEach(t => {
        try { t.stop(); } catch (e) {}
      });
      audioStream = null;
    }

    if (audioWaveformBars) audioWaveformBars.className = 'waveform-bars-wrapper idle';
    if (audioRecordingPulse) audioRecordingPulse.classList.add('hidden');
    if (audioRecordingControls) audioRecordingControls.classList.add('hidden');
    if (audioReviewControls) audioReviewControls.classList.remove('hidden');
    if (audioStatusHint) audioStatusHint.textContent = 'Preview recorded audio or attach to drop';
  }

  function retakeAudioRecording() {
    resetAudioRecorderUI();
    startAudioRecording();
  }

  function attachAudioRecording() {
    if (!recordedAudioBlob || recordedAudioBlob.size === 0) {
      showToast('No audio recorded');
      return;
    }

    const mime = recordedAudioBlob.type || 'audio/webm';
    let ext = 'webm';
    if (mime.includes('ogg')) ext = 'ogg';
    else if (mime.includes('mp4') || mime.includes('m4a')) ext = 'm4a';
    else if (mime.includes('wav')) ext = 'wav';

    const now = new Date();
    const timestamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
    const fileName = `voice_note_${timestamp}.${ext}`;

    const audioFile = new File([recordedAudioBlob], fileName, { type: mime });
    handleFiles([audioFile]);

    playChime('copy');
    showToast(`Voice note "${fileName}" added to drop!`);
    closeAudioRecorder();
  }

  function updateAudioTimerDisplay() {
    if (!audioTimerText) return;
    const mins = Math.floor(audioSecondsElapsed / 60);
    const secs = audioSecondsElapsed % 60;
    audioTimerText.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  // --- UNIVERSAL FILE & IMAGE INSPECTOR ENGINE ---
  let activeInspectorObjectUrl = null;
  let activeInspectorText = null;
  let activeInspectorBlob = null;
  let activeInspectorFile = null;
  let currentZoom = 1;
  let isDraggingImg = false;
  let startX = 0, startY = 0, currentTranslateX = 0, currentTranslateY = 0;

  function setupFileInspector() {
    const inspectorModal = document.getElementById('inspector-modal');
    const inspectorModalOverlay = document.getElementById('inspector-modal-overlay');
    const btnCloseInspector = document.getElementById('btn-close-inspector');
    const btnInspectorCopy = document.getElementById('btn-inspector-copy');
    const btnInspectorDownload = document.getElementById('btn-inspector-download');
    const btnZoomIn = document.getElementById('btn-zoom-in');
    const btnZoomOut = document.getElementById('btn-zoom-out');
    const btnZoomReset = document.getElementById('btn-zoom-reset');

    if (btnCloseInspector) btnCloseInspector.addEventListener('click', closeFileInspector);
    if (inspectorModalOverlay) inspectorModalOverlay.addEventListener('click', closeFileInspector);

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && inspectorModal && inspectorModal.classList.contains('show')) {
        closeFileInspector();
      }
    });

    if (btnZoomIn) {
      btnZoomIn.addEventListener('click', () => adjustZoom(0.25));
    }
    if (btnZoomOut) {
      btnZoomOut.addEventListener('click', () => adjustZoom(-0.25));
    }
    if (btnZoomReset) {
      btnZoomReset.addEventListener('click', () => resetZoom());
    }

    if (btnInspectorCopy) {
      btnInspectorCopy.addEventListener('click', async () => {
        if (activeInspectorText) {
          navigator.clipboard.writeText(activeInspectorText);
          playChime('copy');
          showToast('Content copied to clipboard!');
        } else if (activeInspectorBlob && activeInspectorBlob.type && activeInspectorBlob.type.startsWith('image/')) {
          try {
            if (navigator.clipboard && window.ClipboardItem) {
              await navigator.clipboard.write([
                new ClipboardItem({ [activeInspectorBlob.type]: activeInspectorBlob })
              ]);
              playChime('copy');
              showToast('Image copied to clipboard!');
            } else {
              showToast('Direct image clipboard copy not supported in this browser');
            }
          } catch (e) {
            showToast('Could not copy image');
          }
        }
      });
    }

    if (btnInspectorDownload) {
      btnInspectorDownload.addEventListener('click', async () => {
        if (activeInspectorBlob && activeInspectorFile) {
          await downloadBlob(activeInspectorBlob, activeInspectorFile.name);
        } else if (activeInspectorFile && activeInspectorFile.dropCode && activeInspectorFile.id) {
          let directUrl = getApiUrl(`/api/file/${activeInspectorFile.dropCode}/${activeInspectorFile.id}?download=true`);
          if (activeInspectorFile.downloadToken) directUrl += `&dt=${encodeURIComponent(activeInspectorFile.downloadToken)}`;
          await triggerDirectDownload(directUrl, activeInspectorFile.name);
        }
      });
    }
  }

  function closeFileInspector() {
    const inspectorModal = document.getElementById('inspector-modal');
    if (inspectorModal) {
      inspectorModal.classList.remove('show');
      inspectorModal.setAttribute('aria-hidden', 'true');
    }
    if (activeInspectorObjectUrl) {
      URL.revokeObjectURL(activeInspectorObjectUrl);
      activeInspectorObjectUrl = null;
    }
    activeInspectorText = null;
    activeInspectorBlob = null;
    activeInspectorFile = null;
    currentZoom = 1;
    currentTranslateX = 0;
    currentTranslateY = 0;
  }

  function adjustZoom(delta) {
    currentZoom = Math.min(4, Math.max(0.25, currentZoom + delta));
    applyImageTransform();
  }

  function resetZoom() {
    currentZoom = 1;
    currentTranslateX = 0;
    currentTranslateY = 0;
    applyImageTransform();
  }

  function applyImageTransform() {
    const img = document.getElementById('inspector-display-img');
    const zoomLevelEl = document.getElementById('inspector-zoom-level');
    if (img) {
      img.style.transform = `translate(${currentTranslateX}px, ${currentTranslateY}px) scale(${currentZoom})`;
    }
    if (zoomLevelEl) {
      zoomLevelEl.textContent = `${Math.round(currentZoom * 100)}%`;
    }
  }

  async function openFileInspector(file, dropCode = null, e2eeKey = null, downloadToken = null) {
    const inspectorModal = document.getElementById('inspector-modal');
    const inspectorFileIcon = document.getElementById('inspector-file-icon');
    const inspectorFileName = document.getElementById('inspector-file-name');
    const inspectorFileSize = document.getElementById('inspector-file-size');
    const inspectorFileType = document.getElementById('inspector-file-type');
    const inspectorDimBadge = document.getElementById('inspector-dim-badge');
    const inspectorModalBody = document.getElementById('inspector-modal-body');
    const inspectorImageControls = document.getElementById('inspector-image-controls');
    const inspectorCodeStats = document.getElementById('inspector-code-stats');
    const inspectorCopyLabel = document.getElementById('inspector-copy-label');

    if (!inspectorModal) return;

    closeFileInspector();
    activeInspectorFile = Object.assign({}, file, { dropCode, downloadToken });

    // Identify category & extension
    const fileName = file.name || 'file';
    const ext = fileName.includes('.') ? fileName.split('.').pop().toLowerCase() : '';
    let mimeType = file.type || '';
    const isImage = mimeType.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'].includes(ext);
    const isPdf = mimeType === 'application/pdf' || ext === 'pdf';
    const isAudio = mimeType.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'].includes(ext);
    const isVideo = mimeType.startsWith('video/') || ['mp4', 'webm', 'mov', 'mkv'].includes(ext);
    const isCodeOrText = mimeType.startsWith('text/') || mimeType === 'application/json' ||
      ['txt', 'js', 'ts', 'jsx', 'tsx', 'json', 'html', 'css', 'scss', 'py', 'md', 'csv', 'tsv', 'xml', 'svg', 'yml', 'yaml', 'sh', 'bash', 'sql', 'rs', 'go', 'c', 'cpp', 'h', 'java', 'kt', 'php', 'rb', 'log', 'env', 'toml', 'ini', 'conf', 'diff', 'patch'].includes(ext);

    // Set Header Metadata
    inspectorFileName.textContent = fileName;
    inspectorFileSize.textContent = formatBytes(file.size || 0);
    inspectorFileType.textContent = ext ? ext.toUpperCase() : (mimeType || 'FILE');
    inspectorDimBadge.classList.add('hidden');
    inspectorImageControls.classList.add('hidden');
    inspectorCodeStats.classList.add('hidden');

    if (isImage) {
      inspectorFileIcon.innerHTML = renderFileSvg('image', false, 20);
      inspectorCopyLabel.textContent = 'Copy Image';
    } else if (isPdf) {
      inspectorFileIcon.innerHTML = renderFileSvg('pdf', false, 20);
      inspectorCopyLabel.textContent = 'Copy Link';
    } else if (isAudio) {
      inspectorFileIcon.innerHTML = renderFileSvg('audio', false, 20);
      inspectorCopyLabel.textContent = 'Copy';
    } else if (isVideo) {
      inspectorFileIcon.innerHTML = renderFileSvg('video', false, 20);
      inspectorCopyLabel.textContent = 'Copy';
    } else if (isCodeOrText) {
      inspectorFileIcon.innerHTML = renderFileSvg('file', false, 20);
      inspectorCopyLabel.textContent = 'Copy Text';
    } else {
      inspectorFileIcon.innerHTML = renderFileSvg('zip', false, 20);
      inspectorCopyLabel.textContent = 'Copy';
    }

    // Show initial spinner
    inspectorModalBody.innerHTML = `
      <div style="display:flex;flex-direction:column;align-items:center;gap:12px;padding:40px;">
        <div class="upload-spinner" style="width:36px;height:36px;border-width:3px;"></div>
        <span style="font-size:0.88rem;color:#94a3b8;">Loading preview...</span>
      </div>
    `;

    inspectorModal.classList.add('show');
    inspectorModal.setAttribute('aria-hidden', 'false');

    try {
      const hasLocalOrInline = file instanceof File || file instanceof Blob ||
        file.fileHandle instanceof File || file.fileHandle instanceof Blob ||
        file.inlineDataBase64 !== undefined || file.dataBase64 !== undefined;
      const canStreamMedia = (isVideo || isAudio) && !e2eeKey && !file.isEncrypted &&
        file.compressed !== 'gzip' && !hasLocalOrInline && Boolean(dropCode && file.id);

      if (canStreamMedia) {
        const mediaUrl = getApiUrl(`/api/file/${dropCode}/${file.id}${downloadToken ? `?dt=${encodeURIComponent(downloadToken)}` : ''}`);
        if (isAudio) {
          inspectorModalBody.innerHTML = `
            <div class="inspector-media-box">
              <span class="inspector-audio-glyph">${renderFileSvg('audio', false, 48)}</span>
              <span class="inspector-audio-title">${escapeHtml(fileName)}</span>
              <audio controls autoplay class="inspector-audio-player" src="${mediaUrl}"></audio>
            </div>
          `;
        } else {
          inspectorModalBody.innerHTML = `
            <div class="inspector-media-box">
              <video controls autoplay playsinline class="inspector-video-player" src="${mediaUrl}"></video>
            </div>
          `;
        }
        return;
      }

      const blob = await resolveFileBlobCached(file, dropCode, e2eeKey, downloadToken);
      if (!blob) throw new Error('File data could not be loaded');
      activeInspectorBlob = blob;

      // 2. Render Viewer based on Category
      if (isImage) {
        activeInspectorObjectUrl = URL.createObjectURL(blob);
        inspectorModalBody.innerHTML = `
          <div class="inspector-image-container" id="inspector-img-container">
            <img src="${activeInspectorObjectUrl}" class="inspector-display-img" id="inspector-display-img" alt="${escapeHtml(fileName)}" />
          </div>
        `;

        const displayImg = document.getElementById('inspector-display-img');
        const imgContainer = document.getElementById('inspector-img-container');

        displayImg.onload = () => {
          inspectorDimBadge.textContent = `${displayImg.naturalWidth} × ${displayImg.naturalHeight}`;
          inspectorDimBadge.classList.remove('hidden');
        };

        inspectorImageControls.classList.remove('hidden');
        resetZoom();

        // Mouse Wheel Zoom
        imgContainer.addEventListener('wheel', (e) => {
          e.preventDefault();
          const delta = e.deltaY < 0 ? 0.15 : -0.15;
          adjustZoom(delta);
        }, { passive: false });

        // Pan/Drag
        imgContainer.addEventListener('mousedown', (e) => {
          if (currentZoom > 1) {
            isDraggingImg = true;
            startX = e.clientX - currentTranslateX;
            startY = e.clientY - currentTranslateY;
          }
        });
        window.addEventListener('mousemove', (e) => {
          if (isDraggingImg) {
            currentTranslateX = e.clientX - startX;
            currentTranslateY = e.clientY - startY;
            applyImageTransform();
          }
        });
        window.addEventListener('mouseup', () => { isDraggingImg = false; });

      } else if (isCodeOrText) {
        const text = await blob.text();
        activeInspectorText = text;
        const lines = text.split('\n');

        const lineNumbersHtml = lines.map((_, i) => `<div>${i + 1}</div>`).join('');
        const escapedContent = escapeHtml(text);

        inspectorModalBody.innerHTML = `
          <div class="inspector-code-wrapper">
            <div class="inspector-line-numbers">${lineNumbersHtml}</div>
            <pre class="inspector-code-content"><code>${escapedContent}</code></pre>
          </div>
        `;

        const inspectorLineCount = document.getElementById('inspector-line-count');
        const inspectorCharCount = document.getElementById('inspector-char-count');
        if (inspectorLineCount) inspectorLineCount.textContent = `${lines.length} lines`;
        if (inspectorCharCount) inspectorCharCount.textContent = `${text.length} chars`;
        inspectorCodeStats.classList.remove('hidden');

      } else if (isPdf) {
        activeInspectorObjectUrl = URL.createObjectURL(blob);
        inspectorModalBody.innerHTML = `
          <iframe src="${activeInspectorObjectUrl}#toolbar=1" class="inspector-pdf-frame" title="PDF Preview"></iframe>
        `;

      } else if (isAudio) {
        activeInspectorObjectUrl = URL.createObjectURL(blob);
        inspectorModalBody.innerHTML = `
          <div class="inspector-media-box">
            <span class="inspector-audio-glyph">${renderFileSvg('audio', false, 48)}</span>
            <span class="inspector-audio-title">${escapeHtml(fileName)}</span>
            <audio controls autoplay class="inspector-audio-player" src="${activeInspectorObjectUrl}"></audio>
          </div>
        `;

      } else if (isVideo) {
        activeInspectorObjectUrl = URL.createObjectURL(blob);
        inspectorModalBody.innerHTML = `
          <div class="inspector-media-box">
            <video controls autoplay playsinline class="inspector-video-player" src="${activeInspectorObjectUrl}"></video>
          </div>
        `;

      } else {
        inspectorModalBody.innerHTML = `
          <div class="inspector-binary-card">
            <span class="inspector-binary-icon" style="display:inline-flex;align-items:center;">${renderFileSvg('zip', false, 48)}</span>
            <span class="inspector-binary-title">${escapeHtml(fileName)}</span>
            <span class="inspector-binary-desc">
              Binary File (${formatBytes(file.size || 0)})<br>
              Direct in-browser inspection is not supported for this file format.<br>
              Click <strong>Save</strong> at the top right to download.
            </span>
          </div>
        `;
      }

    } catch (err) {
      inspectorModalBody.innerHTML = `
        <div class="inspector-error-box">
          <span class="inspector-error-icon"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg></span>
          <strong>Failed to load preview</strong>
          <p class="inspector-error-msg">${escapeHtml(err.message || 'File could not be inspected')}</p>
        </div>
      `;
    }
  }

  // --- MOBILE BANNER & UPDATER ---
  function setupMobileAppBanner() {
    const btnHeaderApk = document.getElementById('btn-header-apk');
    const infoApkVer = document.getElementById('info-apk-version');
    const CURRENT_VERSION = window.APP_VERSION || (window.APP_CONFIG && window.APP_CONFIG.version) || '2.0.40';
    if (infoApkVer) infoApkVer.textContent = 'v' + CURRENT_VERSION;

    const isNativeCapacitor = Boolean(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());

    if (isNativeCapacitor) {
      if (mobileAppBanner) mobileAppBanner.classList.add('hidden');
      if (btnHeaderApk) btnHeaderApk.classList.add('hidden');
      return;
    }

    // On web browsers (desktop and mobile web):
    if (btnHeaderApk) btnHeaderApk.classList.remove('hidden');

    if (mobileAppBanner) {
      if (!sessionStorage.getItem('dismissed_banner')) {
        mobileAppBanner.classList.remove('hidden');
      }
      if (btnDismissAppBanner) {
        btnDismissAppBanner.addEventListener('click', () => {
          mobileAppBanner.classList.add('hidden');
          sessionStorage.setItem('dismissed_banner', 'true');
        });
      }
    }

    // Intercept PWA prompt on Android browsers: prevent confusing PWA install in favor of direct native APK download
    window.addEventListener('beforeinstallprompt', (e) => {
      if (/Android/i.test(navigator.userAgent)) {
        e.preventDefault();
        if (mobileAppBanner && !sessionStorage.getItem('dismissed_banner')) {
          mobileAppBanner.classList.remove('hidden');
        }
      }
    });
  }

  function setupInAppUpdater() {
    const btnCheckUpdate = document.getElementById('btn-check-update');
    const updateModal = document.getElementById('update-modal');
    const btnUpdateNow = document.getElementById('btn-update-now');
    const btnUpdateLater = document.getElementById('btn-update-later');
    const updateTitle = document.getElementById('update-title');
    const updateDesc = document.getElementById('update-desc');
    const updateNotesText = document.getElementById('update-notes-text');
    const modalDownloadProgress = document.getElementById('modal-download-progress-container');
    const modalProgressBar = document.getElementById('modal-download-progress-bar');
    const modalStatusText = document.getElementById('modal-download-status-text');
    const modalPercentBadge = document.getElementById('modal-download-percent-badge');
    const modalBytesText = document.getElementById('modal-download-bytes-text');
    const modalSpeedText = document.getElementById('modal-download-speed-text');

    const CURRENT_VERSION = window.APP_VERSION || (window.APP_CONFIG && window.APP_CONFIG.version) || '2.0.2';
    const footerVersionVal = document.getElementById('footer-version-val');
    if (footerVersionVal) footerVersionVal.textContent = CURRENT_VERSION;
    const infoCurrentVer = document.getElementById('info-current-ver');
    if (infoCurrentVer) infoCurrentVer.textContent = CURRENT_VERSION;

    const btnManualCheckUpdate = document.getElementById('btn-manual-check-update');
    if (btnManualCheckUpdate) {
      btnManualCheckUpdate.addEventListener('click', () => checkVersion(true));
    }

    if (btnCheckUpdate) {
      btnCheckUpdate.addEventListener('click', (e) => {
        e.preventDefault();
        checkVersion(true);
      });
    }
    if (btnUpdateLater) {
      btnUpdateLater.addEventListener('click', () => {
        updateModal.classList.remove('show');
      });
    }

    async function checkVersion(manual = false) {
      if (manual) {
        showToast('Checking for updates...');
      }
      try {
        const res = await fetch(getApiUrl('/api/version'));
        if (!res.ok) {
          if (manual) showToast('Could not reach update server');
          return;
        }
        const info = await res.json();
        if (isVersionGreater(info.version, CURRENT_VERSION)) {
          // On web browser, only show modal if user explicitly clicked manual check
          if (manual || IS_NATIVE) {
            const infoModal = document.getElementById('info-modal');
            if (infoModal) {
              infoModal.classList.remove('show');
              infoModal.setAttribute('aria-hidden', 'true');
            }
            showUpdateModal(info);
          }
        } else if (manual) {
          showToast(`You are on the latest version (v${CURRENT_VERSION})`);
        }
      } catch (e) {
        if (manual) showToast('Update check failed');
      }
    }

    function showUpdateModal(info) {
      updateTitle.textContent = `Update to v${info.version}`;
      updateDesc.textContent = `New features & improvements available.`;
      updateNotesText.textContent = info.releaseNotes || 'Bug fixes and performance improvements.';
      updateModal.classList.add('show');

      const btnUpdateBrowser = document.getElementById('btn-update-browser');
      if (btnUpdateBrowser) {
        btnUpdateBrowser.onclick = () => {
          openExternalUrl(getApiUrl(info.downloadUrl));
        };
      }

      btnUpdateNow.onclick = async () => {
        const isNative = Boolean(window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.ApkInstaller);
        const downloadUrl = getApiUrl(info.downloadUrl);

        if (isNative) {
          const ApkInstaller = window.Capacitor.Plugins.ApkInstaller;

          try {
            if (typeof ApkInstaller.canRequestPackageInstalls === 'function') {
              const perm = await ApkInstaller.canRequestPackageInstalls();
              if (perm && perm.canInstall === false) {
                showToast('Allow "Install unknown apps" in Settings, then tap Update again');
                await ApkInstaller.openInstallPermissionSettings();
                return;
              }
            }
          } catch (e) {}

          btnUpdateNow.disabled = true;
          btnUpdateNow.textContent = 'Downloading...';
          modalDownloadProgress.classList.remove('hidden');
          const dlStart = Date.now();
          let isDownloadingUpdate = true;
          updateModal.dataset.downloading = '1';

          let progressSub = null;
          try {
            progressSub = await ApkInstaller.addListener('downloadProgress', (p) => {
              const pct = Math.min(100, Math.max(0, p.percent || 0));
              modalProgressBar.style.width = pct + '%';
              modalPercentBadge.textContent = pct + '%';
              if (p.total > 0) {
                modalBytesText.textContent = `${formatBytes(p.loaded)} / ${formatBytes(p.total)}`;
              }
              const elapsedSec = (Date.now() - dlStart) / 1000;
              if (modalSpeedText && elapsedSec > 0.25 && p.loaded > 0) {
                modalSpeedText.textContent = `${formatBytes(p.loaded / elapsedSec)}/s`;
              }
            });
          } catch (e) {}

          try {
            showToast('Downloading update...');
            await ApkInstaller.downloadAndInstall({ url: downloadUrl, sha256: info.sha256 || '' });
            showToast('Android will ask you to confirm the installation.');
          } catch (err) {
            console.warn('In-app installer error:', err);
            const errStr = (err && (err.message || err.error)) || String(err);
            if (errStr.includes('PERMISSION_REQUIRED')) {
              showToast('Allow "Install unknown apps" in Settings, then tap Update again');
            } else if (errStr.includes('CHECKSUM')) {
              showToast('Update verification failed — please try again later', 'error');
            } else {
              showToast('Opening browser download fallback...');
              openExternalUrl(downloadUrl);
            }
          } finally {
            isDownloadingUpdate = false;
            delete updateModal.dataset.downloading;
            if (progressSub && typeof progressSub.remove === 'function') {
              progressSub.remove();
            }
            btnUpdateNow.disabled = false;
            btnUpdateNow.textContent = 'Update Now';
          }
        } else {
          openExternalUrl(downloadUrl);
        }
      };
    }

    function isVersionGreater(remote, local) {
      const r = (remote || '').replace(/^v/, '').split('.').map(Number);
      const l = (local || '').replace(/^v/, '').split('.').map(Number);
      for (let i = 0; i < Math.max(r.length, l.length); i++) {
        const rv = r[i] || 0;
        const lv = l[i] || 0;
        if (rv > lv) return true;
        if (rv < lv) return false;
      }
      return false;
    }

    // Only run automatic background update check on native Android APK
    if (IS_NATIVE) {
      setTimeout(() => checkVersion(false), 3000);
    }
  }

  // --- ABOUT APP & WHAT'S NEW MODAL SYSTEM ---
  function setupInfoModal() {
    const btnOpenInfo = document.getElementById('btn-open-info');
    const infoModal = document.getElementById('info-modal');
    const infoModalOverlay = document.getElementById('info-modal-overlay');
    const btnCloseInfo = document.getElementById('btn-close-info');
    const tabInfoAbout = document.getElementById('tab-info-about');
    const tabInfoChangelog = document.getElementById('tab-info-changelog');
    const infoTabAbout = document.getElementById('info-tab-about');
    const infoTabChangelog = document.getElementById('info-tab-changelog');
    const changelogTimelineList = document.getElementById('changelog-timeline-list');
    const btnCheckUpdate = document.getElementById('btn-check-update');

    if (btnOpenInfo) {
      btnOpenInfo.addEventListener('click', () => openInfoModal('about'));
    }

    if (btnCloseInfo) btnCloseInfo.addEventListener('click', closeInfoModal);
    if (infoModalOverlay) infoModalOverlay.addEventListener('click', closeInfoModal);

    const btnNativeCheck = document.getElementById('btn-native-check-update');
    if (btnNativeCheck && btnCheckUpdate) {
      btnNativeCheck.addEventListener('click', () => btnCheckUpdate.click());
    }

    if (tabInfoAbout && tabInfoChangelog) {
      tabInfoAbout.addEventListener('click', () => switchInfoTab('about'));
      tabInfoChangelog.addEventListener('click', () => switchInfoTab('changelog'));
    }

    renderChangelogTimeline();

    function openInfoModal(initialTab = 'about') {
      if (!infoModal) return;
      switchInfoTab(initialTab);
      infoModal.classList.add('show');
      infoModal.setAttribute('aria-hidden', 'false');
    }

    function closeInfoModal() {
      if (!infoModal) return;
      infoModal.classList.remove('show');
      infoModal.setAttribute('aria-hidden', 'true');
    }

    function switchInfoTab(tabName) {
      const isAbout = tabName === 'about';
      if (tabInfoAbout) {
        tabInfoAbout.classList.toggle('active', isAbout);
        tabInfoAbout.setAttribute('aria-selected', isAbout ? 'true' : 'false');
      }
      if (tabInfoChangelog) {
        tabInfoChangelog.classList.toggle('active', !isAbout);
        tabInfoChangelog.setAttribute('aria-selected', !isAbout ? 'true' : 'false');
      }
      if (infoTabAbout) infoTabAbout.classList.toggle('active', isAbout);
      if (infoTabChangelog) infoTabChangelog.classList.toggle('active', !isAbout);
    }

    function renderChangelogTimeline() {
      if (!changelogTimelineList) return;
      const history = window.APP_CHANGELOG || [];
      if (!history.length) {
        changelogTimelineList.innerHTML = '<p class="text-muted" style="text-align:center; padding: 20px;">No changelog entries found.</p>';
        return;
      }

      changelogTimelineList.innerHTML = history.map((item, idx) => {
        const isLatest = idx === 0 || item.isLatest;
        const bullets = (item.highlights || []).map(h => `<li>${escapeHtml(h)}</li>`).join('');
        return `
          <div class="changelog-card ${isLatest ? 'latest-version' : ''}">
            <div class="changelog-card-header">
              <div class="changelog-ver-wrap">
                <span class="changelog-ver-pill">v${escapeHtml(item.version)}</span>
                ${item.badge ? `<span class="changelog-tag">${escapeHtml(item.badge)}</span>` : ''}
              </div>
              <span class="changelog-date">${escapeHtml(item.date || '')}</span>
            </div>
            <ul class="changelog-list">
              ${bullets}
            </ul>
          </div>
        `;
      }).join('');
    }
  }

  // --- HAPTIC VIBRATION FEEDBACK (CAPACITOR & NATIVE FALLBACK) ---
  function triggerHaptic(type = 'light') {
    try {
      if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Haptics) {
        if (type === 'success') {
          window.Capacitor.Plugins.Haptics.notification({ type: 'SUCCESS' }).catch(() => {});
        } else if (type === 'warning') {
          window.Capacitor.Plugins.Haptics.notification({ type: 'WARNING' }).catch(() => {});
        } else {
          window.Capacitor.Plugins.Haptics.impact({ style: 'LIGHT' }).catch(() => {});
        }
      } else if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) {
        navigator.vibrate(type === 'success' ? [20, 30, 20] : 15);
      }
    } catch (e) {}
  }

  // --- ANDROID HARDWARE / GESTURE BACK BUTTON INTERCEPTION ---
  function setupAndroidBackButton() {
    let lastBackPressTime = 0;

    // 1. Capacitor Native App Plugin Listener (for Android APK)
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App) {
      try {
        window.Capacitor.Plugins.App.addListener('backButton', () => {
          handleBackNavigation();
        });
      } catch (e) {}
    }

    // 2. Web History Popstate Listener (for Mobile / Desktop Web Browsers)
    window.addEventListener('popstate', () => {
      const modalClosed = closeTopmostModal();
      if (!modalClosed) {
        if (currentView === 'share' || currentView === 'vault') {
          showView(activeTab || 'send');
        } else if (activeTab === 'receive') {
          switchTab('send');
        }
      }
    });

    function handleBackNavigation() {
      // Step A: Close any active modals first
      const modalClosed = closeTopmostModal();
      if (modalClosed) {
        triggerHaptic('light');
        return;
      }

      // Step B: Return from Share / Vault views to Send / Receive tab
      if (currentView === 'share' || currentView === 'vault') {
        triggerHaptic('light');
        showView(activeTab || 'send');
        return;
      }

      // Step C: Switch from Receive tab to Send tab
      if (activeTab === 'receive') {
        triggerHaptic('light');
        switchTab('send');
        return;
      }

      // Step D: On root Send screen -> Double back press within 2 seconds to exit app
      const now = Date.now();
      if (now - lastBackPressTime < 2000) {
        if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App) {
          window.Capacitor.Plugins.App.exitApp();
        }
      } else {
        lastBackPressTime = now;
        showToast('Press back again to exit');
        triggerHaptic('warning');
      }
    }
  }

  // --- CAPACITOR STATUS BAR CONTROL (PREVENTS APP/STATUS BAR BLENDING) ---
  function setupStatusBar() {
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.StatusBar) {
      const StatusBar = window.Capacitor.Plugins.StatusBar;
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      try {
        StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
        StatusBar.setStyle({ style: isDark ? 'DARK' : 'LIGHT' }).catch(() => {});
        StatusBar.setBackgroundColor({ color: isDark ? '#0C0F15' : '#F5F6F8' }).catch(() => {});
        StatusBar.show().catch(() => {});
      } catch (e) {
        console.warn('Status bar setup error:', e);
      }
    }
  }

  // --- SOUND TOGGLE & AUDIO CONTROL ---
  function setupSoundToggle() {
    const btnToggleSound = document.getElementById('btn-toggle-sound');
    const soundIconOn = document.getElementById('sound-icon-on');
    const soundIconOff = document.getElementById('sound-icon-off');

    function renderSoundUI() {
      if (!btnToggleSound) return;
      const pill = document.getElementById('sound-state-pill');
      if (isSoundMuted) {
        btnToggleSound.classList.add('muted');
        btnToggleSound.title = 'Sound Effects: Muted';
        if (soundIconOn) soundIconOn.classList.add('hidden');
        if (soundIconOff) soundIconOff.classList.remove('hidden');
        if (pill) { pill.textContent = 'Off'; pill.classList.remove('on'); }
      } else {
        btnToggleSound.classList.remove('muted');
        btnToggleSound.title = 'Sound Effects: On';
        if (soundIconOn) soundIconOn.classList.remove('hidden');
        if (soundIconOff) soundIconOff.classList.add('hidden');
        if (pill) { pill.textContent = 'On'; pill.classList.add('on'); }
      }
    }

    renderSoundUI();

    if (btnToggleSound) {
      btnToggleSound.addEventListener('click', () => {
        isSoundMuted = !isSoundMuted;
        localStorage.setItem('atmr_drop_sound_muted', isSoundMuted ? 'true' : 'false');
        renderSoundUI();
        if (!isSoundMuted) playChime('copy');
      });
    }
  }

  // --- NATIVE WEB SHARE SHEET TRIGGER ---
  function setupNativeShare() {
    const btnNativeShare = document.getElementById('btn-native-share');
    if (!btnNativeShare) return;

    btnNativeShare.addEventListener('click', async () => {
      const shareUrlInput = document.getElementById('share-direct-url');
      const shareUrl = shareUrlInput ? shareUrlInput.value : window.location.href;
      const pin = activeDropData?.code || 'DROP';

      const shareData = {
        title: `The Daily Drop #${pin}`,
        text: `Pick up files and notes with PIN #${pin} on The Daily Drop`,
        url: shareUrl,
        dialogTitle: `Share Drop #${pin}`
      };

      // 1. Try Capacitor Native Share (Android APK system share sheet)
      if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Share) {
        try {
          await window.Capacitor.Plugins.Share.share(shareData);
          showToast('Shared successfully!');
          return;
        } catch (err) {
          const errMsg = (err && (err.message || err.toString())) || '';
          if (errMsg.toLowerCase().includes('cancel') || errMsg.toLowerCase().includes('abort')) {
            return; // User dismissed share dialog cleanly
          }
          console.warn('Capacitor native share error, falling back:', err);
        }
      }

      // 2. Try Web Share API (Mobile Browsers on HTTPS)
      if (navigator.share) {
        try {
          await navigator.share({
            title: shareData.title,
            text: shareData.text,
            url: shareData.url,
          });
          showToast('Shared successfully!');
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') {
            return; // User dismissed share sheet
          }
          console.warn('navigator.share error, falling back:', err);
        }
      }

      // 3. Fallback: Copy direct URL to clipboard if native share sheet unavailable
      copyShareUrl();
    });
  }

  function copyShareUrl() {
    const input = document.getElementById('share-direct-url');
    if (!input) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(input.value).then(() => {
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
          document.activeElement.blur();
        }
        playChime('copy');
        showToast('Link copied to clipboard!');
      }).catch(() => {
        fallbackCopyInput(input);
      });
    } else {
      fallbackCopyInput(input);
    }
  }

  function fallbackCopyInput(input) {
    input.select();
    try {
      document.execCommand('copy');
      playChime('copy');
      showToast('Link copied to clipboard!');
    } catch (e) {
      showToast('Failed to copy link');
    }
    if (typeof input.blur === 'function') input.blur();
  }

  // --- GLOBAL CLIPBOARD PASTE (SCREENSHOTS, FILES & PINS) ---
  function setupGlobalPaste() {
    window.addEventListener('paste', async (e) => {
      const activeEl = document.activeElement;
      if (activeEl && (activeEl.id === 'input-text' || activeEl.id === 'input-custom-pin')) {
        return; // Allow default textarea/input typing
      }

      const clipboardData = e.clipboardData || window.clipboardData;
      if (!clipboardData) return;

      // Check for pasted images or files (e.g. Snipping Tool screenshots)
      const items = clipboardData.items;
      if (items && items.length > 0) {
        const pastedFiles = [];
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (item.kind === 'file') {
            const f = item.getAsFile();
            if (f) pastedFiles.push(f);
          }
        }
        if (pastedFiles.length > 0) {
          e.preventDefault();
          handleFiles(pastedFiles);
          switchTab('send');
          showToast(`Pasted ${pastedFiles.length} file(s) from clipboard!`);
          playChime('copy');
          return;
        }
      }

      // Check for pasted PIN code or Zero-DB hash outside text areas
      const text = (clipboardData.getData('text') || '').trim();
      if (text) {
        if (text.includes('zdrop=')) {
          e.preventDefault();
          const parsed = parseZeroDbHash(text);
          if (parsed) {
            loadZeroDbDrop(parsed.zdrop, parsed.key, parsed.pin);
            return;
          }
        }

        let pin = '';
        const urlMatch = text.match(/\/([A-Za-z0-9]{4})(?:\/|#|\?|$)/);
        if (urlMatch) pin = urlMatch[1].toUpperCase();
        else if (/^[A-Za-z0-9]{4}$/.test(text)) pin = text.toUpperCase();

        if (pin && pin.length === 4) {
          e.preventDefault();
          switchTab('receive');
          pin.split('').forEach((c, i) => {
            if (pinCells[i]) {
              pinCells[i].value = c;
              pinCells[i].classList.toggle('filled', Boolean(c));
            }
          });
          if (pinClipboardHelper) pinClipboardHelper.classList.add('hidden');
          fetchDropByPin(pin);
        }
      }
    });
  }

  // --- PAGE VISIBILITY MANAGER (PAUSES BACKGROUND POLLING TO SHIELD KV) ---
  function setupVisibilityManager() {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        // User refocused tab: perform an immediate sync check if drop is active
        if (activeDropData && activeDropData.code) {
          startPickupWatcher(activeDropData.code);
        }
      }
    });
  }

  // --- DEVELOPER API KEY MODAL LOGIC ---
  function setupApiModal() {
    const btnOpenApi = document.getElementById('btn-open-api');
    const apiModal = document.getElementById('api-modal');
    const apiOverlay = document.getElementById('api-modal-overlay');
    const btnCloseApi = document.getElementById('btn-api-close');
    const btnGenKey = document.getElementById('btn-generate-api-key');
    const inputKeyName = document.getElementById('input-api-key-name');
    const apiKeyBox = document.getElementById('api-key-active-box');
    const apiKeyDisplay = document.getElementById('api-key-display');
    const apiKeyRate = document.getElementById('api-key-rate-limit');
    const btnCopyKey = document.getElementById('btn-copy-api-key');
    const btnRevokeKey = document.getElementById('btn-revoke-api-key');
    const btnCopyCurl = document.getElementById('btn-copy-curl-example');
    const curlSnippet = document.getElementById('curl-code-snippet');

    if (!btnOpenApi || !apiModal) return;

    const API_KEY_STORAGE = 'atmr_drop_client_api_key';

    function refreshDisplay() {
      const stored = localStorage.getItem(API_KEY_STORAGE);
      if (stored) {
        try {
          const parsed = JSON.parse(stored);
          if (apiKeyDisplay) apiKeyDisplay.textContent = parsed.apiKey;
          if (apiKeyRate) apiKeyRate.textContent = `Rate limit: ${parsed.rateLimit || 120} req/min (${parsed.name || 'Key'})`;
          if (apiKeyBox) apiKeyBox.classList.remove('hidden');
          if (curlSnippet) {
            curlSnippet.textContent = `curl -X POST https://drop.atmr.workers.dev/api/drop \\\n  -H "Authorization: Bearer ${parsed.apiKey}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"text":"Hello from agent!"}'`;
          }
        } catch (e) {
          if (apiKeyBox) apiKeyBox.classList.add('hidden');
        }
      } else {
        if (apiKeyBox) apiKeyBox.classList.add('hidden');
      }
    }

    function openModal() {
      apiModal.classList.add('active');
      apiModal.setAttribute('aria-hidden', 'false');
      refreshDisplay();
    }

    function closeModal() {
      apiModal.classList.remove('active');
      apiModal.setAttribute('aria-hidden', 'true');
    }

    function openExternalDoc(path) {
      openExternalUrl(`https://drop.atmr.workers.dev${path}`);
    }

    const btnViewApiDocs = document.getElementById('btn-view-api-docs');
    const btnViewAgentSpec = document.getElementById('btn-view-agent-spec');

    if (btnViewApiDocs) {
      btnViewApiDocs.addEventListener('click', (e) => {
        e.preventDefault();
        openExternalDoc('/api-docs.html');
      });
    }

    if (btnViewAgentSpec) {
      btnViewAgentSpec.addEventListener('click', (e) => {
        e.preventDefault();
        openExternalDoc('/agent-spec.html');
      });
    }

    btnOpenApi.addEventListener('click', openModal);
    if (btnCloseApi) btnCloseApi.addEventListener('click', closeModal);
    if (apiOverlay) apiOverlay.addEventListener('click', closeModal);

    if (btnGenKey) {
      btnGenKey.addEventListener('click', async () => {
        btnGenKey.disabled = true;
        btnGenKey.textContent = 'Generating...';
        try {
          const name = (inputKeyName?.value || '').trim() || 'My Developer Key';
          const apiUrl = getApiUrl('/api/keys/generate');
          const res = await fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
          });
          const data = await res.json();
          if (data.success && data.apiKey) {
            localStorage.setItem(API_KEY_STORAGE, JSON.stringify(data));
            refreshDisplay();
            showToast('New API Key generated and stored.', 'check');
          } else {
            showToast('Error: ' + (data.error || 'Failed to generate key'), 'error');
          }
        } catch (err) {
          console.error('[API Key Error]', err);
          showToast('Network error generating key: ' + (err.message || 'Check connection'), 'error');
        } finally {
          btnGenKey.disabled = false;
          btnGenKey.textContent = 'Generate New API Key';
        }
      });
    }

    if (btnCopyKey) {
      btnCopyKey.addEventListener('click', () => {
        const stored = localStorage.getItem(API_KEY_STORAGE);
        if (stored) {
          const parsed = JSON.parse(stored);
          copyTextSafe(parsed.apiKey, 'API key copied');
        }
      });
    }

    if (btnRevokeKey) {
      btnRevokeKey.addEventListener('click', async () => {
        const stored = localStorage.getItem(API_KEY_STORAGE);
        if (!stored) return;
        const parsed = JSON.parse(stored);
        const ok = await confirmDialog({
          title: 'Revoke API key?',
          message: 'Any scripts or agents using this key will stop working immediately.',
          confirmLabel: 'Revoke Key',
          danger: true
        });
        if (!ok) return;

        try {
          const apiUrl = getApiUrl('/api/keys/revoke');
          const res = await fetch(apiUrl, {
            method: 'DELETE',
            headers: { 'X-API-Key': parsed.apiKey }
          });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          localStorage.removeItem(API_KEY_STORAGE);
          refreshDisplay();
          showToast('API key revoked', 'check');
        } catch (e) {
          showToast('Failed to revoke key', 'error');
        }
      });
    }

    if (btnCopyCurl && curlSnippet) {
      btnCopyCurl.addEventListener('click', () => {
        copyTextSafe(curlSnippet.textContent, 'cURL example copied');
      });
    }
  }

  // Run on DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();

