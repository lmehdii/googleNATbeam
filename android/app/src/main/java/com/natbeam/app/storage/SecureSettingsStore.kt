package com.natbeam.app.storage

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.natbeam.app.model.AppSettings
import com.natbeam.app.model.TurnSettings
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.natbeam.app.protocol.NatBeamProtocol
import org.json.JSONArray
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Stores non-secret preferences normally and encrypts credentials/identity material
 * with a non-exportable Android Keystore AES-256-GCM key. If Keystore operations fail,
 * secret persistence fails closed rather than writing private keys in plaintext.
 */
class SecureSettingsStore(context: Context) {
    private val appContext = context.applicationContext
    // Retain the existing preference stores so upgrades preserve settings and identity records.
    // Secrets are additionally wrapped with a dedicated Android Keystore key below, so a
    // failure of EncryptedSharedPreferences cannot turn private-key writes into plaintext.
    private val prefs: SharedPreferences = runCatching {
        val masterKey = MasterKey.Builder(appContext)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            appContext,
            "natbeam_secure_prefs",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }.getOrElse {
        appContext.getSharedPreferences("natbeam_fallback_prefs", Context.MODE_PRIVATE)
    }

    private companion object {
        const val KEY_ALIAS = "com.natbeam.settings.wrap.v1"
        const val SECRET_PREFIX = "ks1:"
        const val GCM_IV_BYTES = 12
        const val GCM_TAG_BITS = 128
    }

    private fun getOrCreateWrappingKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val builder = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            builder.setUnlockedDeviceRequired(false)
        }
        generator.init(builder.build())
        return generator.generateKey()
    }

    private fun protectSecret(value: String, purpose: String): String {
        val key = getOrCreateWrappingKey()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD("NATBeam-Settings-v1:$purpose".toByteArray(StandardCharsets.UTF_8))
        val encrypted = cipher.doFinal(value.toByteArray(StandardCharsets.UTF_8))
        val iv = cipher.iv
        require(iv.size == GCM_IV_BYTES) { "Unexpected Android Keystore GCM IV size" }
        val packed = ByteBuffer.allocate(iv.size + encrypted.size).put(iv).put(encrypted).array()
        return SECRET_PREFIX + Base64.encodeToString(packed, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    private fun unprotectSecret(value: String, purpose: String): String? {
        if (!value.startsWith(SECRET_PREFIX)) return null
        return runCatching {
            val packed = Base64.decode(value.removePrefix(SECRET_PREFIX), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
            require(packed.size > GCM_IV_BYTES + 16) { "Protected preference is truncated" }
            val iv = packed.copyOfRange(0, GCM_IV_BYTES)
            val ciphertext = packed.copyOfRange(GCM_IV_BYTES, packed.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateWrappingKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
            cipher.updateAAD("NATBeam-Settings-v1:$purpose".toByteArray(StandardCharsets.UTF_8))
            String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8)
        }.getOrNull()
    }

    /** Migrates a legacy plaintext value only after Keystore encryption succeeds. */
    private fun readSecret(key: String, purpose: String): String {
        val stored = prefs.getString(key, null) ?: return ""
        if (stored.startsWith(SECRET_PREFIX)) return unprotectSecret(stored, purpose).orEmpty()
        if (stored.isBlank()) return ""
        val protected = runCatching { protectSecret(stored, purpose) }.getOrNull() ?: return ""
        if (!prefs.edit().putString(key, protected).commit()) {
            // Fail closed without crashing startup or retaining a usable plaintext secret.
            runCatching { prefs.edit().remove(key).commit() }
            return ""
        }
        return stored
    }

    private fun writeSecret(key: String, purpose: String, value: String) {
        val protected = if (value.isEmpty()) "" else protectSecret(value, purpose)
        check(prefs.edit().putString(key, protected).commit()) { "Could not persist protected setting: $key" }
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
                username = readSecret("turn_user", "turn_user"),
                credential = readSecret("turn_pass", "turn_pass")
            ),
            autoAccept = prefs.getBoolean("auto_accept", false),
            preferredHotspotSsid = prefs.getString("hs_ssid", "NATBeam-Hotspot")
                ?.takeIf { it.isNotBlank() }?.take(32) ?: "NATBeam-Hotspot",
            preferredHotspotPassword = readSecret("hs_password", "hs_password").take(63)
        )
    }

    fun saveSettings(settings: AppSettings) {
        val arr = JSONArray()
        settings.customTrackers.mapNotNull { NatBeamProtocol.canonicalizeWss(it) }.forEach { arr.put(it) }
        check(prefs.edit()
            .putString("web_base_url", NatBeamProtocol.normalizeWebBaseUrl(settings.webBaseUrl))
            .putString("device_name", settings.deviceName.trim().take(40))
            .putString("custom_trackers", arr.toString())
            .putBoolean("turn_enabled", settings.turn.enabled)
            .putString("turn_url", settings.turn.url.trim())
            .putBoolean("auto_accept", settings.autoAccept)
            .putString("hs_ssid", settings.preferredHotspotSsid.trim().take(32).ifEmpty { "NATBeam-Hotspot" })
            .commit()) { "Could not persist NATBeam settings" }
        writeSecret("turn_user", "turn_user", settings.turn.username.trim())
        writeSecret("turn_pass", "turn_pass", settings.turn.credential)
        writeSecret("hs_password", "hs_password", settings.preferredHotspotPassword.take(63))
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
        prefs.edit().putLong("feed_ts", timestamp).putString("feed_urls", arr.toString()).apply()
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
        val protectedPrivate = protectSecret(privPkcs8B64u, "host_identity_private_key")
        check(prefs.edit()
            .putString("host_id_room", room.trim().uppercase())
            .putString("host_id_pub", pubB64u)
            .putString("host_id_priv", protectedPrivate)
            .putLong("host_id_seq", seq)
            .commit()) { "Could not persist protected host identity" }
    }

    fun loadHostIdentity(room: String): PersistedHostIdentity? {
        val savedRoom = prefs.getString("host_id_room", "")?.trim()?.uppercase().orEmpty()
        if (savedRoom.isEmpty() || savedRoom != room.trim().uppercase()) return null
        val pub = prefs.getString("host_id_pub", "").orEmpty()
        val storedPrivate = prefs.getString("host_id_priv", "").orEmpty()
        if (pub.isEmpty() || storedPrivate.isEmpty()) return null
        val privateKey = if (storedPrivate.startsWith(SECRET_PREFIX)) {
            unprotectSecret(storedPrivate, "host_identity_private_key") ?: return null
        } else {
            // Legacy data was stored in plaintext. Migrate only if it can be encrypted
            // successfully; otherwise refuse to load it and never perpetuate plaintext.
            val encrypted = runCatching { protectSecret(storedPrivate, "host_identity_private_key") }.getOrNull()
                ?: return null
            if (!prefs.edit().putString("host_id_priv", encrypted).commit()) return null
            storedPrivate
        }
        return PersistedHostIdentity(savedRoom, pub, privateKey, prefs.getLong("host_id_seq", 0L))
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
