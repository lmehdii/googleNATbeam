package com.natbeam.app

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import com.natbeam.app.service.TransferForegroundService
import com.natbeam.app.storage.TempTransferStorage

class NatBeamApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // Delete any incomplete temporary files left over from prior kills or crashes.
        TempTransferStorage(this).cleanupStaleFiles()
        createNotificationChannel()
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
