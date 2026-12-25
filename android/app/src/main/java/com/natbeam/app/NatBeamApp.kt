package com.natbeam.app

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build
import android.os.Process
import android.util.Log
import java.io.PrintWriter
import java.io.StringWriter
import java.time.Instant
import com.natbeam.app.service.TransferForegroundService
import com.natbeam.app.storage.TempTransferStorage

class NatBeamApp : Application() {
    override fun onCreate() {
        super.onCreate()
        installCrashRecorder()
        // Cleanup is best-effort: stale temp cleanup must never prevent the app from opening.
        runCatching { TempTransferStorage(this).cleanupStaleFiles() }
            .onFailure { Log.w("NATBeam", "Temporary-file cleanup failed", it) }
        createNotificationChannel()
    }

    private fun installCrashRecorder() {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            runCatching {
                val stack = StringWriter().also { writer -> error.printStackTrace(PrintWriter(writer)) }.toString()
                val report = buildString {
                    appendLine("NATBeam unexpected shutdown")
                    appendLine("Time: ${Instant.now()}")
                    appendLine("Android: ${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT})")
                    appendLine("Thread: ${thread.name}")
                    appendLine()
                    append(stack)
                }
                openFileOutput("natbeam-last-crash.txt", MODE_PRIVATE).use { it.write(report.toByteArray(Charsets.UTF_8)) }
                Log.e("NATBeam", "Unexpected application shutdown; report saved internally", error)
            }
            if (previous != null) previous.uncaughtException(thread, error)
            else {
                Process.killProcess(Process.myPid())
                kotlin.system.exitProcess(10)
            }
        }
    }

    private fun createNotificationChannel() {
        val manager = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            TransferForegroundService.CHANNEL_ID,
            getString(R.string.transfer_channel_name),
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = getString(R.string.transfer_channel_desc)
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }
}
