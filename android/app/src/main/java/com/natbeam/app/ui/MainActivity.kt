package com.natbeam.app.ui

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.core.content.ContextCompat

class MainActivity : ComponentActivity() {
    private val viewModel: NatBeamViewModel by viewModels()

    private val filePicker = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (!uris.isNullOrEmpty()) {
            uris.forEach { uri ->
                runCatching {
                    contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
            }
            viewModel.sendFiles(uris)
        }
    }

    private val permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { _ -> }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        requestNotificationPermissionIfNeeded()
        handleIncomingIntent(intent)

        setContent {
            NatBeamTheme {
                val state by viewModel.uiState.collectAsState()
                NatBeamScreen(
                    state = state,
                    inviteUrl = viewModel.currentInviteUrl(),
                    onPickFiles = { filePicker.launch(arrayOf("*/*")) },
                    onSendQueuedShares = { viewModel.sendQueuedShares() },
                    onClearQueuedShares = { viewModel.clearQueuedShares() },
                    onOpenSavedUri = { uriString -> openSavedFile(uriString) },
                    onJoinRoom = { input -> viewModel.joinRoomInput(input) },
                    onQrScanned = { raw -> viewModel.handleQrPayload(raw) },
                    onAcceptPeer = { id -> viewModel.acceptPeer(id) },
                    onDeclinePeer = { id -> viewModel.declinePeer(id) },
                    onKickPeer = { id -> viewModel.kickPeer(id) },
                    onDisconnectPeer = { id -> viewModel.disconnectPeer(id) },
                    onEndSession = { viewModel.endSession() },
                    onStartNewSession = { viewModel.startNewSession() },
                    onClearFinishedTransfers = { viewModel.clearFinishedTransfers() },
                    onRequestRejoin = { viewModel.requestRejoin() },
                    onSendNote = { text -> viewModel.sendNote(text) },
                    onTogglePauseResume = { id -> viewModel.togglePauseResume(id) },
                    onCancelTransfer = { id -> viewModel.cancelTransfer(id) },
                    onRetryTrackers = { viewModel.retryTrackers() },
                    onSyncFeed = { viewModel.syncLiveTrackers(force = true) },
                    onAddTracker = { url -> viewModel.addCustomTracker(url) },
                    onRemoveTracker = { url -> viewModel.removeCustomTracker(url) },
                    onCreateDirectOffer = { viewModel.createDirectOffer() },
                    onApplyDirectSignal = { token -> viewModel.applyDirectSignal(token) },
                    onSaveSettings = { next, reconnect -> viewModel.saveSettings(next, reconnect) },
                    onClearCache = { viewModel.clearCache() },
                    hotspotWifiQr = viewModel.hotspotWifiQr(),
                    hotspotBrowserUrl = viewModel.hotspotBrowserUrl(),
                    hotspotAppQr = viewModel.hotspotAppQr(),
                    onStartHotspot = {
                        requestNearbyWifiPermissionIfNeeded()
                        viewModel.startOfflineHotspot()
                    },
                    onStopHotspot = { viewModel.stopOfflineHotspot() },
                    onRefreshHotspotIp = { viewModel.refreshManualHotspotIp() },
                    onOpenHotspotSettings = { viewModel.openHotspotSettings() },
                    onDismissNotice = { viewModel.dismissNotice() }
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    private fun handleIncomingIntent(intent: Intent?) {
        if (intent == null) return
        when (intent.action) {
            Intent.ACTION_VIEW -> {
                intent.data?.let { uri ->
                    if (uri.scheme.equals("natbeam-hs", ignoreCase = true)) {
                        viewModel.handleQrPayload(uri.toString())
                    } else {
                        viewModel.handleDeepLink(uri)
                    }
                }
            }
            Intent.ACTION_SEND -> {
                val uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(Intent.EXTRA_STREAM)
                }
                if (uri != null) viewModel.enqueueSharedUris(listOf(uri))
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                val uris = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
                }
                if (!uris.isNullOrEmpty()) viewModel.enqueueSharedUris(uris)
            }
        }
    }

    private fun openSavedFile(uriString: String) {
        val uri = Uri.parse(uriString)
        val mime = contentResolver.getType(uri) ?: "*/*"
        val viewIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, mime)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        runCatching { startActivity(viewIntent) }.onFailure {
            Toast.makeText(this, "No app installed to open this file type.", Toast.LENGTH_SHORT).show()
        }
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) !=
                PackageManager.PERMISSION_GRANTED
            ) {
                permissionLauncher.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS))
            }
        }
    }

    private fun requestNearbyWifiPermissionIfNeeded() {
        val perm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Manifest.permission.NEARBY_WIFI_DEVICES
        } else {
            Manifest.permission.ACCESS_FINE_LOCATION
        }
        if (ContextCompat.checkSelfPermission(this, perm) != PackageManager.PERMISSION_GRANTED) {
            permissionLauncher.launch(arrayOf(perm))
        }
    }
}
