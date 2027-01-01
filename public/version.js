// Auto-injected build version & release history
window.APP_VERSION = '2.9.0';

window.APP_CHANGELOG = [
  {
    version: '2.9.0',
    date: 'Jan 1, 2027',
    isLatest: true,
    badge: 'Swipe & PIN Polish',
    highlights: [
      'Mobile Swipe Navigation: Swipe left on Send to jump straight to entering a PIN, and swipe right to return to creating a drop — with live finger tracking, tab scrubbing, haptics, and Android edge-back protection',
      'Sculpted PIN Creation & Share Showcase: Redesigned 4-tile hero Drop Code card, cleaner elevated QR plaque, sleek single-group Share bar, and quieter Send controls'
    ]
  },
  {
    version: '2.8.0',
    date: 'Jan 1, 2027',
    isLatest: false,
    badge: 'Gravity Drop & B2 Speed',
    highlights: [
      'Gravity-True Liquid Water-Drop Animation: When sending a drop, a refractive water orb forms, swallows your individual words and staged files with curved meniscus pull, stretches a pendant neck, and falls naturally downward under gravity',
      'Direct Backblaze B2 Presigned Uploads (5× Faster): Mobile & web apps now stream directly to EU-Central object storage over 4× concurrent presigned PUT streams with zero Worker proxy bottleneck',
      'Instant Upload Start: Skips wasteful client-side gzip compression on PDFs, Office docs, binaries, and files larger than 2 MB'
    ]
  },
  {
    version: '2.7.0',
    date: 'Jan 1, 2027',
    isLatest: false,
    badge: 'Turbo B2 Uploads',
    highlights: [
      'Direct Backblaze B2 Presigned Uploads: Browsers now stream binary chunks directly to EU-Central object storage over parallel SigV4 presigned PUT URLs, eliminating the Worker proxy bottleneck and 99% stall',
      '4x Concurrent Worker Pool & Adaptive Chunking: Multi-file drops and files over 8 MB split cleanly across 4 parallel upload streams with automatic proxy fallback',
      'Instant Upload Start: Skips wasteful client-side whole-file gzip compression on PDFs, Office docs, binaries, and files larger than 2 MB'
    ]
  },
  {
    version: '2.6.0',
    date: 'Jan 1, 2027',
    isLatest: false,
    badge: 'Direct Link QR',
    highlights: [
      'Direct Link QR Mode: When sending only a single URL (no files and no extra text), enable Direct Link QR so scanning the QR code opens that destination directly instead of the Drop UI',
      'Live Share QR Toggle & Scanner Support: Switch between Direct QR and Drop QR right on the Share screen without re-creating the drop, and open scanned external QR links directly in the in-app scanner'
    ]
  },
  {
    version: '2.5.0',
    date: 'Jan 1, 2027',
    isLatest: false,
    badge: 'Liquid Motion',
    highlights: [
      'Liquid Drop Send Animation: When you create a drop, your typed note and attached files physically lift off and merge into a glossy cobalt water droplet that squashes, wobbles, and launches upward with ripples',
      'Liquid Splash Release on Receive: Incoming drops streak down as a water droplet that splashes open with concentric ripples and droplets, bursting your real notes, media cards, and files smoothly into place via FLIP animation',
      'Boot Droplet Splash: Opening Drop animates a falling water droplet into the brand mark with a delicate ripple as the workspace blooms in'
    ]
  },
  {
    version: '2.4.0',
    date: 'Jan 1, 2027',
    isLatest: false,
    badge: 'Motion & UX',
    highlights: [
      'Premium Motion Choreography: Staggered first-load entrance, gliding segmented Send/Receive switcher, tactile PIN pop & validation shake, animated drop-creation ripple & 4-digit slot-reveal, and draw-on Vault checkmark with staggered card entrances',
      'Refined Minimalist Surface: Subtle daylight/graphite depth, top-edge progress hairline during transfers, shimmering button loading states, animated droplet loader badge, and smooth full reduced-motion support'
    ]
  },
  {
    version: '2.3.0',
    date: 'Jan 1, 2027',
    isLatest: false,
    badge: 'Speed & Bulk DL',
    highlights: [
      'Unified Bulk Download Bar: Download all files (images, videos, documents, folders, or mixed drops) in one click as a .zip archive with concurrent fetching, duplicate-name protection, and live progress — or save them individually',
      'Eliminated First-Load Drop Lag: Media gallery cards render immediately with shimmer placeholders while streaming progressively, direct /PIN URLs prefetch in parallel with an instant Vault skeleton, 412 KB of vendor libraries and audio files lazy-load on demand, and Cloudflare D1 query round-trips are halved'
    ]
  },
  {
    version: '2.2.2',
    date: 'Dec 25, 2026',
    isLatest: false,
    badge: 'Mobile Fix',
    highlights: [
      'Fixed Unresponsive Mobile Controls & Receive Tab: In Capacitor Android, Network.addListener() returns a plain listener handle ({ remove }) rather than a Promise — calling .catch() directly threw a TypeError during init() before tabs, upload controls, modals, and back navigation were wired',
      'Hardened Initialization & WebView Compatibility: Isolated every module init with error boundaries, replaced scrollTo({ behavior: "instant" }) with cross-WebView scrollTo(0, 0), and synced aria-selected on Send/Receive tabs'
    ]
  },
  {
    version: '2.2.1',
    date: 'Dec 25, 2026',
    isLatest: false,
    badge: 'Android Fix',
    highlights: [
      'Fixed Android Black Screen on Launch: Removed @capacitor/splash-screen (launchAutoHide: false could block Android 12–16 OnPreDraw forever) and @capacitor/keyboard (inset clash with Capacitor 8 SystemBars)',
      'Proper Android 12+ Launch Theme: Added values-v31/styles.xml with windowSplashScreenBackground, launcher icon, and postSplashScreenTheme plus immediate #F5F6F8 WebView background painting in MainActivity'
    ]
  },
  {
    version: '2.2.0',
    date: 'Dec 25, 2026',
    isLatest: false,
    badge: 'UI/UX Overhaul',
    highlights: [
      'Complete Swiss Minimalist Redesign: Zero-overflow header across 320px–1440px, unified text composer with quick Paste/Clear, single-line Folder/Photo/Voice controls, and calm Light/Dark themes synced to Android',
      'Friction Removal & Custom Dialogs: Replaced all native browser confirm() dialogs with accessible in-app confirmation sheets, added desktop APK QR code popover, Save QR PNG export, and Zero-DB capacity meter',
      'Hardened Android & CI/CD: Added @capacitor/browser, @capacitor/keyboard, @capacitor/network, and @capacitor/splash-screen, HTTPS-only network security config, SHA-256 APK update verification, and GitHub Actions secret-based release signing',
      'Bug Fixes: Fixed Zero-DB share links inside native Android APK, matched chunk uploads by unique file ID instead of filename, restored clean SVG icons in About & Remote Input, and enabled live APK download speed telemetry'
    ]
  },
  {
    version: '2.1.0',
    date: 'Nov 27, 2026',
    isLatest: false,
    badge: 'D1 + Sanity & UX',
    highlights: [
      'Cloudflare D1 + Sanity Asset Backbone: Migrated metadata to Cloudflare D1 SQLite (100x daily write headroom + atomic burn locks) and binary chunk streaming to Sanity CDN (100 GB free storage & bandwidth)',
      'Swiss Light & Pro Graphite Themes: Designed a crisp Apple/Linear-inspired light mode default alongside an optional Graphite dark mode persisted across web and mobile status bar',
      'Chunked E2EE v2 & Zero-Byte Support: Fixed multi-chunk AES-256-GCM encryption overhead, added inline passphrase unlock prompts when #key= is absent, and supported empty files seamlessly',
      'Resilient Transfers & Android Share Fix: Added upload cancellation, automatic chunk retry backoff, object URL leak cleanup, native microphone permission bridge, and >10 MB Android Share Sheet streaming'
    ]
  },
  {
    version: '2.0.43',
    date: 'Oct 1, 2026',
    isLatest: false,
    badge: 'SVG UI & Docs',
    highlights: [
      'Premium Vector SVG UI Overhaul: Removed all emojis across modals, badges, chips, toasts, and headers, upgrading to crisp Lucide vector SVGs with clean geometric alignment',
      'External Browser Documentation: Integrated native browser intent launch for "View REST API Docs" and "View AGENT.md Spec", opening the external system browser seamlessly on mobile and desktop',
      'Polished Edge Toast Feedback: Clean SVG toast icons and dynamic semantic status styling for operations, transfers, and updates'
    ]
  },
  {
    version: '2.0.42',
    date: 'Oct 1, 2026',
    isLatest: false,
    badge: 'Mobile API Fix',
    highlights: [
      'Mobile APK API Key Resolution: Fixed relative URL resolution in native Android WebView ensuring 1-click API key generation and revocation connects to Cloudflare Workers edge seamlessly',
      'Enhanced CORS Headers: Added X-API-Key to allowed CORS preflight headers on Cloudflare Worker',
      'Authenticated Mobile Uploads: Automatic Bearer token header injection for faster drops with 120 req/min quota'
    ]
  },
  {
    version: '2.0.41',
    date: 'Oct 1, 2026',
    isLatest: false,
    badge: 'API & MCP',
    highlights: [
      'Programmatic Developer API: Full REST API key system with Bearer/X-API-Key authentication, 120 req/min rate limits, and verification endpoints',
      'In-App API Key Management: 1-click API key generation, clipboard copying, rate limit inspection, and revocation directly inside web and mobile app',
      'Autonomous AI Agent Integration: Dedicated AGENT.md specification and enhanced Model Context Protocol (MCP) server for Antigravity, Cursor, and Claude Code',
      'Automated In-App APK Self-Updater: Seamless native Android update packaging and Cloudflare KV edge streaming'
    ]
  },
  {
    version: '2.0.40',
    date: 'Sep 15, 2026',
    isLatest: false,
    badge: 'FEATURE',
    highlights: [
      'Direct Mobile APK Download: Prominent web app header download button and mobile banner delivering instant Android APK downloads without confusing PWA install hurdles',
      'Voice Audio Recorder & Instant Drop: Record microphone voice notes directly in the browser/app with animated live waveform, timer, audio preview player, and one-tap drop attachment',
      'Hardened Android Storage & Download Permissions: Dynamic multi-permission prompts across Android 10-14+, automatic app-specific fallback storage immune to scoped storage errors, and direct open-settings link',
      'Native Android Audio Permissions: Configured native Android RECORD_AUDIO permissions and hardware microphone features for seamless in-app audio recording'
    ]
  },
  {
    version: '2.0.2',
    date: 'Sep 9, 2026',
    isLatest: false,
    badge: 'PATCH',
    highlights: [
      'Native Android File Downloader Plugin: Built and registered FileDownloader native Capacitor plugin to handle binary blobs, encrypted downloads, and remote files inside the mobile app',
      'Runtime Storage & Notification Permissions: App now actively checks and prompts for Android external storage (Android ≤ 12) and system download notification permissions (Android 13+)',
      'Direct Saving to Device Downloads: Integrated MediaStore.Downloads for modern Android (API 29+) and public Downloads directory fallback with MediaScanner indexing',
      'System Download Notifications: Integrated Android NotificationManager and DownloadManager with instant completion alerts and one-tap tap-to-open file intents'
    ]
  },
  {
    version: '2.0.1',
    date: 'Sep 5, 2026',
    badge: 'PATCH',
    highlights: [
      'Bulletproof In-App APK Updater: Added automatic "Install unknown apps" permission detection and prompt, internal cache storage immune to Android 11+ scoped storage isolation, explicit URI permissions, and main UI-thread activity execution',
      'WebView DownloadListener: Integrated native DownloadListener in Android WebView so direct APK download links and attachments open cleanly in the system browser/downloader',
      'Direct Browser Download Fallback: Added "Download via Browser" button directly inside the update modal and About App dialog',
      'Zero-KV Hash Drops ("Self-Contained Fragment Drops"): 100% serverless, 0 database writes, infinite daily drops by storing compressed, encrypted payloads in the URL hash fragment',
      '24 MB Max Chunk Engine: Upgraded chunk upload architecture to 24MB chunks, reducing database write operations by ~60%'
    ]
  },
  {
    version: '2.0.0',
    date: 'Sep 5, 2026',
    badge: 'MAJOR',
    highlights: [
      'Zero-KV Hash Drops ("Self-Contained Fragment Drops"): 100% serverless, 0 database writes, infinite daily drops by storing compressed, encrypted payloads in the URL hash fragment (#zdrop=...&k=...&p=...)',
      '24 MB Max Chunk Engine: Upgraded chunk upload architecture from 10MB to 24MB chunks (KV 25MB limit), reducing database write operations by ~60% on large files',
      'Native Browser Gzip Streaming: Client-side CompressionStream and DecompressionStream automatically compress data before upload and unpack seamlessly on retrieval',
      'Worst-Case Resilient Architecture: Deep multi-pass stress tested against corrupted payloads, edge boundaries, rate limits, and network dropouts'
    ]
  },
  {
    version: '1.0.44',
    date: 'Aug 28, 2026',
    highlights: [
      'Native Notification/Status Bar Restoration: Installed @capacitor/status-bar, configured fitsSystemWindows, solid #07080b bar, and light system icons to prevent app blending with notifications',
      'Non-Overlaid System Insets: Set overlaysWebView=false and safe-area clearance so app header and content render strictly below the status bar',
      'Fluid Vertical Touch Scrolling: Preserved 100% natural, smooth vertical touch drag gestures across Android APK and mobile browsers',
      'Native Android System Share Sheet: Full OS share dialog integration (@capacitor/share) with seamless fallback'
    ]
  },
  {
    version: '1.0.43',
    date: 'Aug 28, 2026',
    highlights: [
      'Fluid Vertical Touch Scrolling: Removed nested overflow boundaries and touch-action locks, restoring 100% natural, smooth vertical touch drag gestures across Android APK and mobile browsers',
      'Native Android System Share Sheet: Integrated @capacitor/share plugin to trigger the full OS share dialog (WhatsApp, Messages, Bluetooth, etc.) instead of fallback clipboard copy',
      'Mobile Viewport Lockdown: Rigid viewport scale locking and input font-size normalization to completely eliminate auto-zooming',
      'Fluid Mobile Share Sheet: Responsive 2-column action buttons (Copy Link & System Share) preventing horizontal card overflow'
    ]
  },
  {
    version: '1.0.42',
    date: 'Aug 28, 2026',
    highlights: [
      'Native Android System Share Sheet: Integrated @capacitor/share plugin to trigger the full OS share dialog (WhatsApp, Messages, Bluetooth, etc.) instead of fallback clipboard copy',
      'Mobile Viewport Lockdown: Rigid viewport scale locking and input font-size normalization to completely eliminate auto-zooming',
      'Fluid Mobile Share Sheet: Responsive 2-column action buttons (Copy Link & System Share) preventing horizontal card overflow',
      'Horizontal Panning Lockdown: Eliminated unintended left/right screen displacement and overscroll on Android APK WebView'
    ]
  },
  {
    version: '1.0.41',
    date: 'Aug 28, 2026',
    highlights: [
      'Mobile Viewport Lockdown: Rigid viewport scale locking and input font-size normalization to completely eliminate auto-zooming',
      'Fluid Mobile Share Sheet: Responsive 2-column action buttons (Copy Link & System Share) preventing horizontal card overflow',
      'Horizontal Panning Lockdown: Eliminated unintended left/right screen displacement and overscroll on Android APK WebView',
      'Virtual Keyboard Dismissal: Automatic input blur and viewport scroll reset upon drop creation and screen transitions'
    ]
  },
  {
    version: '1.0.40',
    date: 'Aug 27, 2026',
    highlights: [
      'Zero-List KV Architecture: Completely eliminated KV.list() calls, keeping daily usage well below 1% of Cloudflare limits',
      'Directional Mailbox WebRTC: Isolated to_receiver and to_sender keys completely eliminate cross-peer write collisions',
      'Optimized Trickle ICE: 300ms candidate debounce balances ultra-fast peer connection with minimal KV writes',
      'Adaptive Polling & Smart Timeout: Automatic polling termination upon P2P connection or drop pickup'
    ]
  },
  {
    version: '1.0.39',
    date: 'Aug 24, 2026',
    highlights: [
      'Interactive Media & Video Showcase in Vault with inline previews, format tags, and full-screen lightbox playback',
      'Native Android hardware/gesture back button interception with modal dismissal and double-tap exit protection',
      'Haptic vibration feedback on touch actions and full safe-area insets support for notched & edge-to-edge displays',
      'Refined mobile video staging chips and fluid viewport containment preventing layout shifts'
    ]
  },
  {
    version: '1.0.38',
    date: 'Aug 24, 2026',
    highlights: [
      'Comprehensive UI/UX polish across Desktop, Mobile Web, and Android APK',
      'Native-only non-intrusive update management with live in-app download progress',
      'Universal file & photo inspector lightbox with high-res zoom, pan, and code syntax viewer',
      'Zero-knowledge AES-256-GCM encryption with vanity 4-character room codes and crisp vector QR generation'
    ]
  },
  {
    version: '1.0.35',
    date: 'Aug 23, 2026',
    highlights: [
      'Reintegrated instant vector SVG QR Code generation on drop creation for fast cross-device pairing',
      'Dual-mode QR scanning: phone cameras open direct link directly, in-app scanner auto-extracts PIN & E2EE key',
      'Universal PIN paste handler with automatic URL stripping, hash PIN decoding, and auto-fetching',
      'Remapped & elevated upload quick-actions bar: prominent Upload Folder & Take Photo buttons'
    ]
  },
  {
    version: '1.0.34',
    date: 'Aug 22, 2026',
    highlights: [
      'Remapped & elevated upload quick-actions bar: prominent Upload Folder & Take Photo buttons',
      'Sender-Only Deletion security: drop receivers can no longer delete drops; only creators retain burn access',
      'Universal in-browser file & image inspector lightbox with full-res zoom/pan and code line numbers',
      'Dedicated Help & System Info (? button) modal with complete feature guide and dynamic changelog'
    ]
  },
  {
    version: '1.0.30',
    date: 'Aug 21, 2026',
    highlights: [
      'Up to 10 GB high-capacity file transfers with dynamic chunking and extended TTLs (up to 24h)',
      'Zero-knowledge client-side E2EE using military-grade AES-256-GCM and cryptographic URL fragments',
      'WebRTC P2P direct local LAN transfers for high-speed device-to-device sharing',
      'Dedicated Vault History modal with status tracking and offline cache'
    ]
  },
  {
    version: '1.0.28',
    date: 'Aug 21, 2026',
    highlights: [
      'In-App native APK self-updater with live speed progress bar and download stats',
      'Camera QR Code viewfinder scanner for instant code-free drop pairing',
      'Live dynamic countdown timers with minute/second synchronization and expiration toasts',
      'Burn-after-reading auto-destruct trigger with confirmation protection'
    ]
  },
  {
    version: '1.0.21',
    date: 'Aug 20, 2026',
    highlights: [
      'Direct URL routing (/ABCD) with immediate automatic payload pickup',
      'Intelligent text detection with automatic URL linkification and rich note cards',
      'Preserved Send state across tab switching and session reloads'
    ]
  },
  {
    version: '1.0.0',
    date: 'Aug 18, 2026',
    highlights: [
      'Initial release of Drop on Cloudflare Workers & KV with 4-digit PIN system',
      'Multi-file drag and drop, client-side ZIP generator, and clipboard integrations'
    ]
  }
];

// Sanitize any zero-width / format characters that may have leaked in from generation.
(function sanitizeChangelog() {
  const ZERO_WIDTH = /[\u200B-\u200D\uFEFF\u2060]/g;
  if (typeof window !== 'undefined' && Array.isArray(window.APP_CHANGELOG)) {
    for (const entry of window.APP_CHANGELOG) {
      if (Array.isArray(entry.highlights)) {
        entry.highlights = entry.highlights.map((h) =>
          typeof h === 'string' ? h.replace(ZERO_WIDTH, '') : h
        );
      }
    }
  }
})();
