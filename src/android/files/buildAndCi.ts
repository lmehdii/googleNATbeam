import type { AndroidProjectFile } from './types';

export const BUILD_AND_CI_FILES: AndroidProjectFile[] = [
  {
    path: '.github/workflows/android-build.yml',
    category: 'ci',
    summary: 'CI/CD workflow: runs unit tests, builds fast arm64/universal debug & optional signed release APKs, publishes rolling latest-debug release with QR code for instant phone install',
    content: `name: Build NATBeam Android

on:
  push:
    branches: [ main, master ]
    tags: [ "v*" ]
  pull_request:
    branches: [ main, master ]
  workflow_dispatch:
    inputs:
      abi:
        description: "Debug APK architecture (arm64-v8a is ~3x smaller and faster)"
        required: false
        default: "arm64-v8a"
        type: choice
        options:
          - arm64-v8a
          - all
      run_tests:
        description: "Run Kotlin unit tests before building"
        required: false
        default: true
        type: boolean

concurrency:
  group: android-build-\${{ github.ref }}
  cancel-in-progress: true

permissions:
  contents: write

jobs:
  build:
    name: Test & Build APK
    runs-on: ubuntu-latest

    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Set up JDK 17 (Temurin)
        uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: "17"

      - name: Set up Gradle 8.11.1
        uses: gradle/actions/setup-gradle@v4
        with:
          gradle-version: "8.11.1"
          cache-read-only: false

      - name: Run Kotlin unit tests
        if: \${{ github.event_name != 'workflow_dispatch' || inputs.run_tests }}
        run: gradle testDebugUnitTest --no-daemon --stacktrace

      - name: Build Debug APK
        env:
          REQUESTED_ABI: \${{ inputs.abi || 'arm64-v8a' }}
          IS_TAG: \${{ startsWith(github.ref, 'refs/tags/v') }}
        run: |
          ABI_ARG=""
          if [ "$IS_TAG" != "true" ] && [ "$REQUESTED_ABI" != "all" ]; then
            ABI_ARG="-Pnatbeam.fastDebugAbi=$REQUESTED_ABI"
          fi
          gradle assembleDebug --no-daemon --stacktrace $ABI_ARG
          mkdir -p dist
          cp app/build/outputs/apk/debug/*.apk dist/NATBeam-debug.apk
          ls -lh dist/NATBeam-debug.apk

      - name: Upload Debug APK artifact
        uses: actions/upload-artifact@v4
        with:
          name: NATBeam-debug-apk
          path: dist/NATBeam-debug.apk
          if-no-files-found: error

      - name: Upload test report (if failed)
        if: failure()
        uses: actions/upload-artifact@v4
        with:
          name: NATBeam-unit-test-report
          path: app/build/reports/tests/

      - name: Publish rolling latest-debug release (for instant phone install / Obtainium)
        if: \${{ github.event_name == 'push' && (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/master') || github.event_name == 'workflow_dispatch' }}
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git tag -f latest-debug
          git push -f origin latest-debug

      - name: Attach NATBeam-debug.apk to latest-debug release
        if: \${{ github.event_name == 'push' && (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/master') || github.event_name == 'workflow_dispatch' }}
        uses: softprops/action-gh-release@v2
        with:
          tag_name: latest-debug
          target_commitish: \${{ github.sha }}
          name: "Latest Debug Build (#\${{ github.run_number }})"
          body: "Automated debug APK from commit \`\${{ github.sha }}\` (run #\${{ github.run_number }}). Point **Obtainium** at this repository (with Pre-releases enabled) for one-tap updates."
          prerelease: true
          make_latest: "false"
          files: dist/NATBeam-debug.apk

      - name: Write direct download link & QR code to Job Summary
        if: \${{ github.event_name == 'push' && (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/master') || github.event_name == 'workflow_dispatch' }}
        env:
          APK_URL: "https://github.com/\${{ github.repository }}/releases/download/latest-debug/NATBeam-debug.apk"
          RELEASE_URL: "https://github.com/\${{ github.repository }}/releases/tag/latest-debug"
          APK_ABI: \${{ startsWith(github.ref, 'refs/tags/v') && 'universal' || (inputs.abi || 'arm64-v8a') }}
        run: |
          APK_SIZE=$(du -h dist/NATBeam-debug.apk | cut -f1)
          {
            echo "## NATBeam Debug APK Ready"
            echo ""
            echo "- **Direct APK download (no ZIP):** [$APK_URL]($APK_URL)"
            echo "- **Release page:** [$RELEASE_URL]($RELEASE_URL)"
            echo "- **Size:** $APK_SIZE (\\\`$APK_ABI\\\`)"
            echo ""
            echo "Tip: In **Obtainium**, add \\\`https://github.com/\${{ github.repository }}\\\` and enable **Include prereleases** for one-tap updates."
            if sudo apt-get update -qq && sudo apt-get install -y -qq qrencode; then
              echo ""
              echo "### Scan to download on your phone"
              echo '\`\`\`'
              qrencode -t UTF8 -m 1 "$APK_URL"
              echo '\`\`\`'
            fi
          } >> "$GITHUB_STEP_SUMMARY"

      - name: Check signing keystore secret
        id: keystore
        env:
          KEYSTORE_BASE64: \${{ secrets.KEYSTORE_BASE64 }}
        run: |
          if [ -n "$KEYSTORE_BASE64" ]; then
            echo "enabled=true" >> "$GITHUB_OUTPUT"
          else
            echo "enabled=false" >> "$GITHUB_OUTPUT"
          fi

      - name: Build Signed Release APK (when keystore secret is configured)
        if: steps.keystore.outputs.enabled == 'true'
        env:
          KEYSTORE_BASE64: \${{ secrets.KEYSTORE_BASE64 }}
          KEYSTORE_PASSWORD: \${{ secrets.KEYSTORE_PASSWORD }}
          KEY_ALIAS: \${{ secrets.KEY_ALIAS }}
          KEY_PASSWORD: \${{ secrets.KEY_PASSWORD }}
        run: |
          echo "$KEYSTORE_BASE64" | base64 --decode > app/release.keystore
          gradle assembleRelease --no-daemon --stacktrace \\
            -Pandroid.injected.signing.store.file="$(pwd)/app/release.keystore" \\
            -Pandroid.injected.signing.store.password="$KEYSTORE_PASSWORD" \\
            -Pandroid.injected.signing.key.alias="$KEY_ALIAS" \\
            -Pandroid.injected.signing.key.password="$KEY_PASSWORD"
          rm -f app/release.keystore

      - name: Upload Release APK artifact
        if: steps.keystore.outputs.enabled == 'true'
        uses: actions/upload-artifact@v4
        with:
          name: NATBeam-release-apk
          path: app/build/outputs/apk/release/*.apk
          if-no-files-found: warn

      - name: Publish GitHub Release on tag push
        if: startsWith(github.ref, 'refs/tags/v')
        uses: softprops/action-gh-release@v2
        with:
          files: |
            dist/NATBeam-debug.apk
            app/build/outputs/apk/release/*.apk
          generate_release_notes: true
`,
  },
  {
    path: '.gitignore',
    category: 'ci',
    summary: 'Standard Android Studio / Gradle gitignore keeping signing keys and build outputs out of Git',
    content: `*.iml
.gradle/
/local.properties
/.idea/
.DS_Store
/build/
/app/build/
/captures/
.externalNativeBuild/
.cxx/
*.keystore
*.jks
`,
  },
  {
    path: 'README.md',
    category: 'ci',
    summary: 'GitHub Actions build instructions, optional release signing setup, and architecture overview',
    content: `# NATBeam for Android (Kotlin + Jetpack Compose + Material 3)

Fast, lightweight, zero-account, end-to-end encrypted peer-to-peer file transfer app — **100% wire-compatible with [https://lmehdi.netlify.app/](https://lmehdi.netlify.app/)**.

## Build with GitHub Actions (Zero Local Setup)

1. Create a new GitHub repository and extract this ZIP at the repository root.
2. Commit and push to \`main\`.
3. Open the **Actions** tab → **Build NATBeam Android**.
4. When the run finishes (~1.5–2 min warm), open the run **Summary** for a **direct APK download link + scannable QR code** (no ZIP unzipping), or download the \`NATBeam-debug-apk\` artifact.

### Instant One-Tap Phone Updates (Obtainium)
Every push to \`main\` updates a rolling **\`latest-debug\`** pre-release with \`NATBeam-debug.apk\` (defaulting to \`arm64-v8a\` so it's ~3x smaller and faster; trigger **Run workflow** and choose \`all\` for a universal debug APK, or uncheck unit tests for a quicker debug build).

1. Install **Obtainium** on your Android phone.
2. Add your GitHub repo URL (\`https://github.com/<user>/<repo>\`).
3. Enable **Include prereleases** and tap **Add**.
4. After each push, tap **Update** on your phone to install the fresh APK directly.

### Optional: Signed Release APKs
Add these repository **Secrets** (**Settings → Secrets and variables → Actions**):
- \`KEYSTORE_BASE64\` — Base64-encoded release \`.jks\` / \`.keystore\`
- \`KEYSTORE_PASSWORD\`
- \`KEY_ALIAS\`
- \`KEY_PASSWORD\`

Push a tag like \`v1.0.0\` to publish a GitHub Release with attached APKs automatically.

## Architecture & Routing Matrix

| Scenario | Route Selected | Encryption |
|---|---|---|
| Android ↔ Android (same Wi-Fi / LAN) | LAN-first race (NSD + UDP HMAC beacon, 900 ms head start) + Direct TCP socket | AES-256-GCM (room key) |
| Offline / No Router (Android ↔ Android) | Host \`LocalOnlyHotspot\` + 1-scan \`natbeam-hs://\` QR + Direct TCP | AES-256-GCM (room key) |
| Offline / No Router (Android ↔ iPhone / PC) | Host \`LocalOnlyHotspot\` + embedded HTTP/WS server (\`@noble\` pure-JS E2E) + Dual QR | AES-256-GCM (room key) |
| Android ↔ PC / iPhone / Web app (online) | WebRTC DataChannel (\`natbeam-wt\`) + \`wss://\` trackers | DTLS + AES-256-GCM |
| Blocked trackers / Corporate Wi-Fi | Direct Handshake (\`NB1:\` / \`NB2:\` raw-deflate SDP) | DTLS + AES-256-GCM |
| Strict 5G ↔ 5G (dual symmetric CGNAT) | Optional custom TURN relay (or tip to switch to Wi-Fi/IPv6) | DTLS + AES-256-GCM |

## Security Guarantees
- **Key stays client-side**: 32-byte key lives strictly inside the URL \`#k=\` fragment; never displayed on screen and never sent to trackers.
- **Strict admission gate**: Every peer starts \`pending\`; identity, OS, endpoint, and latency remain hidden and all content/chunks are dropped until key verified **and** Host taps **Accept**.
- **Zero-pause streaming**: Sends chunks immediately via \`ContentResolver\` slicing while computing \`SHA-256\` in the background; writes incoming files to app-private \`cacheDir/natbeam_tmp\` and exports atomically to \`Downloads/NATBeam/\` via \`MediaStore\` only after hash verification passes.
`,
  },
  {
    path: 'settings.gradle.kts',
    category: 'gradle',
    summary: 'Root project settings and Maven repositories (Google, Maven Central)',
    content: `pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\\\.android.*")
                includeGroupByRegex("com\\\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "NATBeam"
include(":app")
`,
  },
  {
    path: 'build.gradle.kts',
    category: 'gradle',
    summary: 'Root Gradle plugins (Android, Kotlin, Compose Compiler, Kotlinx Serialization)',
    content: `plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.kotlin.android) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.kotlin.serialization) apply false
}
`,
  },
  {
    path: 'gradle.properties',
    category: 'gradle',
    summary: 'Tuned Gradle JVM, parallel execution, build cache, AndroidX, non-transitive R classes',
    content: `org.gradle.jvmargs=-Xmx2560m -Dfile.encoding=UTF-8
org.gradle.parallel=true
org.gradle.caching=true
android.useAndroidX=true
android.nonTransitiveRClass=true
kotlin.code.style=official
`,
  },
  {
    path: 'gradle/libs.versions.toml',
    category: 'gradle',
    summary: 'Version catalog pinning compatible latest stable AGP, Kotlin, Compose, WebRTC, CameraX, ML Kit, ZXing',
    content: `[versions]
agp = "8.7.3"
kotlin = "2.1.0"
composeBom = "2025.02.00"
activityCompose = "1.10.0"
coreKtx = "1.15.0"
lifecycle = "2.8.7"
coroutines = "1.9.0"
serializationJson = "1.7.3"
okhttp = "4.12.0"
webrtc = "125.6422.06.1"
securityCrypto = "1.1.0-alpha06"
cameraX = "1.4.1"
mlkitBarcode = "17.3.0"
zxing = "3.5.3"
junit = "4.13.2"
orgJson = "20240303"

[libraries]
androidx-core-ktx = { group = "androidx.core", name = "core-ktx", version.ref = "coreKtx" }
androidx-activity-compose = { group = "androidx.activity", name = "activity-compose", version.ref = "activityCompose" }
androidx-lifecycle-runtime-compose = { group = "androidx.lifecycle", name = "lifecycle-runtime-compose", version.ref = "lifecycle" }
androidx-lifecycle-viewmodel-compose = { group = "androidx.lifecycle", name = "lifecycle-viewmodel-compose", version.ref = "lifecycle" }
androidx-compose-bom = { group = "androidx.compose", name = "compose-bom", version.ref = "composeBom" }
androidx-compose-ui = { group = "androidx.compose.ui", name = "ui" }
androidx-compose-ui-graphics = { group = "androidx.compose.ui", name = "ui-graphics" }
androidx-compose-ui-tooling-preview = { group = "androidx.compose.ui", name = "ui-tooling-preview" }
androidx-compose-material3 = { group = "androidx.compose.material3", name = "material3" }
androidx-compose-material-icons = { group = "androidx.compose.material", name = "material-icons-extended" }
androidx-security-crypto = { group = "androidx.security", name = "security-crypto", version.ref = "securityCrypto" }
androidx-camera-core = { group = "androidx.camera", name = "camera-core", version.ref = "cameraX" }
androidx-camera-camera2 = { group = "androidx.camera", name = "camera-camera2", version.ref = "cameraX" }
androidx-camera-lifecycle = { group = "androidx.camera", name = "camera-lifecycle", version.ref = "cameraX" }
androidx-camera-view = { group = "androidx.camera", name = "camera-view", version.ref = "cameraX" }
kotlinx-coroutines-android = { group = "org.jetbrains.kotlinx", name = "kotlinx-coroutines-android", version.ref = "coroutines" }
kotlinx-serialization-json = { group = "org.jetbrains.kotlinx", name = "kotlinx-serialization-json", version.ref = "serializationJson" }
okhttp = { group = "com.squareup.okhttp3", name = "okhttp", version.ref = "okhttp" }
webrtc-android = { group = "io.github.webrtc-sdk", name = "android", version.ref = "webrtc" }
mlkit-barcode = { group = "com.google.mlkit", name = "barcode-scanning", version.ref = "mlkitBarcode" }
zxing-core = { group = "com.google.zxing", name = "core", version.ref = "zxing" }
junit = { group = "junit", name = "junit", version.ref = "junit" }
org-json = { group = "org.json", name = "json", version.ref = "orgJson" }
kotlinx-coroutines-test = { group = "org.jetbrains.kotlinx", name = "kotlinx-coroutines-test", version.ref = "coroutines" }

[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
kotlin-android = { id = "org.jetbrains.kotlin.android", version.ref = "kotlin" }
kotlin-compose = { id = "org.jetbrains.kotlin.plugin.compose", version.ref = "kotlin" }
kotlin-serialization = { id = "org.jetbrains.kotlin.plugin.serialization", version.ref = "kotlin" }
`,
  },
  {
    path: 'gradle/wrapper/gradle-wrapper.properties',
    category: 'gradle',
    summary: 'Pins Gradle 8.11.1 distribution for Android Studio sync',
    content: `distributionBase=GRADLE_USER_HOME
distributionPath=wrapper/dists
distributionUrl=https\\://services.gradle.org/distributions/gradle-8.11.1-bin.zip
networkTimeout=10000
validateDistributionUrl=true
zipStoreBase=GRADLE_USER_HOME
zipStorePath=wrapper/dists
`,
  },
  {
    path: 'app/build.gradle.kts',
    category: 'gradle',
    summary: 'App module config with Compose, R8 shrinking, BuildConfig base URL, and all dependencies',
    content: `plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

android {
    namespace = "com.natbeam.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.natbeam.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "DEFAULT_WEB_BASE_URL", "\\"https://lmehdi.netlify.app/\\"")
        vectorDrawables {
            useSupportLibrary = true
        }
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
            applicationIdSuffix = ".debug"
            val fastDebugAbi = (project.findProperty("natbeam.fastDebugAbi") as String?)
                ?.split(",")
                ?.map { it.trim() }
                ?.filter { it.isNotEmpty() }
            if (!fastDebugAbi.isNullOrEmpty()) {
                ndk {
                    abiFilters.addAll(fastDebugAbi)
                }
            }
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons)

    implementation(libs.androidx.security.crypto)
    implementation(libs.androidx.camera.core)
    implementation(libs.androidx.camera.camera2)
    implementation(libs.androidx.camera.lifecycle)
    implementation(libs.androidx.camera.view)

    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.okhttp)
    implementation(libs.webrtc.android)
    implementation(libs.mlkit.barcode)
    implementation(libs.zxing.core)

    testImplementation(libs.junit)
    testImplementation(libs.org.json)
    testImplementation(libs.kotlinx.coroutines.test)
}
`,
  },
  {
    path: 'app/proguard-rules.pro',
    category: 'gradle',
    summary: 'R8 keep rules for WebRTC native JNI, kotlinx.serialization, OkHttp, ML Kit, and ZXing',
    content: `# WebRTC JNI bindings
-keep class org.webrtc.** { *; }
-dontwarn org.webrtc.**

# kotlinx.serialization
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** { *** Companion; }
-keepclasseswithmembers class kotlinx.serialization.json.** { kotlinx.serialization.KSerializer serializer(...); }
-keep,includedescriptorclasses class com.natbeam.app.model.**$$serializer { *; }
-keepclassmembers class com.natbeam.app.model.** { *** Companion; }

# OkHttp / Okio
-dontwarn okhttp3.**
-dontwarn okio.**
-keepnames class okhttp3.internal.publicsuffix.PublicSuffixDatabase

# ML Kit / CameraX
-keep class com.google.mlkit.** { *; }
-dontwarn com.google.mlkit.**
-keep class com.google.android.gms.** { *; }

# ZXing QR generator
-keep class com.google.zxing.** { *; }
-dontwarn com.google.zxing.**
`,
  },
  {
    path: 'app/src/main/AndroidManifest.xml',
    category: 'resources',
    summary: 'Runtime permissions, dataSync foreground service, Share Target, and App Link for lmehdi.netlify.app',
    content: `<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <uses-feature android:name="android.hardware.camera" android:required="false" />

    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <uses-permission android:name="android.permission.CHANGE_NETWORK_STATE" />
    <uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />
    <uses-permission android:name="android.permission.CHANGE_WIFI_STATE" />
    <uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE" />
    <uses-permission
        android:name="android.permission.NEARBY_WIFI_DEVICES"
        android:usesPermissionFlags="neverForLocation" />
    <uses-permission
        android:name="android.permission.ACCESS_FINE_LOCATION"
        android:maxSdkVersion="32" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
    <uses-permission android:name="android.permission.WAKE_LOCK" />

    <application
        android:name=".NatBeamApp"
        android:allowBackup="false"
        android:icon="@mipmap/ic_launcher"
        android:roundIcon="@mipmap/ic_launcher_round"
        android:label="@string/app_name"
        android:networkSecurityConfig="@xml/network_security_config"
        android:supportsRtl="true"
        android:theme="@style/Theme.NATBeam">

        <activity
            android:name=".ui.MainActivity"
            android:exported="true"
            android:launchMode="singleTask"
            android:windowSoftInputMode="adjustResize">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>

            <intent-filter android:autoVerify="true">
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="https" android:host="lmehdi.netlify.app" />
            </intent-filter>

            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="natbeam-hs" android:host="join" />
            </intent-filter>

            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="*/*" />
            </intent-filter>

            <intent-filter>
                <action android:name="android.intent.action.SEND_MULTIPLE" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="*/*" />
            </intent-filter>
        </activity>

        <service
            android:name=".service.TransferForegroundService"
            android:exported="false"
            android:foregroundServiceType="dataSync" />
    </application>
</manifest>
`,
  },
  {
    path: 'app/src/main/res/values/strings.xml',
    category: 'resources',
    summary: 'App display name and notification channel strings',
    content: `<resources>
    <string name="app_name">NATBeam</string>
    <string name="transfer_channel_name">File Transfers</string>
    <string name="transfer_channel_desc">Shows live progress, speed, and ETA for active transfers.</string>
</resources>
`,
  },
  {
    path: 'app/src/main/res/values/themes.xml',
    category: 'resources',
    summary: 'Clean light Material window theme matching Compose surface color',
    content: `<resources>
    <style name="Theme.NATBeam" parent="android:Theme.Material.Light.NoActionBar">
        <item name="android:windowBackground">#F5F7FA</item>
        <item name="android:statusBarColor">@android:color/transparent</item>
        <item name="android:navigationBarColor">@android:color/transparent</item>
    </style>
</resources>
`,
  },
  {
    path: 'app/src/main/res/xml/network_security_config.xml',
    category: 'resources',
    summary: 'Blocks cleartext HTTP to the public internet while allowing private LAN sockets',
    content: `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="false">
        <trust-anchors>
            <certificates src="system" />
        </trust-anchors>
    </base-config>
</network-security-config>
`,
  },
  {
    path: 'app/src/main/res/drawable/ic_launcher_background.xml',
    category: 'resources',
    summary: 'Deep ocean blue adaptive launcher background',
    content: `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path
        android:fillColor="#0D4A7D"
        android:pathData="M0,0h108v108h-108z" />
</vector>
`,
  },
  {
    path: 'app/src/main/res/drawable/ic_launcher_foreground.xml',
    category: 'resources',
    summary: 'Minimal vector NATBeam beam/arrow mark for adaptive icon',
    content: `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M54,28 L72,48 L61,48 L61,72 L47,72 L47,48 L36,48 Z" />
    <path
        android:fillColor="#93C5FD"
        android:pathData="M34,76 L74,76 L74,80 L34,80 Z" />
</vector>
`,
  },
  {
    path: 'app/src/main/res/drawable/ic_stat_natbeam.xml',
    category: 'resources',
    summary: 'Monochrome vector notification icon for active foreground transfers',
    content: `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M12,3 L19,11 H14.5 V18 H9.5 V11 H5 Z M5,20 H19 V22 H5 Z" />
</vector>
`,
  },
  {
    path: 'app/src/main/res/values/colors.xml',
    category: 'resources',
    summary: 'Brand color resource referenced by notifications and system UI',
    content: `<resources>
    <color name="natbeam_brand">#0D4A7D</color>
    <color name="natbeam_canvas">#F5F7FA</color>
</resources>
`,
  },
  {
    path: 'app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml',
    category: 'resources',
    summary: 'Adaptive launcher icon definition',
    content: `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>
`,
  },
  {
    path: 'app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml',
    category: 'resources',
    summary: 'Round adaptive launcher icon definition',
    content: `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>
`,
  },
];
