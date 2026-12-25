package com.natbeam.app.storage

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.natbeam.app.model.AppSettings
import com.natbeam.app.model.TurnSettings
import com.natbeam.app.protocol.NatBeamProtocol
import org.json.JSONArray

class SecureSettingsStore(context: Context) {
    // Non-secret UI preferences live in standard app-private SharedPreferences.
    private val settingsPrefs: SharedPreferences =
        context.getSharedPreferences("natbeam_settings_prefs", Context.MODE_PRIVATE)

    // Secrets (private keys, TURN credentials, hotspot password) live EXCLUSIVELY in
    // Android Keystore-backed EncryptedSharedPreferences. Never fall back to plaintext storage!
    private val securePrefs: SharedPreferences? = runCatching {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            context,
            "natbeam_secure_prefs",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }.getOrNull()

    val isSecureStorageAvailable: Boolean
        get() = securePrefs != null

    init {
        migrateAndScrubLegacyFallbackPrefs(context)
    }

    private fun migrateAndScrubLegacyFallbackPrefs(context: Context) {
        val legacy = context.getSharedPreferences("natbeam_fallback_prefs", Context.MODE_PRIVATE)
        if (legacy.all.isEmpty()) return
        // Migrate ONLY non-secret settings into settingsPrefs, then wipe all secrets from plaintext storage.
        val editor = settingsPrefs.edit()
        legacy.getString("web_base_url", null)?.let { editor.putString("web_base_url", it) }
        legacy.getString("device_name", null)?.let { editor.putString("device_name", it) }
        legacy.getString("custom_trackers", null)?.let { editor.putString("custom_trackers", it) }
        if (legacy.contains("turn_enabled")) editor.putBoolean("turn_enabled", legacy.getBoolean("turn_enabled", false))
        legacy.getString("turn_url", null)?.let { editor.putString("turn_url", it) }
        legacy.getString("turn_user", null)?.let { editor.putString("turn_user", it) }
        if (legacy.contains("auto_accept")) editor.putBoolean("auto_accept", legacy.getBoolean("auto_accept", false))
        legacy.getString("hs_ssid", null)?.let { editor.putString("hs_ssid", it) }
        editor.apply()

        // Explicitly purge any plaintext private keys or passwords left by older versions.
        legacy.edit().clear().apply()
    }

    fun loadSettings(): AppSettings {
        val defaultName = Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android Phone"
        val customJson = settingsPrefs.getString("custom_trackers", null)
            ?: securePrefs?.getString("custom_trackers", "[]")
            ?: "[]"
        val custom = runCatching {
            val arr = JSONArray(customJson)
            (0 until arr.length()).mapNotNull { NatBeamProtocol.canonicalizeWss(arr.getString(it)) }
        }.getOrDefault(emptyList())

        val webBase = settingsPrefs.getString("web_base_url", null)
            ?: securePrefs?.getString("web_base_url", NatBeamProtocol.DEFAULT_WEB_BASE_URL)
            ?: NatBeamProtocol.DEFAULT_WEB_BASE_URL

        val deviceName = settingsPrefs.getString("device_name", null)
            ?: securePrefs?.getString("device_name", defaultName)
            ?: defaultName

        return AppSettings(
            webBaseUrl = NatBeamProtocol.normalizeWebBaseUrl(webBase),
            deviceName = deviceName.take(40),
            customTrackers = custom,
            turn = TurnSettings(
                enabled = settingsPrefs.getBoolean("turn_enabled", securePrefs?.getBoolean("turn_enabled", false) ?: false),
                url = settingsPrefs.getString("turn_url", null) ?: securePrefs?.getString("turn_url", "") ?: "",
                username = settingsPrefs.getString("turn_user", null) ?: securePrefs?.getString("turn_user", "") ?: "",
                credential = securePrefs?.getString("turn_pass", "") ?: ""
            ),
            autoAccept = settingsPrefs.getBoolean("auto_accept", securePrefs?.getBoolean("auto_accept", false) ?: false),
            preferredHotspotSsid = (settingsPrefs.getString("hs_ssid", null)
                ?: securePrefs?.getString("hs_ssid", "NATBeam-Hotspot")
                ?: "NATBeam-Hotspot").takeIf { it.isNotBlank() }?.take(32) ?: "NATBeam-Hotspot",
            preferredHotspotPassword = securePrefs?.getString("hs_password", "")?.take(63) ?: ""
        )
    }

    fun saveSettings(settings: AppSettings) {
        val arr = JSONArray()
        settings.customTrackers.mapNotNull { NatBeamProtocol.canonicalizeWss(it) }.forEach { arr.put(it) }
        settingsPrefs.edit()
            .putString("web_base_url", NatBeamProtocol.normalizeWebBaseUrl(settings.webBaseUrl))
            .putString("device_name", settings.deviceName.trim().take(40))
            .putString("custom_trackers", arr.toString())
            .putBoolean("turn_enabled", settings.turn.enabled)
            .putString("turn_url", settings.turn.url.trim())
            .putString("turn_user", settings.turn.username.trim())
            .putBoolean("auto_accept", settings.autoAccept)
            .putString("hs_ssid", settings.preferredHotspotSsid.trim().take(32).ifEmpty { "NATBeam-Hotspot" })
            .apply()

        securePrefs?.edit()
            ?.putString("turn_pass", settings.turn.credential)
            ?.putString("hs_password", settings.preferredHotspotPassword.take(63))
            ?.apply()
    }

    fun loadCachedFeed(): Pair<List<String>, Long> {
        val ts = settingsPrefs.getLong("feed_ts", securePrefs?.getLong("feed_ts", 0L) ?: 0L)
        val raw = settingsPrefs.getString("feed_urls", null)
            ?: securePrefs?.getString("feed_urls", "[]")
            ?: "[]"
        val urls = runCatching {
            val arr = JSONArray(raw)
            (0 until arr.length()).mapNotNull { NatBeamProtocol.canonicalizeWss(arr.getString(it)) }
        }.getOrDefault(emptyList())
        return urls to ts
    }

    fun saveCachedFeed(urls: List<String>, timestamp: Long) {
        val arr = JSONArray()
        urls.forEach { arr.put(it) }
        settingsPrefs.edit()
            .putLong("feed_ts", timestamp)
            .putString("feed_urls", arr.toString())
            .apply()
    }

    fun clearFeedCache() {
        settingsPrefs.edit().remove("feed_ts").remove("feed_urls").apply()
    }

    data class PersistedHostIdentity(
        val room: String,
        val pubB64u: String,
        val privPkcs8B64u: String,
        val seq: Long
    )

    fun saveHostIdentity(room: String, pubB64u: String, privPkcs8B64u: String, seq: Long): Boolean {
        // Never persist a private identity key without Android Keystore-backed encryption.
        val sp = securePrefs ?: return false
        sp.edit()
            .putString("host_id_room", room.trim().uppercase())
            .putString("host_id_pub", pubB64u)
            .putString("host_id_priv", privPkcs8B64u)
            .putLong("host_id_seq", seq)
            .apply()
        return true
    }

    fun loadHostIdentity(room: String): PersistedHostIdentity? {
        val sp = securePrefs ?: return null
        val savedRoom = sp.getString("host_id_room", "")?.trim()?.uppercase().orEmpty()
        if (savedRoom.isEmpty() || savedRoom != room.trim().uppercase()) return null
        val pub = sp.getString("host_id_pub", "").orEmpty()
        val priv = sp.getString("host_id_priv", "").orEmpty()
        if (pub.isEmpty() || priv.isEmpty()) return null
        return PersistedHostIdentity(savedRoom, pub, priv, sp.getLong("host_id_seq", 0L))
    }

    fun clearHostIdentity() {
        securePrefs?.edit()
            ?.remove("host_id_room")
            ?.remove("host_id_pub")
            ?.remove("host_id_priv")
            ?.remove("host_id_seq")
            ?.apply()
    }
}
