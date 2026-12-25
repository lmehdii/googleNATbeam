import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { ANDROID_PROJECT_FILES, buildAndroidProjectZipBytes } from './androidProject';
import { fromBase64Url, unpackBinaryChunk } from '../core/protocol';

test('Android project ZIP is valid and includes LAN-first discovery, Hotspot local server, offline web UI, CI, and tests', () => {
  const bytes = buildAndroidProjectZipBytes();
  assert.ok(bytes.byteLength > 25_000, 'ZIP should be non-trivial');

  const files = unzipSync(bytes);
  const paths = Object.keys(files);
  assert.equal(paths.length, ANDROID_PROJECT_FILES.length);
  assert.equal(paths.length, 45);

  const required = [
    '.github/workflows/android-build.yml',
    '.gitignore',
    'README.md',
    'settings.gradle.kts',
    'build.gradle.kts',
    'gradle.properties',
    'gradle/libs.versions.toml',
    'gradle/wrapper/gradle-wrapper.properties',
    'app/build.gradle.kts',
    'app/proguard-rules.pro',
    'app/src/main/AndroidManifest.xml',
    'app/src/main/assets/offline_index.html',
    'app/src/main/res/values/strings.xml',
    'app/src/main/res/values/colors.xml',
    'app/src/main/res/values/themes.xml',
    'app/src/main/res/xml/network_security_config.xml',
    'app/src/main/res/drawable/ic_launcher_background.xml',
    'app/src/main/res/drawable/ic_launcher_foreground.xml',
    'app/src/main/res/drawable/ic_stat_natbeam.xml',
    'app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml',
    'app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml',
    'app/src/main/java/com/natbeam/app/NatBeamApp.kt',
    'app/src/main/java/com/natbeam/app/model/NatBeamModels.kt',
    'app/src/main/java/com/natbeam/app/crypto/NatBeamCrypto.kt',
    'app/src/main/java/com/natbeam/app/crypto/NatBeamProtocolV3.kt',
    'app/src/main/java/com/natbeam/app/protocol/NatBeamProtocol.kt',
    'app/src/main/java/com/natbeam/app/storage/SecureSettingsStore.kt',
    'app/src/main/java/com/natbeam/app/storage/TempTransferStorage.kt',
    'app/src/main/java/com/natbeam/app/signaling/WebTorrentTrackerClient.kt',
    'app/src/main/java/com/natbeam/app/discovery/LanDiscoveryManager.kt',
    'app/src/main/java/com/natbeam/app/discovery/LanBeaconDiscovery.kt',
    'app/src/main/java/com/natbeam/app/discovery/HotspotManager.kt',
    'app/src/main/java/com/natbeam/app/transport/DirectLanTransport.kt',
    'app/src/main/java/com/natbeam/app/transport/LocalWebServer.kt',
    'app/src/main/java/com/natbeam/app/transport/WebRtcTransportManager.kt',
    'app/src/main/java/com/natbeam/app/service/TransferForegroundService.kt',
    'app/src/main/java/com/natbeam/app/ui/QrCodeGenerator.kt',
    'app/src/main/java/com/natbeam/app/ui/QrScannerScreen.kt',
    'app/src/main/java/com/natbeam/app/ui/NatBeamTheme.kt',
    'app/src/main/java/com/natbeam/app/ui/NatBeamViewModel.kt',
    'app/src/main/java/com/natbeam/app/ui/NatBeamScreen.kt',
    'app/src/main/java/com/natbeam/app/ui/MainActivity.kt',
    'app/src/test/java/com/natbeam/app/NatBeamProtocolTest.kt',
    'app/src/test/java/com/natbeam/app/NatBeamInteropTest.kt',
    'app/src/test/java/com/natbeam/app/NatBeamProtocolV3Test.kt',
  ];

  for (const req of required) {
    assert.ok(files[req], `Missing required file in ZIP: ${req}`);
    const content = strFromU8(files[req]);
    assert.ok(content.trim().length > 0, `File is empty: ${req}`);
    assert.equal(content.includes('undefined'), false, `Unexpected 'undefined' in ${req}`);
  }

  // Wi-Fi Direct must be completely removed from the Android project
  assert.equal(Boolean(files['app/src/main/java/com/natbeam/app/discovery/WifiDirectManager.kt']), false);
  for (const file of ANDROID_PROJECT_FILES) {
    assert.equal(/wifiDirect|WifiDirect|WIFI_DIRECT|wifi_direct|wifi\.direct/i.test(file.content), false, `Found Wi-Fi Direct leftover in ${file.path}`);
  }

  const workflow = strFromU8(files['.github/workflows/android-build.yml']);
  assert.ok(workflow.includes('gradle/actions/setup-gradle@v4'));
  assert.ok(workflow.includes('gradle testDebugUnitTest'));
  assert.ok(workflow.includes('gradle assembleDebug'));
  assert.ok(workflow.includes('actions/upload-artifact@v4'));
  assert.ok(workflow.includes('concurrency:'));
  assert.ok(workflow.includes('latest-debug'));
  assert.ok(workflow.includes('GITHUB_STEP_SUMMARY'));
  assert.ok(workflow.includes('natbeam.fastDebugAbi'));
  assert.ok(workflow.includes('qrencode'));
  assert.ok(workflow.includes('steps.keystore.outputs.enabled'));
  assert.equal(workflow.includes('(`$APK_ABI`)'), false, 'Backticks in bash double quotes must be escaped');
  for (const line of workflow.split('\n')) {
    if (/^\s*if:/.test(line)) {
      assert.equal(line.includes('secrets.'), false, `GitHub Actions forbids secrets in if: (${line.trim()})`);
    }
  }

  const manifest = strFromU8(files['app/src/main/AndroidManifest.xml']);
  assert.ok(manifest.includes('android.permission.CHANGE_NETWORK_STATE'));

  const appGradle = strFromU8(files['app/build.gradle.kts']);
  assert.ok(appGradle.includes('https://lmehdi.netlify.app/'));
  assert.ok(appGradle.includes('natbeam.fastDebugAbi'));
  assert.ok(appGradle.includes('testImplementation(libs.org.json)'));
});

test('generated Kotlin files have balanced braces, no escaped interpolation leaks, no legacy t discriminator, and no raw newlines in joinToString', () => {
  for (const file of ANDROID_PROJECT_FILES) {
    if (!file.path.endsWith('.kt')) continue;
    assert.equal(
      file.content.includes('\\${'),
      false,
      `Found broken escaped interpolation in ${file.path}`,
    );
    assert.equal(
      file.content.includes('joinToString("\n")'),
      false,
      `Found literal newline inside joinToString in ${file.path}`,
    );
    const open = (file.content.match(/\{/g) || []).length;
    const close = (file.content.match(/\}/g) || []).length;
    assert.equal(open, close, `Unbalanced braces in ${file.path}: ${open} vs ${close}`);
    assert.equal(
      file.content.includes('.put("t",'),
      false,
      `Found legacy control discriminator .put("t", ...) in ${file.path} — must use "kind"`,
    );
    assert.equal(
      file.content.includes('optString("t"'),
      false,
      `Found legacy control discriminator optString("t"...) in ${file.path} — must use "kind"`,
    );
  }
});

test('critical Android 14/15, LAN-first race, Hotspot HTTP/WS server, WebRTC backpressure, and UX safety invariants hold', () => {
  const byPath = (p: string) => {
    const f = ANDROID_PROJECT_FILES.find((item) => item.path === p);
    assert.ok(f, `Missing ${p}`);
    return f.content;
  };

  // WebRTC backpressure must NOT re-register observer inside sendBinaryWithBackpressure
  const rtc = byPath('app/src/main/java/com/natbeam/app/transport/WebRtcTransportManager.kt');
  const sendIdx = rtc.indexOf('suspend fun sendBinaryWithBackpressure');
  assert.ok(sendIdx > 0);
  const sendSlice = rtc.slice(sendIdx, rtc.indexOf('suspend fun createOfferAndWaitIce'));
  assert.equal(sendSlice.includes('registerObserver'), false, 'sendBinaryWithBackpressure must not overwrite observer');
  assert.ok(rtc.includes('createAnswerAndWaitIce'));
  assert.ok(rtc.includes('setRemoteAnswer'));
  assert.ok(rtc.includes('extractStats'));

  // NSD acquires & releases MulticastLock + UDP HMAC beacon uses HmacSHA256
  const lan = byPath('app/src/main/java/com/natbeam/app/discovery/LanDiscoveryManager.kt');
  assert.ok(lan.includes('acquireMulticastLock()'));
  assert.ok((lan.match(/acquireMulticastLock\(\)/g) || []).length >= 3);

  const cryptoKt = byPath('app/src/main/java/com/natbeam/app/crypto/NatBeamCrypto.kt');
  assert.ok(cryptoKt.includes('HmacSHA256'));

  const beacon = byPath('app/src/main/java/com/natbeam/app/discovery/LanBeaconDiscovery.kt');
  assert.ok(beacon.includes('239.255.77.77'));
  assert.ok(beacon.includes('LAN_BEACON_PORT'));

  // Offline Hotspot manager & LocalWebServer
  const hs = byPath('app/src/main/java/com/natbeam/app/discovery/HotspotManager.kt');
  assert.ok(hs.includes('startLocalOnlyHotspot'));
  assert.ok(hs.includes('WifiNetworkSpecifier'));
  assert.ok(hs.includes('detectHotspotIpv4Address'));
  assert.ok(hs.includes('openSystemHotspotSettings'));

  const ws = byPath('app/src/main/java/com/natbeam/app/transport/LocalWebServer.kt');
  assert.ok(ws.includes('258EAFA5-E914-47DA-95CA-C5AB0DC85B11'));
  assert.ok(ws.includes('offline_index.html'));
  assert.ok(ws.includes('Sec-WebSocket-Accept'));

  // Android 14/15 foreground service safety
  const fgs = byPath('app/src/main/java/com/natbeam/app/service/TransferForegroundService.kt');
  assert.ok(fgs.includes('ServiceCompat.startForeground'));
  assert.ok(fgs.includes('FOREGROUND_SERVICE_TYPE_DATA_SYNC'));
  assert.ok(fgs.includes('override fun onTimeout'));
  assert.ok(fgs.includes('R.drawable.ic_stat_natbeam'));

  // ViewModel full wiring
  const vm = byPath('app/src/main/java/com/natbeam/app/ui/NatBeamViewModel.kt');
  assert.ok(vm.includes('encryptControlEnvelope') && vm.includes('decryptControlEnvelope'));
  assert.ok(vm.includes('verifyAndExportAtomically'));
  assert.ok(vm.includes('ConnectivityManager.NetworkCallback'));
  assert.ok(vm.includes('LAN_HEAD_START_MS'));
  assert.ok(vm.includes('startOfflineHotspot'));
  assert.ok(vm.includes('handleHotspotAppJoin'));
  assert.ok(vm.includes('TransportKind.HOTSPOT_WS'));
  assert.ok(vm.includes('.put("kind",'));
  assert.ok(vm.includes('optString("kind"'));
  assert.ok(vm.includes('"totalChunks"'));
  assert.ok(vm.includes('"chunkSize"'));
  assert.ok(vm.includes('inferChunkSize'));
  assert.ok(vm.includes('isReceiveComplete'));
  assert.ok(vm.includes('put("verified",'));
  assert.ok(vm.includes('put("mode",'));
  assert.ok(vm.includes('sha.reset()'));
  assert.ok(vm.includes('roomSetupJob = viewModelScope.launch(Dispatchers.IO)'));
  assert.ok(vm.includes('onLanReady'));

  // QR scanner lifecycle teardown safety (prevents RejectedExecutionException / closed ML Kit detector crash)
  const scanner = byPath('app/src/main/java/com/natbeam/app/ui/QrScannerScreen.kt');
  assert.ok(scanner.includes('clearAnalyzer()'));
  assert.ok(scanner.includes('unbindAll()'));
  assert.ok(scanner.includes('inFlightScans'));
  assert.ok(scanner.includes('closeScannerIfIdle()'));
  assert.ok(scanner.includes('mainExecutor.execute'));

  // Protocol v3 hardening invariants across DirectLanTransport, SecureSettingsStore, and ViewModel
  const lanTcp = byPath('app/src/main/java/com/natbeam/app/transport/DirectLanTransport.kt');
  assert.ok(lanTcp.includes('bind(InetSocketAddress(preferredPort))'));
  assert.ok(ws.includes('bind(InetSocketAddress(preferredPort))'));
  assert.ok(lanTcp.includes('TYPE_V3_CONTROL'));
  assert.ok(lanTcp.includes('TYPE_V3_BINARY'));
  assert.ok(lanTcp.includes('setSessionContext'));
  assert.equal(lanTcp.includes('if (key !== roomKey)'), false, 'DirectLanTransport must not silently fall back to roomKey');

  const secureStore = byPath('app/src/main/java/com/natbeam/app/storage/SecureSettingsStore.kt');
  assert.ok(secureStore.includes('migrateAndScrubLegacyFallbackPrefs'));
  assert.ok(secureStore.includes('legacy.edit().clear().apply()'));
  assert.ok(secureStore.includes('isSecureStorageAvailable'));

  assert.ok(vm.includes('sendHsInit'));
  assert.ok(vm.includes('handleV3HandshakeMessage'));
  assert.ok(vm.includes('encryptControlV3Envelope'));
  assert.ok(vm.includes('decryptControlV3Envelope'));
  assert.ok(vm.includes('setSessionContext'));
  assert.ok(vm.includes('v3Ctx?.zero()'));
  assert.equal(vm.includes('handlePairInit'), false, 'Legacy handlePairInit must be removed');

  const v3Test = byPath('app/src/test/java/com/natbeam/app/NatBeamProtocolV3Test.kt');
  assert.ok(v3Test.includes('539fd896530101a474e23da24a54e6df'));
  assert.ok(v3Test.includes('a01da1e07575b5ba833a1e83cd4855376d430e3815c8b36e87e77d6ece044599'));
  assert.ok(v3Test.includes('"4890"'));

  // Compose UI parity & security rules
  const screen = byPath('app/src/main/java/com/natbeam/app/ui/NatBeamScreen.kt');
  assert.ok(screen.includes('OfflineHotspotCard'));
  assert.ok(screen.includes('DirectHandshakeCard'));
  assert.ok(screen.includes('TransfersCard'));
  assert.ok(screen.includes('SharedClipboardCard'));
  assert.ok(screen.includes('PeersCard'));
  assert.ok(screen.includes('TrackersCard'));
  assert.ok(screen.includes('SettingsBottomSheet'));
  assert.ok(screen.includes('Request to join again'));
  assert.equal(screen.includes('New Room'), false, 'Must not include New Room button');
  assert.equal(screen.includes('Save HTML'), false, 'Must not include Save HTML button');
  assert.equal(screen.includes('roomKeyB64u'), false, 'Must never render raw #k= key on screen');

  // Shared cross-platform interop test fixture parity
  const interopTest = byPath('app/src/test/java/com/natbeam/app/NatBeamInteropTest.kt');
  assert.ok(interopTest.includes('TEST_KEY_B64U'));
  assert.ok(interopTest.includes('CHUNK_PACKET_B64U'));

  // Path-traversal guard on temp transfer files
  const storage = byPath('app/src/main/java/com/natbeam/app/storage/TempTransferStorage.kt');
  assert.ok(storage.includes('safeId('));
});

test('bundled offline_index.html is 100% self-contained and its pure-JS @noble crypto decrypts shared WebCrypto fixtures without crypto.subtle', () => {
  const asset = ANDROID_PROJECT_FILES.find((f) => f.path === 'app/src/main/assets/offline_index.html');
  assert.ok(asset, 'Missing offline_index.html');
  const html = asset.content;

  // Must not load external scripts or stylesheets
  assert.equal(/<script[^>]+src=|<link[^>]+href=/i.test(html), false, 'offline_index.html must not depend on external assets');
  assert.equal(html.includes('crypto.subtle'), false, 'offline_index.html must use @noble pure-JS crypto over plain HTTP');
  assert.equal(html.includes('Math.random'), false, 'Must never use Math.random() for crypto/IDs');
  assert.ok(html.includes('NATBeam-v3-transcript'), 'offline_index.html must use Protocol v3 transcript');
  assert.ok(html.includes('nb3|i2r|ctrl|key'), 'offline_index.html must derive Protocol v3 directional keys');
  assert.ok(html.includes('packChunkV3') && html.includes('decControlV3'));
  assert.equal(html.includes('pair:init'), false, 'Legacy one-way pair:init must be replaced with Protocol v3 mutual auth');
  assert.equal(html.includes('pair:ack'), false, 'Legacy one-way pair:ack must be replaced with Protocol v3 mutual auth');

  // Extract first inline <script> (the bundled @noble IIFE) and execute it without crypto.subtle
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'Missing bundled @noble script tag');
  const sandbox: Record<string, unknown> = {
    crypto: { getRandomValues: (arr: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(arr) },
    Uint8Array,
    DataView,
    ArrayBuffer,
    Error,
    TypeError,
    RangeError,
    Math,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(scriptMatch[1], sandbox);
  const noble = sandbox.NatBeamNoble as {
    gcm: (k: Uint8Array, iv: Uint8Array, aad?: Uint8Array) => {
      encrypt: (p: Uint8Array) => Uint8Array;
      decrypt: (c: Uint8Array) => Uint8Array;
    };
    sha256: (b: Uint8Array) => Uint8Array;
    p256: {
      verify: (sig: Uint8Array, msg: Uint8Array, pub: Uint8Array, opts?: { prehash?: boolean; lowS?: boolean }) => boolean;
    };
  };
  assert.ok(noble, 'NatBeamNoble global should exist');
  assert.equal(typeof noble.gcm, 'function', 'NatBeamNoble.gcm should be a function');
  assert.equal(typeof noble.sha256, 'function', 'NatBeamNoble.sha256 should be a function');
  assert.equal(typeof noble.p256?.verify, 'function', 'NatBeamNoble.p256.verify should be a function');

  const key = fromBase64Url('DRQbIikwNz5FTFNaYWhvdn2Ei5KZoKeutbzDytHY3-Y');
  const offerEnv = JSON.parse(
    '{"_wt":{"iv":"HyIlKCsuMTQ3Oj1A","ct":"ZC1bgx__bQq_Jrk2os9ZnT7KRdGXfo0Iu2mLMG2aY0RxvqzwrHTYcaJov3QatDc57fmos_28EnzGJsuOq8OgnBEDQta7vvUwSTw82qFJPzasKytdlEECCNIbpbXVdOc32lawBi0O8F4MImneNorr6vwBXl8bHuyWSWXBckGcDVj_m4N161FIX8C_u-GsYtiTxBD5VpI8ozgO3MROdrChy02V4rEHh67UbzUgxrgLuhxyVdJAAsOoO9LnS6pjLtwwkYX4mlIvKA"}}',
  ) as { _wt: { iv: string; ct: string } };
  const offerPlain = noble.gcm(key, fromBase64Url(offerEnv._wt.iv)).decrypt(fromBase64Url(offerEnv._wt.ct));
  const offer = JSON.parse(new TextDecoder().decode(offerPlain)) as { kind: string; totalChunks: number; chunkSize: number };
  assert.equal(offer.kind, 'file:offer');
  assert.equal(offer.totalChunks, 3);
  assert.equal(offer.chunkSize, 65280);

  const enc = new TextEncoder();
  const chunk = unpackBinaryChunk(
    fromBase64Url('DnhmZXItaW50ZXJvcC0xAAAAAlpbXF1eX2BhYmNkZV1ieCGZ-oyRFgLLX-jTQeRNpgN8H6C3LicGky8NCod0n6oKfEgPjin_GbSLizGaIyXw-QHH62FRoEh2vPcYPQ'),
  );
  const aad = enc.encode(`natbeam-chunk-v2|${chunk.id}|${chunk.idx}`);
  const chunkPlain = noble.gcm(key, chunk.iv, aad).decrypt(chunk.ct);
  assert.equal(new TextDecoder().decode(chunkPlain), 'NATBeam cross-platform binary chunk 0123456789!');
  assert.throws(() => noble.gcm(key, chunk.iv, enc.encode(`natbeam-chunk-v2|${chunk.id}|99`)).decrypt(chunk.ct));

  // Verify ECDSA P-256 signature from WebCrypto approved envelope
  const approvedEnv = JSON.parse(
    '{"_wt":{"iv":"Cw4RFBcaHSAjJiks","ct":"vbFS8P_Ot2_58P9khbhDAhkaEaT_I9r7OsdaU6Erir0D1B6VuZcID9Yfe1wUGS9vKLZY8Wm5ualGeRhNVZvbFvv6uRmrk_kM_m53ANZEpL_btfZ5GKOmxr5a14BFfGo7d7EK_t4ehIvJdS14GvkGx4gBZ7ona22pGkl3MEan8paDLPNsvw6PIL-XVWC0cIgFU1V7GRC159NBXT-DV9OOggD5SD8U4o-1kdulvKDF5mQ5ie_1PvDmhwUt9a0iUQhm-6nA7hJjzH3NUQrnxTrD_ojFhuRhEdu5n8eHJoz8FA2D-6m6jn-LK60WL5BI0f8WXWtT5NP7rr4G3iHLEy3nUXdWENuZjs13geWp-e1Ln22aOhtgicyr4K9Q1eBAsL6Dph1Kb2T8lXT51rKvW9DFDuEOFxeTV1CRrJ8d4hc4xysC1CPM5SuIKVtShdD74-X6MDADi8ejbWpq1N6Ko4G-fELi8Gw3DwWeePV9wy7s4GcsYfvM2nuUsMYp4txN0KTP2VCUzG3JGm8CF8NDvNmjChs"}}',
  ) as { _wt: { iv: string; ct: string } };
  const approvedPlain = noble.gcm(key, fromBase64Url(approvedEnv._wt.iv)).decrypt(fromBase64Url(approvedEnv._wt.ct));
  const approved = JSON.parse(new TextDecoder().decode(approvedPlain)) as {
    room: string; hostPub: string; targetInstanceId: string; seq: number; issuedAt: number; sig: string;
  };
  const msgBytes = enc.encode(`natbeam-host-v2|host:approved|${approved.room}|${approved.hostPub}|${approved.targetInstanceId}|${approved.seq}|${approved.issuedAt}`);
  assert.equal(
    noble.p256.verify(fromBase64Url(approved.sig), msgBytes, fromBase64Url(approved.hostPub), { prehash: true, lowS: false }),
    true,
  );

  const hHex = Array.from(noble.sha256(new Uint8Array()), (b) => b.toString(16).padStart(2, '0')).join('');
  assert.equal(hHex, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('materialized android/ directory and root .github/workflows/android-build.yml stay in sync with ZIP sources', () => {
  const rootWorkflow = fs.readFileSync('.github/workflows/android-build.yml', 'utf8');
  assert.ok(rootWorkflow.includes('working-directory: android'));
  assert.ok(rootWorkflow.includes('path: android/dist/NATBeam-debug.apk'));
  assert.ok(rootWorkflow.includes('files: android/dist/NATBeam-debug.apk'));
  assert.ok(rootWorkflow.includes('steps.keystore.outputs.enabled'));
  assert.equal(rootWorkflow.includes('(`$APK_ABI`)'), false);
  for (const line of rootWorkflow.split('\n')) {
    if (/^\s*if:/.test(line)) {
      assert.equal(line.includes('secrets.'), false, `GitHub Actions forbids secrets in if: (${line.trim()})`);
    }
  }

  for (const file of ANDROID_PROJECT_FILES) {
    if (file.path === '.github/workflows/android-build.yml') continue;
    const diskPath = path.join('android', file.path);
    assert.ok(fs.existsSync(diskPath), `Missing materialized file: ${diskPath}`);
    assert.equal(fs.readFileSync(diskPath, 'utf8'), file.content, `Drifted file: ${diskPath}`);
  }
});
