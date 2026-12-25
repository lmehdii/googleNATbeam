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
    private val prefs: SharedPreferences = runCatching {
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
    }.getOrElse {
        context.getSharedPreferences("natbeam_fallback_prefs", Context.MODE_PRIVATE)
    }

    fun loadSettings(): AppSettings {
        val defaultName = Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android Phone"
        val customJson = prefs.getString("custom_trackers", "[]") ?: "[]"
        val custom = runCatching {
            val arr = JSONArray(customJson)
            (0 until arr.length()).mapNotNull { NatBeamProtocol.canonicalizeWss(arr.getString(it)) }
        }.getOrDefault(emptyList())

        return AppSettings(
            webBaseUrl = NatBeamProtocol.normalizeWebBaseUrl(
                prefs.getString("web_base_url", NatBeamProtocol.DEFAULT_WEB_BASE_URL)
                    ?: NatBeamProtocol.DEFAULT_WEB_BASE_URL
            ),
            deviceName = prefs.getString("device_name", defaultName)?.take(40) ?: defaultName,
            customTrackers = custom,
            turn = TurnSettings(
                enabled = prefs.getBoolean("turn_enabled", false),
                url = prefs.getString("turn_url", "") ?: "",
                username = prefs.getString("turn_user", "") ?: "",
                credential = prefs.getString("turn_pass", "") ?: ""
            ),
            autoAccept = prefs.getBoolean("auto_accept", false),
            preferredHotspotSsid = prefs.getString("hs_ssid", "NATBeam-Hotspot")
                ?.takeIf { it.isNotBlank() }?.take(32) ?: "NATBeam-Hotspot",
            preferredHotspotPassword = prefs.getString("hs_password", "")?.take(63) ?: ""
        )
    }

    fun saveSettings(settings: AppSettings) {
        val arr = JSONArray()
        settings.customTrackers.mapNotNull { NatBeamProtocol.canonicalizeWss(it) }.forEach { arr.put(it) }
        prefs.edit()
            .putString("web_base_url", NatBeamProtocol.normalizeWebBaseUrl(settings.webBaseUrl))
            .putString("device_name", settings.deviceName.trim().take(40))
            .putString("custom_trackers", arr.toString())
            .putBoolean("turn_enabled", settings.turn.enabled)
            .putString("turn_url", settings.turn.url.trim())
            .putString("turn_user", settings.turn.username.trim())
            .putString("turn_pass", settings.turn.credential)
            .putBoolean("auto_accept", settings.autoAccept)
            .putString("hs_ssid", settings.preferredHotspotSsid.trim().take(32).ifEmpty { "NATBeam-Hotspot" })
            .putString("hs_password", settings.preferredHotspotPassword.take(63))
            .apply()
    }

    fun loadCachedFeed(): Pair<List<String>, Long> {
        val ts = prefs.getLong("feed_ts", 0L)
        val raw = prefs.getString("feed_urls", "[]") ?: "[]"
        val urls = runCatching {
            val arr = JSONArray(raw)
            (0 until arr.length()).mapNotNull { NatBeamProtocol.canonicalizeWss(arr.getString(it)) }
        }.getOrDefault(emptyList())
        return urls to ts
    }

    fun saveCachedFeed(urls: List<String>, timestamp: Long) {
        val arr = JSONArray()
        urls.forEach { arr.put(it) }
        prefs.edit()
            .putLong("feed_ts", timestamp)
            .putString("feed_urls", arr.toString())
            .apply()
    }

    fun clearFeedCache() {
        prefs.edit().remove("feed_ts").remove("feed_urls").apply()
    }

    data class PersistedHostIdentity(
        val room: String,
        val pubB64u: String,
        val privPkcs8B64u: String,
        val seq: Long
    )

    fun saveHostIdentity(room: String, pubB64u: String, privPkcs8B64u: String, seq: Long) {
        prefs.edit()
            .putString("host_id_room", room.trim().uppercase())
            .putString("host_id_pub", pubB64u)
            .putString("host_id_priv", privPkcs8B64u)
            .putLong("host_id_seq", seq)
            .apply()
    }

    fun loadHostIdentity(room: String): PersistedHostIdentity? {
        val savedRoom = prefs.getString("host_id_room", "")?.trim()?.uppercase().orEmpty()
        if (savedRoom.isEmpty() || savedRoom != room.trim().uppercase()) return null
        val pub = prefs.getString("host_id_pub", "").orEmpty()
        val priv = prefs.getString("host_id_priv", "").orEmpty()
        if (pub.isEmpty() || priv.isEmpty()) return null
        return PersistedHostIdentity(savedRoom, pub, priv, prefs.getLong("host_id_seq", 0L))
    }

    fun clearHostIdentity() {
        prefs.edit()
            .remove("host_id_room")
            .remove("host_id_pub")
            .remove("host_id_priv")
            .remove("host_id_seq")
            .apply()
    }
}
