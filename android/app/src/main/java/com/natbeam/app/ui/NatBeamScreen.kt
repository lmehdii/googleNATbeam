package com.natbeam.app.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ArrowUpward
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.OpenInNew
import androidx.compose.material.icons.outlined.Pause
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.QrCode2
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Send
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.WifiOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.natbeam.app.model.AppSettings
import com.natbeam.app.model.NatBeamUiState
import com.natbeam.app.model.PeerAdmission
import com.natbeam.app.model.PeerState
import com.natbeam.app.model.SharedNoteState
import com.natbeam.app.model.TrackerState
import com.natbeam.app.model.TrackerStatus
import com.natbeam.app.model.TransferState
import com.natbeam.app.model.TransferStatus
import com.natbeam.app.model.HotspotState
import com.natbeam.app.model.TurnSettings
import com.natbeam.app.protocol.NatBeamProtocol
import kotlinx.coroutines.delay
import java.text.DateFormat
import java.util.Date

private data class QrModalData(
    val title: String,
    val subtitle: String,
    val payload: String,
    val sasLabel: String = "",
    val copyLabel: String = "Copy Invite Link",
    val wifiQr: String = "",
    val wifiSsid: String = "",
    val wifiPassword: String = "",
    val wifiNote: String = ""
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NatBeamScreen(
    state: NatBeamUiState,
    inviteUrl: String,
    onPickFiles: () -> Unit,
    onSendQueuedShares: () -> Unit,
    onClearQueuedShares: () -> Unit,
    onOpenSavedUri: (String) -> Unit,
    onJoinRoom: (String) -> String?,
    onQrScanned: (String) -> Unit,
    onAcceptPeer: (String) -> Unit,
    onDeclinePeer: (String) -> Unit,
    onKickPeer: (String) -> Unit,
    onDisconnectPeer: (String) -> Unit,
    onEndSession: () -> Unit,
    onStartNewSession: () -> Unit,
    onClearFinishedTransfers: () -> Unit,
    onRequestRejoin: () -> Unit,
    onSendNote: (String) -> Boolean,
    onTogglePauseResume: (String) -> Unit,
    onCancelTransfer: (String) -> Unit,
    onRetryTrackers: () -> Unit,
    onSyncFeed: () -> Unit,
    onAddTracker: (String) -> String?,
    onRemoveTracker: (String) -> Unit,
    onCreateDirectOffer: () -> Unit,
    onApplyDirectSignal: (String) -> Unit,
    onSaveSettings: (AppSettings, Boolean) -> Unit,
    onClearCache: () -> Unit,
    hotspotWifiQr: String,
    hotspotBrowserUrl: String,
    hotspotAppQr: String,
    onStartHotspot: () -> Unit,
    onStopHotspot: () -> Unit,
    onRefreshHotspotIp: () -> Unit,
    onOpenHotspotSettings: () -> Unit,
    onDismissNotice: () -> Unit
) {
    val clipboard = LocalClipboardManager.current
    var qrModal by remember { mutableStateOf<QrModalData?>(null) }
    var showScanner by remember { mutableStateOf(false) }
    var showSettings by remember { mutableStateOf(false) }

    val approvedCount = state.peers.count { it.verified && it.securityReady && it.admission == PeerAdmission.APPROVED }
    val hasPendingGuest = state.peers.any { it.verified && it.securityReady && it.admission == PeerAdmission.PENDING }
    val canSend = approvedCount > 0 && state.blockedReason.isEmpty()

    Scaffold(
        containerColor = NatBeamColors.CanvasBg,
        topBar = {
            Surface(
                color = NatBeamColors.SurfaceWhite,
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.statusBarsPadding()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "NATBeam",
                            fontSize = 19.sp,
                            fontWeight = FontWeight.ExtraBold,
                            letterSpacing = (-0.4).sp,
                            color = NatBeamColors.InkDark
                        )
                        OutlinedButton(
                            onClick = { showSettings = true },
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                            colors = ButtonDefaults.outlinedButtonColors(
                                containerColor = NatBeamColors.SurfaceWhite,
                                contentColor = NatBeamColors.InkDark
                            ),
                            modifier = Modifier.height(40.dp)
                        ) {
                            Icon(
                                Icons.Outlined.Settings,
                                contentDescription = null,
                                tint = NatBeamColors.InkSecondary,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(Modifier.width(7.dp))
                            Text("Settings", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    HorizontalDivider(color = NatBeamColors.LineBorder, thickness = 1.dp)
                }
            }
        }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 16.dp)
                .navigationBarsPadding(),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "Zero-account encrypted P2P · AES-256-GCM + SHA-256",
                    fontSize = 12.sp,
                    color = NatBeamColors.InkSecondary,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    text = "$approvedCount connected",
                    fontSize = 12.sp,
                    fontFamily = FontFamily.Monospace,
                    color = NatBeamColors.InkSubtle
                )
            }

            if (state.isOffline) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = NatBeamColors.WarnSoft,
                    border = BorderStroke(1.dp, NatBeamColors.WarnBorder),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Icon(
                            Icons.Outlined.WifiOff,
                            contentDescription = null,
                            tint = NatBeamColors.WarnAmber,
                            modifier = Modifier.size(18.dp)
                        )
                        Text(
                            text = "Offline mode. Reconnect to Wi-Fi or mobile data, or use Direct handshake.",
                            fontSize = 12.sp,
                            color = NatBeamColors.WarnInk,
                            lineHeight = 17.sp
                        )
                    }
                }
            }

            if (state.noticeMessage.isNotBlank()) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = if (state.noticeIsError) NatBeamColors.BadSoft else NatBeamColors.BrandBlueSoft,
                    border = BorderStroke(
                        1.dp,
                        if (state.noticeIsError) NatBeamColors.BadBorder else NatBeamColors.BrandBorder
                    ),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(start = 14.dp, top = 8.dp, bottom = 8.dp, end = 6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = if (state.noticeTitle.isNotBlank()) "${state.noticeTitle}: ${state.noticeMessage}" else state.noticeMessage,
                            fontSize = 12.sp,
                            color = if (state.noticeIsError) NatBeamColors.BadRed else NatBeamColors.InkDark,
                            modifier = Modifier.weight(1f)
                        )
                        IconButton(onClick = onDismissNotice, modifier = Modifier.size(32.dp)) {
                            Icon(Icons.Outlined.Close, contentDescription = "Dismiss", modifier = Modifier.size(16.dp))
                        }
                    }
                }
            }

            if (state.blockedReason.isNotEmpty()) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = NatBeamColors.WarnSoft,
                    border = BorderStroke(1.dp, NatBeamColors.WarnBorder),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Text(
                            text = if (state.blockedReason == "kicked") {
                                "Disconnected by host. Send a new request and wait for host approval to rejoin."
                            } else {
                                "Join request declined. The host declined access to this room."
                            },
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            color = NatBeamColors.WarnInk,
                            lineHeight = 17.sp
                        )
                        OutlinedButton(
                            onClick = onRequestRejoin,
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(1.dp, NatBeamColors.WarnAmber.copy(alpha = 0.45f)),
                            colors = ButtonDefaults.outlinedButtonColors(
                                containerColor = Color.White,
                                contentColor = NatBeamColors.WarnInk
                            ),
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                            modifier = Modifier.height(36.dp)
                        ) {
                            Text("Request to join again", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }

            if (state.sessionClosed) {
                NatBeamCard {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Text("Session ended", fontSize = 17.sp, fontWeight = FontWeight.Bold, color = NatBeamColors.InkDark)
                        Text(
                            "All peer connections, trackers, and temporary files have been closed and wiped from memory.",
                            fontSize = 12.sp,
                            color = NatBeamColors.InkSecondary,
                            textAlign = TextAlign.Center,
                            lineHeight = 18.sp
                        )
                        Button(
                            onClick = onStartNewSession,
                            shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = NatBeamColors.BrandBlue),
                            modifier = Modifier.height(44.dp)
                        ) {
                            Text("Start New Session", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            } else {
                PairingCard(
                    roomCode = state.roomCode,
                    sasWords = state.sasWords,
                    isHost = state.isHost,
                    inviteUrl = inviteUrl,
                    onCopyLink = { clipboard.setText(AnnotatedString(inviteUrl)) },
                    onShowQr = {
                        qrModal = QrModalData(
                            title = "Scan to join",
                            subtitle = "Room ${state.roomCode} · Opens HTTPS invite link",
                            payload = inviteUrl,
                            sasLabel = if (state.sasWords != "—") "Verify: ${state.sasWords}" else "Verify words appear once a peer connects",
                            copyLabel = "Copy Invite Link"
                        )
                    },
                    onScanQr = { showScanner = true },
                    onJoinRoom = onJoinRoom,
                    onEndSession = onEndSession
                )

                SendFilesCard(
                    canSend = canSend,
                    isHost = state.isHost,
                    hasPendingGuest = hasPendingGuest,
                    queuedCount = state.queuedShares.size,
                    onPickFiles = onPickFiles,
                    onSendQueued = onSendQueuedShares,
                    onClearQueued = onClearQueuedShares
                )

                TransfersCard(
                    transfers = state.transfers,
                    onOpenSavedUri = onOpenSavedUri,
                    onTogglePauseResume = onTogglePauseResume,
                    onCancelTransfer = onCancelTransfer,
                    onClearFinished = onClearFinishedTransfers
                )

                SharedClipboardCard(
                    canSend = canSend,
                    isHost = state.isHost,
                    hasPendingGuest = hasPendingGuest,
                    notes = state.notes,
                    onSendNote = onSendNote,
                    onCopyNote = { clipboard.setText(AnnotatedString(it)) }
                )

                PeersCard(
                    peers = state.peers,
                    isHost = state.isHost,
                    blockedReason = state.blockedReason,
                    onAcceptPeer = onAcceptPeer,
                    onDeclinePeer = onDeclinePeer,
                    onKickPeer = onKickPeer,
                    onDisconnectPeer = onDisconnectPeer
                )

                OfflineHotspotCard(
                    hotspot = state.hotspot,
                    lanRaceActive = state.lanRaceActive,
                    wifiQr = hotspotWifiQr,
                    browserUrl = hotspotBrowserUrl,
                    appQr = hotspotAppQr,
                    onStartHotspot = onStartHotspot,
                    onStopHotspot = onStopHotspot,
                    onRefreshHotspotIp = onRefreshHotspotIp,
                    onOpenHotspotSettings = onOpenHotspotSettings,
                    onShowBrowserQr = {
                        qrModal = QrModalData(
                            title = "Open in Browser (Offline)",
                            subtitle = "Opens http://${state.hotspot.hostIp}:${state.hotspot.httpPort} directly. IP+port alone also works via ECDH pairing.",
                            payload = hotspotBrowserUrl,
                            sasLabel = if (state.sasWords != "—") "Verify: ${state.sasWords}" else "Verify words appear after connecting",
                            copyLabel = "Copy URL",
                            wifiQr = hotspotWifiQr,
                            wifiSsid = state.hotspot.ssid,
                            wifiPassword = state.hotspot.password,
                            wifiNote = "Stock phone cameras cannot join Wi-Fi and open a URL from one QR. Join the Wi-Fi below first, then scan the URL QR above."
                        )
                    },
                    onShowAppQr = {
                        qrModal = QrModalData(
                            title = "1-Scan App Connect",
                            subtitle = "Joins hotspot & connects directly in NATBeam Android",
                            payload = hotspotAppQr,
                            copyLabel = "Copy App QR"
                        )
                    },
                    onCopy = { text -> clipboard.setText(AnnotatedString(text)) }
                )

            TrackersCard(
                trackers = state.trackers,
                feedUpdatedAt = state.feedUpdatedAt,
                onRetry = onRetryTrackers,
                onSyncFeed = onSyncFeed,
                onAddTracker = onAddTracker,
                onRemoveTracker = onRemoveTracker
            )

                DirectHandshakeCard(
                    signalOut = state.directSignalOut,
                    signalStatus = state.directSignalStatus,
                    onCreateOffer = onCreateDirectOffer,
                    onApplySignal = onApplyDirectSignal,
                    onCopyCode = { clipboard.setText(AnnotatedString(it)) },
                    onShowSignalQr = { token ->
                        val isAnswer = token.startsWith("NB2:")
                        qrModal = QrModalData(
                            title = if (isAnswer) "Answer QR Code" else "Offer QR Code",
                            subtitle = if (isAnswer) {
                                "Scan on Device 1 to finish pairing"
                            } else {
                                "Scan on Device 2 to create an answer"
                            },
                            payload = token,
                            copyLabel = "Copy Code"
                        )
                    }
                )
            }
        }
    }

    qrModal?.let { modal ->
        QrCodeDialog(
            data = modal,
            onCopy = { clipboard.setText(AnnotatedString(modal.payload)) },
            onDismiss = { qrModal = null }
        )
    }

    if (showScanner) {
        Dialog(
            onDismissRequest = { showScanner = false },
            properties = DialogProperties(usePlatformDefaultWidth = false)
        ) {
            QrScannerScreen(
                onQrScanned = { text ->
                    showScanner = false
                    onQrScanned(text)
                },
                onClose = { showScanner = false }
            )
        }
    }

    if (showSettings) {
        SettingsBottomSheet(
            settings = state.settings,
            onSave = { next, reconnect ->
                onSaveSettings(next, reconnect)
                showSettings = false
            },
            onClearCache = onClearCache,
            onDismiss = { showSettings = false }
        )
    }
}

@Composable
private fun NatBeamCard(content: @Composable () -> Unit) {
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = NatBeamColors.SurfaceWhite,
        border = BorderStroke(1.dp, NatBeamColors.LineBorder),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(18.dp)) {
            content()
        }
    }
}

@Composable
private fun PairingCard(
    roomCode: String,
    sasWords: String,
    isHost: Boolean,
    inviteUrl: String,
    onCopyLink: () -> Unit,
    onShowQr: () -> Unit,
    onScanQr: () -> Unit,
    onJoinRoom: (String) -> String?,
    onEndSession: () -> Unit
) {
    var roomCopied by remember { mutableStateOf(false) }
    var linkCopied by remember { mutableStateOf(false) }
    var joinOpen by remember { mutableStateOf(false) }
    var joinInput by remember { mutableStateOf("") }
    var joinError by remember { mutableStateOf("") }

    LaunchedEffect(roomCopied) {
        if (roomCopied) {
            delay(1500)
            roomCopied = false
        }
    }
    LaunchedEffect(linkCopied) {
        if (linkCopied) {
            delay(1600)
            linkCopied = false
        }
    }

    NatBeamCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.weight(1f)
            ) {
                Text("AES-256-GCM", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkSecondary)
                Text("·", fontSize = 12.sp, color = NatBeamColors.InkSubtle)
                Text(
                    if (sasWords != "—") "Verify: $sasWords" else "Verify: waiting",
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    color = NatBeamColors.InkSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text("·", fontSize = 12.sp, color = NatBeamColors.InkSubtle)
                Text(
                    if (isHost) "Host" else "Guest",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    color = NatBeamColors.InkSecondary
                )
            }
            TextButton(
                onClick = onEndSession,
                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                modifier = Modifier.height(28.dp)
            ) {
                Text("End Session", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.BadRed)
            }
        }

        Spacer(Modifier.height(12.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Surface(
                shape = RoundedCornerShape(12.dp),
                color = NatBeamColors.CanvasBg,
                border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                modifier = Modifier
                    .weight(1f)
                    .height(46.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .clickable(enabled = inviteUrl.isNotBlank()) {
                        onCopyLink()
                        roomCopied = true
                    }
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 14.dp),
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = if (roomCopied) "Link copied" else roomCode.ifBlank { "—" },
                        fontSize = 17.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace,
                        letterSpacing = 0.8.sp,
                        color = NatBeamColors.InkDark,
                        maxLines = 1
                    )
                    Spacer(Modifier.width(8.dp))
                    Icon(
                        if (roomCopied) Icons.Outlined.Check else Icons.Outlined.ContentCopy,
                        contentDescription = "Copy invite link",
                        tint = if (roomCopied) NatBeamColors.OkGreen else NatBeamColors.InkSubtle,
                        modifier = Modifier.size(16.dp)
                    )
                }
            }

            Button(
                onClick = {
                    onCopyLink()
                    linkCopied = true
                },
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(containerColor = NatBeamColors.BrandBlue),
                contentPadding = PaddingValues(horizontal = 16.dp),
                modifier = Modifier.height(46.dp)
            ) {
                Icon(
                    if (linkCopied) Icons.Outlined.Check else Icons.Outlined.Link,
                    contentDescription = null,
                    modifier = Modifier.size(17.dp)
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    if (linkCopied) "Copied" else "Copy Link",
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1
                )
            }
        }

        Spacer(Modifier.height(10.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            OutlinedButton(
                onClick = onShowQr,
                shape = RoundedCornerShape(12.dp),
                border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                contentPadding = PaddingValues(horizontal = 8.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = NatBeamColors.InkDark),
                modifier = Modifier.weight(1f).height(44.dp)
            ) {
                Icon(Icons.Outlined.QrCode2, contentDescription = null, tint = NatBeamColors.InkSecondary, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(5.dp))
                Text("Show QR", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
            }

            OutlinedButton(
                onClick = onScanQr,
                shape = RoundedCornerShape(12.dp),
                border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                contentPadding = PaddingValues(horizontal = 8.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = NatBeamColors.InkDark),
                modifier = Modifier.weight(1f).height(44.dp)
            ) {
                Icon(Icons.Outlined.QrCodeScanner, contentDescription = null, tint = NatBeamColors.InkSecondary, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(5.dp))
                Text("Scan QR", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
            }

            OutlinedButton(
                onClick = {
                    joinOpen = !joinOpen
                    joinError = ""
                },
                shape = RoundedCornerShape(12.dp),
                border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                contentPadding = PaddingValues(horizontal = 8.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = NatBeamColors.InkDark),
                modifier = Modifier.weight(1f).height(44.dp)
            ) {
                if (joinOpen) {
                    Icon(Icons.Outlined.Close, contentDescription = null, tint = NatBeamColors.InkSecondary, modifier = Modifier.size(15.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("Close", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                } else {
                    Text("Join Room", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                }
            }
        }

        AnimatedVisibility(visible = joinOpen) {
            Column(modifier = Modifier.padding(top = 14.dp)) {
                HorizontalDivider(color = NatBeamColors.LineBorder)
                Spacer(Modifier.height(12.dp))
                Text(
                    "Paste invite link or room code",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    color = NatBeamColors.InkSecondary
                )
                Spacer(Modifier.height(6.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    OutlinedTextField(
                        value = joinInput,
                        onValueChange = {
                            joinInput = it
                            if (joinError.isNotEmpty()) joinError = ""
                        },
                        placeholder = {
                            Text(
                                "https://lmehdi.netlify.app/?room=XXXX-XXXX#k=...",
                                fontSize = 11.sp,
                                fontFamily = FontFamily.Monospace,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        },
                        singleLine = true,
                        textStyle = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = NatBeamColors.InkDark),
                        shape = RoundedCornerShape(12.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedContainerColor = NatBeamColors.SurfaceWhite,
                            unfocusedContainerColor = NatBeamColors.CanvasBg,
                            focusedBorderColor = NatBeamColors.BrandBlue,
                            unfocusedBorderColor = NatBeamColors.LineBorder
                        ),
                        modifier = Modifier.weight(1f)
                    )
                    Button(
                        onClick = {
                            val err = onJoinRoom(joinInput)
                            if (err != null) {
                                joinError = err
                            } else {
                                joinInput = ""
                                joinError = ""
                                joinOpen = false
                            }
                        },
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = NatBeamColors.BrandBlue),
                        modifier = Modifier.height(50.dp)
                    ) {
                        Text("Connect", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
                if (joinError.isNotEmpty()) {
                    Spacer(Modifier.height(6.dp))
                    Text(joinError, fontSize = 12.sp, color = NatBeamColors.BadRed, fontWeight = FontWeight.Medium)
                }
            }
        }
    }
}

@Composable
private fun SendFilesCard(
    canSend: Boolean,
    isHost: Boolean,
    hasPendingGuest: Boolean,
    queuedCount: Int,
    onPickFiles: () -> Unit,
    onSendQueued: () -> Unit,
    onClearQueued: () -> Unit
) {
    val heading = when {
        canSend -> "Drop files to send peer-to-peer"
        hasPendingGuest && !isHost -> "Waiting for host to accept"
        else -> "Waiting for a verified peer"
    }
    val subtitle = when {
        canSend -> "Streams immediately with concurrent AES-256-GCM encryption and background SHA-256 verification."
        hasPendingGuest && !isHost -> "The host must approve your request before files or clipboard items can be exchanged."
        else -> "Share the invite link or QR code with your other device to connect directly."
    }

    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(NatBeamColors.SurfaceWhite)
            .drawBehind {
                drawRoundRect(
                    color = NatBeamColors.DashedBorder,
                    cornerRadius = CornerRadius(16.dp.toPx()),
                    style = Stroke(
                        width = 1.2.dp.toPx(),
                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(14f, 10f), 0f)
                    )
                )
            }
            .padding(horizontal = 24.dp, vertical = 28.dp)
    ) {
        Column(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Box(
                modifier = Modifier
                    .size(44.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(NatBeamColors.BrandBlueSoft),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    Icons.Outlined.ArrowUpward,
                    contentDescription = null,
                    tint = NatBeamColors.BrandBlue,
                    modifier = Modifier.size(21.dp)
                )
            }
            Spacer(Modifier.height(14.dp))
            Text(
                heading,
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold,
                color = NatBeamColors.InkDark,
                textAlign = TextAlign.Center
            )
            Spacer(Modifier.height(6.dp))
            Text(
                subtitle,
                fontSize = 12.sp,
                color = NatBeamColors.InkSecondary,
                textAlign = TextAlign.Center,
                lineHeight = 18.sp
            )
            Spacer(Modifier.height(18.dp))
            Button(
                onClick = onPickFiles,
                enabled = canSend,
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = NatBeamColors.BrandBlue,
                    disabledContainerColor = NatBeamColors.BrandBlue.copy(alpha = 0.4f),
                    disabledContentColor = Color.White.copy(alpha = 0.85f)
                ),
                contentPadding = PaddingValues(horizontal = 22.dp),
                modifier = Modifier.height(44.dp)
            ) {
                Text("Choose Files", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            }

            if (queuedCount > 0) {
                Spacer(Modifier.height(14.dp))
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = NatBeamColors.BrandBlueSoft,
                    border = BorderStroke(1.dp, NatBeamColors.BrandBorder),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            "$queuedCount shared file(s) ready",
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            color = NatBeamColors.InkDark
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            TextButton(onClick = onClearQueued) {
                                Text("Clear", fontSize = 12.sp, color = NatBeamColors.InkSecondary)
                            }
                            Button(
                                onClick = onSendQueued,
                                enabled = canSend,
                                shape = RoundedCornerShape(8.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = NatBeamColors.BrandBlue),
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                                modifier = Modifier.height(34.dp)
                            ) {
                                Text("Send Now", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TransfersCard(
    transfers: List<TransferState>,
    onOpenSavedUri: (String) -> Unit,
    onTogglePauseResume: (String) -> Unit,
    onCancelTransfer: (String) -> Unit,
    onClearFinished: () -> Unit
) {
    val hasFinished = transfers.any {
        it.status == TransferStatus.SAVED ||
            it.status == TransferStatus.VERIFIED ||
            it.status == TransferStatus.VERIFIED_GCM ||
            it.status == TransferStatus.FAILED ||
            it.status == TransferStatus.HASH_MISMATCH ||
            it.status == TransferStatus.CANCELLED
    }
    NatBeamCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Transfers", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                Text(
                    "${transfers.size}",
                    fontSize = 12.sp,
                    fontFamily = FontFamily.Monospace,
                    color = NatBeamColors.InkSubtle
                )
            }
            if (hasFinished) {
                TextButton(
                    onClick = onClearFinished,
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                    modifier = Modifier.height(28.dp)
                ) {
                    Text("Clear Finished", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkSecondary)
                }
            }
        }
        Spacer(Modifier.height(4.dp))
        Text(
            "Received files export to Downloads/NATBeam/. Temp cache files are deleted automatically right after saving.",
            fontSize = 11.sp,
            color = NatBeamColors.InkSubtle
        )
        Spacer(Modifier.height(10.dp))

        if (transfers.isEmpty()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(NatBeamColors.CanvasBg)
                    .padding(horizontal = 16.dp, vertical = 26.dp),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    "Sent and received files appear here with live speed, ETA, and SHA-256 verification.",
                    fontSize = 12.sp,
                    color = NatBeamColors.InkSubtle,
                    textAlign = TextAlign.Center,
                    lineHeight = 18.sp
                )
            }
        } else {
            transfers.forEachIndexed { index, item ->
                if (index > 0) {
                    HorizontalDivider(color = NatBeamColors.LineBorder, modifier = Modifier.padding(vertical = 12.dp))
                }
                TransferRow(
                    item = item,
                    onOpen = { item.savedUri?.let(onOpenSavedUri) },
                    onTogglePauseResume = { onTogglePauseResume(item.id) },
                    onCancel = { onCancelTransfer(item.id) }
                )
            }
        }
    }
}

@Composable
private fun TransferRow(
    item: TransferState,
    onOpen: () -> Unit,
    onTogglePauseResume: () -> Unit,
    onCancel: () -> Unit
) {
    val barColor = when (item.status) {
        TransferStatus.SAVED, TransferStatus.VERIFIED, TransferStatus.VERIFIED_GCM -> NatBeamColors.OkGreen
        TransferStatus.FAILED, TransferStatus.HASH_MISMATCH -> NatBeamColors.BadRed
        TransferStatus.CANCELLED -> NatBeamColors.DashedBorder
        else -> NatBeamColors.BrandBlue
    }
    val detailColor = when (item.status) {
        TransferStatus.SAVED, TransferStatus.VERIFIED, TransferStatus.VERIFIED_GCM -> NatBeamColors.OkGreen
        TransferStatus.FAILED, TransferStatus.HASH_MISMATCH -> NatBeamColors.BadRed
        else -> NatBeamColors.InkSubtle
    }

    Column {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                item.name,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                color = NatBeamColors.InkDark,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
            Spacer(Modifier.width(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (item.savedUri != null) {
                    OutlinedButton(
                        onClick = onOpen,
                        shape = RoundedCornerShape(8.dp),
                        border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = NatBeamColors.BrandBlue),
                        modifier = Modifier.height(34.dp)
                    ) {
                        Icon(Icons.Outlined.OpenInNew, contentDescription = null, modifier = Modifier.size(14.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("Open", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
                if (item.canPauseResume && (item.status == TransferStatus.ACTIVE || item.status == TransferStatus.PAUSED)) {
                    OutlinedButton(
                        onClick = onTogglePauseResume,
                        shape = RoundedCornerShape(8.dp),
                        border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = NatBeamColors.InkSecondary),
                        modifier = Modifier.height(34.dp)
                    ) {
                        Icon(
                            if (item.status == TransferStatus.PAUSED) Icons.Outlined.PlayArrow else Icons.Outlined.Pause,
                            contentDescription = null,
                            modifier = Modifier.size(15.dp)
                        )
                        Spacer(Modifier.width(3.dp))
                        Text(if (item.status == TransferStatus.PAUSED) "Resume" else "Pause", fontSize = 12.sp)
                    }
                }
                if (item.canCancel) {
                    OutlinedButton(
                        onClick = onCancel,
                        shape = RoundedCornerShape(8.dp),
                        border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = NatBeamColors.InkSecondary),
                        modifier = Modifier.height(34.dp)
                    ) {
                        Icon(Icons.Outlined.Close, contentDescription = null, modifier = Modifier.size(14.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("Cancel", fontSize = 12.sp)
                    }
                }
            }
        }
        Spacer(Modifier.height(4.dp))
        Text(
            item.detail,
            fontSize = 11.sp,
            fontFamily = FontFamily.Monospace,
            color = detailColor
        )
        Spacer(Modifier.height(8.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .height(6.dp)
                    .clip(RoundedCornerShape(999.dp))
                    .background(NatBeamColors.TrackBg)
            ) {
                val fraction = (item.progressPct.coerceIn(0, 100)) / 100f
                Box(
                    modifier = Modifier
                        .fillMaxWidth(fraction)
                        .height(6.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(barColor)
                )
            }
            Text(
                "${item.progressPct}%",
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
                color = NatBeamColors.InkSubtle,
                modifier = Modifier.width(36.dp),
                textAlign = TextAlign.End
            )
        }
    }
}

@Composable
private fun SharedClipboardCard(
    canSend: Boolean,
    isHost: Boolean,
    hasPendingGuest: Boolean,
    notes: List<SharedNoteState>,
    onSendNote: (String) -> Boolean,
    onCopyNote: (String) -> Unit
) {
    var draft by remember { mutableStateOf("") }
    var copiedNoteId by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(copiedNoteId) {
        if (copiedNoteId != null) {
            delay(1500)
            copiedNoteId = null
        }
    }

    val placeholder = when {
        canSend -> "Send text or links directly…"
        hasPendingGuest && !isHost -> "Waiting for host approval…"
        else -> "Connect a peer to send text or links…"
    }

    NatBeamCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("Shared Clipboard", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
            Text("End-to-end encrypted", fontSize = 11.sp, color = NatBeamColors.InkSubtle)
        }
        Spacer(Modifier.height(12.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            OutlinedTextField(
                value = draft,
                onValueChange = { draft = it },
                enabled = canSend,
                singleLine = true,
                placeholder = { Text(placeholder, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                textStyle = TextStyle(fontSize = 13.sp, color = NatBeamColors.InkDark),
                shape = RoundedCornerShape(12.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = NatBeamColors.SurfaceWhite,
                    unfocusedContainerColor = NatBeamColors.CanvasBg,
                    disabledContainerColor = NatBeamColors.CanvasBg,
                    focusedBorderColor = NatBeamColors.BrandBlue,
                    unfocusedBorderColor = NatBeamColors.LineBorder,
                    disabledBorderColor = NatBeamColors.LineBorder
                ),
                modifier = Modifier.weight(1f)
            )
            Button(
                onClick = {
                    if (onSendNote(draft)) draft = ""
                },
                enabled = canSend && draft.isNotBlank(),
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = NatBeamColors.BrandBlue,
                    disabledContainerColor = NatBeamColors.BrandBlue.copy(alpha = 0.4f),
                    disabledContentColor = Color.White.copy(alpha = 0.85f)
                ),
                contentPadding = PaddingValues(horizontal = 16.dp),
                modifier = Modifier.height(50.dp)
            ) {
                Icon(Icons.Outlined.Send, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text("Send", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            }
        }

        if (notes.isNotEmpty()) {
            Spacer(Modifier.height(10.dp))
            notes.forEachIndexed { idx, note ->
                if (idx > 0) HorizontalDivider(color = NatBeamColors.LineBorder)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 10.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.Top
                ) {
                    Text(
                        text = "${note.senderName}: ${note.text}",
                        fontSize = 13.sp,
                        color = NatBeamColors.InkDark,
                        modifier = Modifier.weight(1f)
                    )
                    if (!note.isSelf) {
                        Spacer(Modifier.width(8.dp))
                        OutlinedButton(
                            onClick = {
                                onCopyNote(note.text)
                                copiedNoteId = note.id
                            },
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = NatBeamColors.InkSecondary),
                            modifier = Modifier.height(34.dp)
                        ) {
                            Icon(
                                if (copiedNoteId == note.id) Icons.Outlined.Check else Icons.Outlined.ContentCopy,
                                contentDescription = null,
                                tint = if (copiedNoteId == note.id) NatBeamColors.OkGreen else NatBeamColors.InkSecondary,
                                modifier = Modifier.size(14.dp)
                            )
                            Spacer(Modifier.width(4.dp))
                            Text(if (copiedNoteId == note.id) "Copied" else "Copy", fontSize = 12.sp)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PeersCard(
    peers: List<PeerState>,
    isHost: Boolean,
    blockedReason: String,
    onAcceptPeer: (String) -> Unit,
    onDeclinePeer: (String) -> Unit,
    onKickPeer: (String) -> Unit,
    onDisconnectPeer: (String) -> Unit
) {
    val readyPeers = peers.filter { it.verified && it.securityReady }
    val handshakingCount = peers.size - readyPeers.size
    val approvedCount = readyPeers.count { it.admission == PeerAdmission.APPROVED }
    NatBeamCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("Connected Peers", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
            Text(
                "$approvedCount",
                fontSize = 12.sp,
                fontFamily = FontFamily.Monospace,
                color = NatBeamColors.InkSubtle
            )
        }
        Spacer(Modifier.height(10.dp))

        if (readyPeers.isEmpty()) {
            Text(
                text = when {
                    blockedReason.isNotEmpty() -> "Disconnected from this room."
                    handshakingCount > 0 -> "Verifying peer identity and secure session…"
                    else -> "No verified peer connected yet. Verified devices appear after cryptographic handshake."
                },
                fontSize = 12.sp,
                color = NatBeamColors.InkSubtle,
                lineHeight = 18.sp
            )
        } else {
            readyPeers.forEachIndexed { idx, peer ->
                if (idx > 0) HorizontalDivider(color = NatBeamColors.LineBorder, modifier = Modifier.padding(vertical = 10.dp))
                when {
                    peer.admission == PeerAdmission.PENDING && isHost -> {
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = NatBeamColors.BrandBlueSoft,
                            border = BorderStroke(1.dp, NatBeamColors.BrandBorder),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Column(modifier = Modifier.padding(14.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Text(
                                        "${peer.name} wants to join",
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = NatBeamColors.InkDark
                                    )
                                    Text("Pending", fontSize = 12.sp, fontWeight = FontWeight.Medium, color = NatBeamColors.WarnAmber)
                                }
                                Spacer(Modifier.height(4.dp))
                                if (peer.isIpOnlyPaired) {
                                    Text(
                                        "IP-only pairing · compare the verification words on both screens before accepting:",
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = NatBeamColors.WarnAmber
                                    )
                                    Spacer(Modifier.height(4.dp))
                                }
                                Text(
                                    "Verify: ${peer.sasWords.ifBlank { "—" }}${if (peer.isIpOnlyPaired) "" else " · approve to enable files and clipboard."}",
                                    fontSize = if (peer.isIpOnlyPaired) 13.sp else 12.sp,
                                    fontWeight = if (peer.isIpOnlyPaired) FontWeight.Bold else FontWeight.Normal,
                                    fontFamily = FontFamily.Monospace,
                                    color = if (peer.isIpOnlyPaired) NatBeamColors.InkDark else NatBeamColors.InkSecondary
                                )
                                Spacer(Modifier.height(12.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Button(
                                        onClick = { onAcceptPeer(peer.id) },
                                        shape = RoundedCornerShape(8.dp),
                                        colors = ButtonDefaults.buttonColors(containerColor = NatBeamColors.BrandBlue),
                                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 0.dp),
                                        modifier = Modifier.height(38.dp)
                                    ) {
                                        Text("Accept", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                    OutlinedButton(
                                        onClick = { onDeclinePeer(peer.id) },
                                        shape = RoundedCornerShape(8.dp),
                                        border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                                        colors = ButtonDefaults.outlinedButtonColors(
                                            containerColor = NatBeamColors.SurfaceWhite,
                                            contentColor = NatBeamColors.InkSecondary
                                        ),
                                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 0.dp),
                                        modifier = Modifier.height(38.dp)
                                    ) {
                                        Text("Decline", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                            }
                        }
                    }
                    peer.admission == PeerAdmission.PENDING -> {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text("Host found", fontSize = 13.sp, color = NatBeamColors.InkSecondary)
                                Text("Awaiting approval", fontSize = 12.sp, fontWeight = FontWeight.Medium, color = NatBeamColors.WarnAmber)
                            }
                            Text(
                                "Verify: ${peer.sasWords.ifBlank { "—" }} · Waiting for the host to accept.",
                                fontSize = 12.sp,
                                fontFamily = FontFamily.Monospace,
                                color = NatBeamColors.InkSubtle
                            )
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                                OutlinedButton(
                                    onClick = { onDisconnectPeer(peer.id) },
                                    shape = RoundedCornerShape(8.dp),
                                    border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                                    colors = ButtonDefaults.outlinedButtonColors(contentColor = NatBeamColors.InkSecondary),
                                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                                    modifier = Modifier.height(34.dp)
                                ) {
                                    Text("Cancel", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                }
                            }
                        }
                    }
                    else -> {
                        val devLabel = when (peer.deviceType) {
                            "mobile" -> "Phone"
                            "tablet" -> "Tablet"
                            else -> "Desktop"
                        }
                        val endpoint = peer.remoteIp?.let { ip ->
                            val formattedIp = if (ip.contains(":")) "[$ip]" else ip
                            val portPart = peer.remotePort?.let { ":$it" } ?: ""
                            val protoPart = peer.protocol?.let { " · $it" } ?: ""
                            "$formattedIp$portPart$protoPart"
                        }
                        Column {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(
                                    peer.name + if (peer.remoteIsHost) " (Host)" else "",
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = NatBeamColors.InkDark
                                )
                                Text("Approved", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.OkGreen)
                            }
                            Spacer(Modifier.height(8.dp))
                            PeerMetaRow("Verify", peer.sasWords.ifBlank { "—" })
                            PeerMetaRow("Device", "$devLabel · ${peer.os} · ${peer.browser}".trim(' ', '·'))
                            PeerMetaRow("Path", NatBeamProtocol.pathLabel(peer.candidateType, peer.transport))
                            if (endpoint != null) PeerMetaRow("Endpoint", endpoint)
                            if (peer.rttMs != null) PeerMetaRow("Latency", "${peer.rttMs} ms")
                            Spacer(Modifier.height(10.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.End
                            ) {
                                OutlinedButton(
                                    onClick = { if (isHost) onKickPeer(peer.id) else onDisconnectPeer(peer.id) },
                                    shape = RoundedCornerShape(8.dp),
                                    border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                                    colors = ButtonDefaults.outlinedButtonColors(contentColor = NatBeamColors.InkSecondary),
                                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 0.dp),
                                    modifier = Modifier.height(36.dp)
                                ) {
                                    Text("Disconnect", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PeerMetaRow(label: String, value: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 2.dp),
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Text(label, fontSize = 12.sp, color = NatBeamColors.InkSubtle)
        Spacer(Modifier.width(12.dp))
        Text(
            value,
            fontSize = 11.sp,
            fontFamily = FontFamily.Monospace,
            color = NatBeamColors.InkSecondary,
            textAlign = TextAlign.End
        )
    }
}

@Composable
private fun OfflineHotspotCard(
    hotspot: HotspotState,
    lanRaceActive: Boolean,
    wifiQr: String,
    browserUrl: String,
    appQr: String,
    onStartHotspot: () -> Unit,
    onStopHotspot: () -> Unit,
    onRefreshHotspotIp: () -> Unit,
    onOpenHotspotSettings: () -> Unit,
    onShowBrowserQr: () -> Unit,
    onShowAppQr: () -> Unit,
    onCopy: (String) -> Unit
) {
    NatBeamCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text("Offline Hotspot Server", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                Text(
                    text = when {
                        hotspot.active -> "Serving local web UI & TCP · ${hotspot.hostIp}:${hotspot.httpPort}"
                        lanRaceActive -> "Scanning local Wi-Fi first (NSD + UDP probe)…"
                        else -> "No router or internet? Host a hotspot and share QR codes."
                    },
                    fontSize = 11.sp,
                    color = NatBeamColors.InkSubtle
                )
            }
            if (hotspot.active) {
                OutlinedButton(
                    onClick = onStopHotspot,
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, NatBeamColors.BadBorder),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                    modifier = Modifier.height(36.dp)
                ) {
                    Text("Stop", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.BadRed)
                }
            } else {
                Button(
                    onClick = onStartHotspot,
                    enabled = !hotspot.starting,
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = NatBeamColors.BrandBlue),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                    modifier = Modifier.height(36.dp)
                ) {
                    Text(if (hotspot.starting) "Starting…" else "Start Hotspot", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }

        if (hotspot.errorMessage.isNotBlank()) {
            Spacer(Modifier.height(10.dp))
            Surface(
                shape = RoundedCornerShape(10.dp),
                color = NatBeamColors.WarnSoft,
                border = BorderStroke(1.dp, NatBeamColors.WarnBorder),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(hotspot.errorMessage, fontSize = 12.sp, color = NatBeamColors.WarnInk, lineHeight = 16.sp)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(
                            onClick = onOpenHotspotSettings,
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(1.dp, NatBeamColors.WarnBorder),
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
                            modifier = Modifier.height(34.dp)
                        ) {
                            Icon(Icons.Outlined.Settings, contentDescription = null, modifier = Modifier.size(14.dp), tint = NatBeamColors.WarnInk)
                            Spacer(Modifier.width(5.dp))
                            Text("Hotspot Settings", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.WarnInk)
                        }
                        OutlinedButton(
                            onClick = onRefreshHotspotIp,
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(1.dp, NatBeamColors.WarnBorder),
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
                            modifier = Modifier.height(34.dp)
                        ) {
                            Icon(Icons.Outlined.Refresh, contentDescription = null, modifier = Modifier.size(14.dp), tint = NatBeamColors.WarnInk)
                            Spacer(Modifier.width(5.dp))
                            Text("Refresh IP", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.WarnInk)
                        }
                    }
                }
            }
        }

        if (hotspot.active) {
            Spacer(Modifier.height(10.dp))
            Surface(
                shape = RoundedCornerShape(10.dp),
                color = NatBeamColors.CanvasBg,
                border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (hotspot.ssid.isNotBlank()) {
                        Text(
                            text = "Wi-Fi: ${hotspot.ssid}",
                            fontSize = 12.sp,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.SemiBold,
                            color = NatBeamColors.InkDark
                        )
                        Text(
                            text = "Password: ${hotspot.password}",
                            fontSize = 12.sp,
                            fontFamily = FontFamily.Monospace,
                            color = NatBeamColors.InkSecondary
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "http://${hotspot.hostIp}:${hotspot.httpPort}",
                            fontSize = 12.sp,
                            fontFamily = FontFamily.Monospace,
                            color = NatBeamColors.BrandBlue
                        )
                        IconButton(
                            onClick = { onCopy("http://${hotspot.hostIp}:${hotspot.httpPort}") },
                            modifier = Modifier.size(30.dp)
                        ) {
                            Icon(Icons.Outlined.ContentCopy, contentDescription = "Copy server address", modifier = Modifier.size(15.dp), tint = NatBeamColors.InkSecondary)
                        }
                    }
                    Text(
                        text = "Direct TCP port: ${hotspot.tcpPort} · Encryption key stays in QR fragment",
                        fontSize = 11.sp,
                        color = NatBeamColors.InkSubtle
                    )
                }
            }

            Spacer(Modifier.height(10.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (browserUrl.isNotBlank()) {
                    OutlinedButton(
                        onClick = onShowBrowserQr,
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
                        modifier = Modifier.weight(1f).height(42.dp)
                    ) {
                        Icon(Icons.Outlined.QrCode2, contentDescription = null, modifier = Modifier.size(16.dp), tint = NatBeamColors.InkSecondary)
                        Spacer(Modifier.width(6.dp))
                        Text("Browser QR", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark, maxLines = 1)
                    }
                }
                if (appQr.isNotBlank()) {
                    Button(
                        onClick = onShowAppQr,
                        shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = NatBeamColors.BrandBlue),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
                        modifier = Modifier.weight(1f).height(42.dp)
                    ) {
                        Icon(Icons.Outlined.QrCode2, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("App QR", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                    }
                }
            }
            if (wifiQr.isNotBlank()) {
                Spacer(Modifier.height(6.dp))
                Text(
                    "App QR joins Wi-Fi + connects in one scan. Browser QR includes the Wi-Fi join QR inside it.",
                    fontSize = 11.sp,
                    color = NatBeamColors.InkSubtle
                )
            }
        }
    }
}

@Composable
private fun TrackersCard(
    trackers: List<TrackerState>,
    feedUpdatedAt: Long,
    onRetry: () -> Unit,
    onSyncFeed: () -> Unit,
    onAddTracker: (String) -> String?,
    onRemoveTracker: (String) -> Unit
) {
    var manageOpen by remember { mutableStateOf(false) }
    var customUrl by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    val connectedCount = trackers.count { it.status == TrackerStatus.CONNECTED }
    val syncLabel = if (feedUpdatedAt > 0L) {
        "Synced " + DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(feedUpdatedAt))
    } else {
        "Auto-syncs every 6 h"
    }

    NatBeamCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.Top
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text("Discovery Trackers", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                Spacer(Modifier.height(2.dp))
                Text(
                    "$connectedCount/${trackers.size} connected · key never shared",
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    color = NatBeamColors.InkSubtle
                )
            }
            OutlinedButton(
                onClick = onRetry,
                shape = RoundedCornerShape(8.dp),
                border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = NatBeamColors.InkDark),
                modifier = Modifier.height(36.dp)
            ) {
                Icon(Icons.Outlined.Refresh, contentDescription = null, modifier = Modifier.size(15.dp))
                Spacer(Modifier.width(5.dp))
                Text("Retry", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
        }
        Spacer(Modifier.height(10.dp))

        trackers.forEachIndexed { idx, tracker ->
            if (idx > 0) HorizontalDivider(color = NatBeamColors.LineBorder)
            val statusColor = when (tracker.status) {
                TrackerStatus.CONNECTED -> NatBeamColors.OkGreen
                TrackerStatus.ERROR, TrackerStatus.TIMEOUT -> NatBeamColors.BadRed
                TrackerStatus.CONNECTING -> NatBeamColors.WarnAmber
                else -> NatBeamColors.InkSubtle
            }
            val statusText = when {
                tracker.status == TrackerStatus.CONNECTED && tracker.latencyMs != null ->
                    "connected · ${tracker.latencyMs} ms"
                else -> tracker.status.name.lowercase()
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    tracker.url.removePrefix("wss://"),
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    color = NatBeamColors.InkSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                Spacer(Modifier.width(8.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(statusText, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = statusColor)
                    if (manageOpen && tracker.isCustom) {
                        IconButton(
                            onClick = { onRemoveTracker(tracker.url) },
                            modifier = Modifier.size(26.dp)
                        ) {
                            Icon(Icons.Outlined.Close, contentDescription = "Remove tracker", modifier = Modifier.size(14.dp), tint = NatBeamColors.InkSubtle)
                        }
                    }
                }
            }
        }

        Spacer(Modifier.height(6.dp))
        Text(
            text = if (manageOpen) "Hide tracker controls" else "Manage trackers",
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
            color = NatBeamColors.InkSecondary,
            modifier = Modifier
                .clickable { manageOpen = !manageOpen }
                .padding(vertical = 4.dp)
        )

        AnimatedVisibility(visible = manageOpen) {
            Column(modifier = Modifier.padding(top = 10.dp)) {
                HorizontalDivider(color = NatBeamColors.LineBorder)
                Spacer(Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(syncLabel, fontSize = 12.sp, color = NatBeamColors.InkSubtle)
                    OutlinedButton(
                        onClick = onSyncFeed,
                        shape = RoundedCornerShape(8.dp),
                        border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                        modifier = Modifier.height(34.dp)
                    ) {
                        Text("Update list", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                    }
                }
                Spacer(Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    OutlinedTextField(
                        value = customUrl,
                        onValueChange = {
                            customUrl = it
                            if (error.isNotEmpty()) error = ""
                        },
                        singleLine = true,
                        placeholder = { Text("wss://your-tracker.example/announce", fontSize = 11.sp, fontFamily = FontFamily.Monospace) },
                        textStyle = TextStyle(fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = NatBeamColors.InkDark),
                        shape = RoundedCornerShape(10.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            unfocusedContainerColor = NatBeamColors.CanvasBg,
                            focusedBorderColor = NatBeamColors.BrandBlue,
                            unfocusedBorderColor = NatBeamColors.LineBorder
                        ),
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedButton(
                        onClick = {
                            val err = onAddTracker(customUrl)
                            if (err != null) error = err else {
                                customUrl = ""
                                error = ""
                            }
                        },
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                        modifier = Modifier.height(48.dp)
                    ) {
                        Text("Add", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                    }
                }
                if (error.isNotEmpty()) {
                    Spacer(Modifier.height(4.dp))
                    Text(error, fontSize = 11.sp, color = NatBeamColors.BadRed)
                }
            }
        }
    }
}

@Composable
private fun DirectHandshakeCard(
    signalOut: String,
    signalStatus: String,
    onCreateOffer: () -> Unit,
    onApplySignal: (String) -> Unit,
    onCopyCode: (String) -> Unit,
    onShowSignalQr: (String) -> Unit
) {
    var expanded by remember { mutableStateOf(false) }
    var signalIn by remember { mutableStateOf("") }
    var copied by remember { mutableStateOf(false) }

    LaunchedEffect(copied) {
        if (copied) {
            delay(1500)
            copied = false
        }
    }

    NatBeamCard {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable { expanded = !expanded },
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                "Direct handshake (if trackers are blocked)",
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                color = NatBeamColors.InkDark,
                modifier = Modifier.weight(1f)
            )
            Icon(
                if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                contentDescription = null,
                tint = NatBeamColors.InkSubtle
            )
        }

        AnimatedVisibility(visible = expanded) {
            Column(modifier = Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                HorizontalDivider(color = NatBeamColors.LineBorder)
                Text(
                    "Pair without trackers by trading a compressed Offer (NB1) and Answer (NB2) code over chat, email, or QR. Uses the exact same AES-256-GCM encryption.",
                    fontSize = 12.sp,
                    color = NatBeamColors.InkSecondary,
                    lineHeight = 17.sp
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = onCreateOffer,
                        shape = RoundedCornerShape(8.dp),
                        border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                        modifier = Modifier.height(38.dp)
                    ) {
                        Text("1. Create Offer", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                    }
                    if (signalOut.isNotBlank()) {
                        OutlinedButton(
                            onClick = {
                                onCopyCode(signalOut)
                                copied = true
                            },
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
                            modifier = Modifier.height(38.dp)
                        ) {
                            Icon(
                                if (copied) Icons.Outlined.Check else Icons.Outlined.ContentCopy,
                                contentDescription = null,
                                modifier = Modifier.size(14.dp),
                                tint = if (copied) NatBeamColors.OkGreen else NatBeamColors.InkDark
                            )
                            Spacer(Modifier.width(4.dp))
                            Text(if (copied) "Copied" else "Copy Code", fontSize = 12.sp, color = NatBeamColors.InkDark)
                        }
                        OutlinedButton(
                            onClick = { onShowSignalQr(signalOut) },
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
                            modifier = Modifier.height(38.dp)
                        ) {
                            Icon(Icons.Outlined.QrCode2, contentDescription = null, modifier = Modifier.size(14.dp), tint = NatBeamColors.InkDark)
                            Spacer(Modifier.width(4.dp))
                            Text("Show QR", fontSize = 12.sp, color = NatBeamColors.InkDark)
                        }
                    }
                }

                if (signalOut.isNotBlank()) {
                    OutlinedTextField(
                        value = signalOut,
                        onValueChange = {},
                        readOnly = true,
                        maxLines = 4,
                        textStyle = TextStyle(fontSize = 10.sp, fontFamily = FontFamily.Monospace, color = NatBeamColors.InkDark),
                        shape = RoundedCornerShape(10.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            unfocusedContainerColor = NatBeamColors.CanvasBg,
                            unfocusedBorderColor = NatBeamColors.LineBorder
                        ),
                        modifier = Modifier.fillMaxWidth()
                    )
                }

                HorizontalDivider(color = NatBeamColors.LineBorder)
                Text(
                    "Paste remote Offer (NB1) or Answer (NB2)",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    color = NatBeamColors.InkSecondary
                )
                OutlinedTextField(
                    value = signalIn,
                    onValueChange = { signalIn = it },
                    placeholder = { Text("NB1:z:... or NB2:z:...", fontSize = 11.sp, fontFamily = FontFamily.Monospace) },
                    minLines = 2,
                    maxLines = 4,
                    textStyle = TextStyle(fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = NatBeamColors.InkDark),
                    shape = RoundedCornerShape(10.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        unfocusedContainerColor = NatBeamColors.CanvasBg,
                        focusedBorderColor = NatBeamColors.BrandBlue,
                        unfocusedBorderColor = NatBeamColors.LineBorder
                    ),
                    modifier = Modifier.fillMaxWidth()
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    OutlinedButton(
                        onClick = { onApplySignal(signalIn) },
                        enabled = signalIn.isNotBlank(),
                        shape = RoundedCornerShape(8.dp),
                        border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                        modifier = Modifier.height(38.dp)
                    ) {
                        Text("Apply Code", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                    }
                    if (signalStatus.isNotBlank()) {
                        Text(signalStatus, fontSize = 12.sp, color = NatBeamColors.InkSubtle, modifier = Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

@Composable
private fun QrCodeDialog(
    data: QrModalData,
    onCopy: () -> Unit,
    onDismiss: () -> Unit
) {
    val bitmap = remember(data.payload) { QrCodeGenerator.generate(data.payload, 640) }
    val wifiBitmap = remember(data.wifiQr) {
        if (data.wifiQr.isNotBlank()) QrCodeGenerator.generate(data.wifiQr, 360) else null
    }
    var copied by remember { mutableStateOf(false) }

    LaunchedEffect(copied) {
        if (copied) {
            delay(1600)
            copied = false
        }
    }

    Dialog(onDismissRequest = onDismiss) {
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = NatBeamColors.SurfaceWhite,
            border = BorderStroke(1.dp, NatBeamColors.LineBorder)
        ) {
            Column(
                modifier = Modifier.padding(20.dp).verticalScroll(rememberScrollState()),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Text(data.title, fontSize = 17.sp, fontWeight = FontWeight.Bold, color = NatBeamColors.InkDark)
                Spacer(Modifier.height(4.dp))
                Text(data.subtitle, fontSize = 12.sp, color = NatBeamColors.InkSecondary, textAlign = TextAlign.Center)
                Spacer(Modifier.height(14.dp))
                if (bitmap != null) {
                    Image(
                        bitmap = bitmap.asImageBitmap(),
                        contentDescription = "Pairing QR code",
                        modifier = Modifier
                            .size(256.dp)
                            .border(1.dp, NatBeamColors.LineBorder, RoundedCornerShape(12.dp))
                            .padding(6.dp)
                    )
                }
                if (data.sasLabel.isNotBlank()) {
                    Spacer(Modifier.height(10.dp))
                    Text(
                        data.sasLabel,
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                        color = NatBeamColors.InkSecondary,
                        textAlign = TextAlign.Center
                    )
                }
                if (wifiBitmap != null) {
                    Spacer(Modifier.height(14.dp))
                    HorizontalDivider(color = NatBeamColors.LineBorder)
                    Spacer(Modifier.height(10.dp))
                    Text("Not on this Wi-Fi yet? Join Hotspot First", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                    Spacer(Modifier.height(6.dp))
                    Image(
                        bitmap = wifiBitmap.asImageBitmap(),
                        contentDescription = "Hotspot Wi-Fi QR code",
                        modifier = Modifier
                            .size(136.dp)
                            .border(1.dp, NatBeamColors.LineBorder, RoundedCornerShape(10.dp))
                            .padding(4.dp)
                    )
                    if (data.wifiSsid.isNotBlank()) {
                        Spacer(Modifier.height(6.dp))
                        Text(
                            "${data.wifiSsid} · ${data.wifiPassword}",
                            fontSize = 11.sp,
                            fontFamily = FontFamily.Monospace,
                            color = NatBeamColors.InkSecondary,
                            textAlign = TextAlign.Center
                        )
                    }
                    if (data.wifiNote.isNotBlank()) {
                        Spacer(Modifier.height(4.dp))
                        Text(data.wifiNote, fontSize = 10.sp, color = NatBeamColors.InkSubtle, textAlign = TextAlign.Center, lineHeight = 14.sp)
                    }
                }
                Spacer(Modifier.height(16.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OutlinedButton(
                        onClick = onDismiss,
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                        modifier = Modifier.weight(1f).height(42.dp)
                    ) {
                        Text("Close", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                    }
                    Button(
                        onClick = {
                            onCopy()
                            copied = true
                        },
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = NatBeamColors.BrandBlue),
                        modifier = Modifier.weight(1f).height(42.dp)
                    ) {
                        Text(if (copied) "Copied" else data.copyLabel, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SettingsBottomSheet(
    settings: AppSettings,
    onSave: (AppSettings, Boolean) -> Unit,
    onClearCache: () -> Unit,
    onDismiss: () -> Unit
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var webBaseUrl by remember { mutableStateOf(settings.webBaseUrl) }
    var deviceName by remember { mutableStateOf(settings.deviceName) }
    var trackersText by remember { mutableStateOf(settings.customTrackers.joinToString("\n")) }
    var turnEnabled by remember { mutableStateOf(settings.turn.enabled) }
    var turnUrl by remember { mutableStateOf(settings.turn.url) }
    var turnUser by remember { mutableStateOf(settings.turn.username) }
    var turnPass by remember { mutableStateOf(settings.turn.credential) }
    var autoAccept by remember { mutableStateOf(settings.autoAccept) }
    var hotspotSsid by remember { mutableStateOf(settings.preferredHotspotSsid) }
    var hotspotPassword by remember { mutableStateOf(settings.preferredHotspotPassword) }
    var error by remember { mutableStateOf("") }
    var cacheCleared by remember { mutableStateOf(false) }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = NatBeamColors.SurfaceWhite
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Column {
                Text("Settings", fontSize = 17.sp, fontWeight = FontWeight.Bold, color = NatBeamColors.InkDark)
                Text(
                    "Stored locally with EncryptedSharedPreferences. Zero accounts, zero telemetry.",
                    fontSize = 12.sp,
                    color = NatBeamColors.InkSubtle
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text("Web App Base URL (for invite links & QR)", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                OutlinedTextField(
                    value = webBaseUrl,
                    onValueChange = { webBaseUrl = it },
                    singleLine = true,
                    textStyle = TextStyle(fontSize = 12.sp, fontFamily = FontFamily.Monospace),
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth()
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text("Device Display Name", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                OutlinedTextField(
                    value = deviceName,
                    onValueChange = { deviceName = it.take(40) },
                    singleLine = true,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth()
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text("Custom Trackers (one wss:// URL per line)", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                OutlinedTextField(
                    value = trackersText,
                    onValueChange = { trackersText = it },
                    minLines = 2,
                    maxLines = 4,
                    placeholder = { Text("wss://your-tracker.example/announce", fontSize = 11.sp, fontFamily = FontFamily.Monospace) },
                    textStyle = TextStyle(fontSize = 11.sp, fontFamily = FontFamily.Monospace),
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth()
                )
            }

            Surface(
                shape = RoundedCornerShape(12.dp),
                color = NatBeamColors.CanvasBg,
                border = BorderStroke(1.dp, NatBeamColors.LineBorder)
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Custom TURN Relay (Optional)", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                            Text(
                                "Needed only for strict 5G ↔ 5G dual symmetric IPv4 CGNAT.",
                                fontSize = 11.sp,
                                color = NatBeamColors.InkSubtle
                            )
                        }
                        Switch(
                            checked = turnEnabled,
                            onCheckedChange = { turnEnabled = it },
                            colors = SwitchDefaults.colors(checkedTrackColor = NatBeamColors.BrandBlue)
                        )
                    }
                    if (turnEnabled) {
                        OutlinedTextField(
                            value = turnUrl,
                            onValueChange = {
                                turnUrl = it
                                if (error.isNotEmpty()) error = ""
                            },
                            singleLine = true,
                            placeholder = { Text("turns:turn.example.com:5349", fontSize = 12.sp, fontFamily = FontFamily.Monospace) },
                            textStyle = TextStyle(fontSize = 12.sp, fontFamily = FontFamily.Monospace),
                            shape = RoundedCornerShape(10.dp),
                            modifier = Modifier.fillMaxWidth()
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = turnUser,
                                onValueChange = { turnUser = it },
                                singleLine = true,
                                placeholder = { Text("Username", fontSize = 12.sp) },
                                shape = RoundedCornerShape(10.dp),
                                modifier = Modifier.weight(1f)
                            )
                            OutlinedTextField(
                                value = turnPass,
                                onValueChange = { turnPass = it },
                                singleLine = true,
                                visualTransformation = PasswordVisualTransformation(),
                                placeholder = { Text("Password", fontSize = 12.sp) },
                                shape = RoundedCornerShape(10.dp),
                                modifier = Modifier.weight(1f)
                            )
                        }
                    } else {
                        Text(
                            "No relay configured: pure P2P cannot punch through two strict carrier NATs simultaneously. Switch one device to Wi-Fi or IPv6 when needed.",
                            fontSize = 11.sp,
                            color = NatBeamColors.InkSubtle,
                            lineHeight = 16.sp
                        )
                    }
                }
            }

            Surface(
                shape = RoundedCornerShape(12.dp),
                color = NatBeamColors.CanvasBg,
                border = BorderStroke(1.dp, NatBeamColors.LineBorder)
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(14.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Auto-accept verified peers", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                        Text(
                            "OFF by default so the host must explicitly approve every guest.",
                            fontSize = 11.sp,
                            color = NatBeamColors.InkSubtle
                        )
                    }
                    Switch(
                        checked = autoAccept,
                        onCheckedChange = { autoAccept = it },
                        colors = SwitchDefaults.colors(checkedTrackColor = NatBeamColors.BrandBlue)
                    )
                }
            }

            Surface(
                shape = RoundedCornerShape(12.dp),
                color = NatBeamColors.CanvasBg,
                border = BorderStroke(1.dp, NatBeamColors.LineBorder)
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Offline Hotspot (Manual Fallback)", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                    Text(
                        "Android requires random credentials for in-app LocalOnlyHotspot. Enter your system Mobile Hotspot name and password here for manual fallback QRs.",
                        fontSize = 11.sp,
                        color = NatBeamColors.InkSubtle,
                        lineHeight = 15.sp
                    )
                    OutlinedTextField(
                        value = hotspotSsid,
                        onValueChange = { hotspotSsid = it.take(32) },
                        singleLine = true,
                        label = { Text("Hotspot Name (SSID)", fontSize = 11.sp) },
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = hotspotPassword,
                        onValueChange = { hotspotPassword = it.take(63) },
                        singleLine = true,
                        label = { Text("Hotspot Password", fontSize = 11.sp) },
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            }

            if (error.isNotEmpty()) {
                Text(error, fontSize = 12.sp, color = NatBeamColors.BadRed, fontWeight = FontWeight.Medium)
            }

            HorizontalDivider(color = NatBeamColors.LineBorder)

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                OutlinedButton(
                    onClick = {
                        onClearCache()
                        cacheCleared = true
                    },
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                    modifier = Modifier.height(40.dp)
                ) {
                    Icon(Icons.Outlined.DeleteOutline, contentDescription = null, modifier = Modifier.size(16.dp), tint = NatBeamColors.InkSecondary)
                    Spacer(Modifier.width(5.dp))
                    Text(if (cacheCleared) "Cache cleared" else "Clear cache", fontSize = 12.sp, color = NatBeamColors.InkSecondary)
                }

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = onDismiss,
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, NatBeamColors.LineBorder),
                        modifier = Modifier.height(40.dp)
                    ) {
                        Text("Cancel", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
                    }
                    Button(
                        onClick = {
                            if (turnEnabled && !NatBeamProtocol.isValidTurnUrl(turnUrl)) {
                                error = "TURN server URL must start with turn: or turns:."
                                return@Button
                            }
                            val custom = trackersText.lineSequence()
                                .mapNotNull { NatBeamProtocol.canonicalizeWss(it) }
                                .distinct()
                                .toList()
                            val next = AppSettings(
                                webBaseUrl = NatBeamProtocol.normalizeWebBaseUrl(webBaseUrl),
                                deviceName = deviceName.trim().ifEmpty { settings.deviceName }.take(40),
                                customTrackers = custom,
                                turn = TurnSettings(turnEnabled, turnUrl.trim(), turnUser.trim(), turnPass),
                                autoAccept = autoAccept,
                                preferredHotspotSsid = hotspotSsid.trim().ifEmpty { "NATBeam-Hotspot" }.take(32),
                                preferredHotspotPassword = hotspotPassword.take(63)
                            )
                            val reconnect = next.customTrackers != settings.customTrackers ||
                                next.turn.enabled != settings.turn.enabled ||
                                next.turn.url != settings.turn.url
                            onSave(next, reconnect)
                        },
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = NatBeamColors.BrandBlue),
                        modifier = Modifier.height(40.dp)
                    ) {
                        Text("Save Settings", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
    }
}
