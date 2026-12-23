package com.natbeam.app.storage

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import com.natbeam.app.crypto.NatBeamCrypto
import com.natbeam.app.crypto.NatBeamCrypto.toHex
import java.io.File
import java.io.FileInputStream
import java.io.RandomAccessFile

class TempTransferStorage(private val context: Context) {
    private val tempDir: File = File(context.cacheDir, "natbeam_tmp").apply { mkdirs() }

    fun cleanupStaleFiles() {
        tempDir.listFiles()?.forEach { file -> runCatching { file.delete() } }
    }

    private fun safeId(transferId: String): String =
        transferId.replace(Regex("[^A-Za-z0-9_-]"), "_").take(80).ifEmpty { "xfer" }

    fun createOrOpenTempFile(transferId: String): File = File(tempDir, "${safeId(transferId)}.part")

    fun deleteTempFile(transferId: String) {
        runCatching {
            val file = File(tempDir, "${safeId(transferId)}.part")
            if (file.exists()) file.delete()
        }
    }

    fun writeChunkAtOffset(file: File, offset: Long, data: ByteArray) {
        RandomAccessFile(file, "rw").use { raf ->
            raf.seek(offset)
            raf.write(data)
        }
    }

    fun verifySha256(file: File, expectedSha256: String): Boolean {
        if (!file.exists()) return false
        if (expectedSha256.isBlank()) return true
        val digest = NatBeamCrypto.newSha256()
        FileInputStream(file).use { input ->
            val buf = ByteArray(128 * 1024)
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
            }
        }
        return NatBeamCrypto.constantTimeEqualsHex(digest.digest().toHex(), expectedSha256)
    }

    /**
     * Verifies SHA-256 and atomically exports the temp file into Downloads/NATBeam/ via MediaStore.
     * Returns the saved content Uri on success, or null if verification/export failed.
     * Always deletes the temporary cache file before returning.
     */
    fun verifyAndExportAtomically(
        transferId: String,
        displayName: String,
        mimeType: String,
        expectedSha256: String
    ): Uri? {
        val tempFile = createOrOpenTempFile(transferId)
        if (!tempFile.exists()) return null

        if (!verifySha256(tempFile, expectedSha256)) {
            deleteTempFile(transferId)
            return null
        }

        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, displayName)
            put(MediaStore.MediaColumns.MIME_TYPE, mimeType.ifBlank { "application/octet-stream" })
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/NATBeam")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
        }

        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: run {
            deleteTempFile(transferId)
            return null
        }

        return try {
            resolver.openOutputStream(uri)?.use { out ->
                FileInputStream(tempFile).use { input ->
                    val buffer = ByteArray(128 * 1024)
                    while (true) {
                        val n = input.read(buffer)
                        if (n <= 0) break
                        out.write(buffer, 0, n)
                    }
                    out.flush()
                }
            } ?: throw IllegalStateException("MediaStore output stream unavailable")

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val ready = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
                resolver.update(uri, ready, null, null)
            }
            uri
        } catch (_: Exception) {
            runCatching { resolver.delete(uri, null, null) }
            null
        } finally {
            deleteTempFile(transferId)
        }
    }
}
