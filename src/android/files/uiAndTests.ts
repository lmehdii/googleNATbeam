import type { AndroidProjectFile } from './types';

export const UI_AND_TEST_FILES: AndroidProjectFile[] = [
  {
    path: 'app/src/main/java/com/natbeam/app/ui/QrCodeGenerator.kt',
    category: 'ui',
    summary: 'ZXing crisp monochrome QR bitmap generator encoding full HTTPS invite URLs or NB1/NB2 tokens',
    content: `package com.natbeam.app.ui

import android.graphics.Bitmap
import android.graphics.Color
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel

object QrCodeGenerator {
    fun generate(content: String, sizePx: Int = 640): Bitmap? {
        if (content.isBlank()) return null
        return runCatching {
            val ecLevel = if (content.length > 110) ErrorCorrectionLevel.L else ErrorCorrectionLevel.M
            val hints = mapOf(
                EncodeHintType.ERROR_CORRECTION to ecLevel,
                EncodeHintType.MARGIN to 3,
                EncodeHintType.CHARACTER_SET to "UTF-8"
            )
            val matrix = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, sizePx, sizePx, hints)
            val width = matrix.width
            val height = matrix.height
            val pixels = IntArray(width * height)
            val dark = Color.parseColor("#0F172A")
            val light = Color.WHITE
            for (y in 0 until height) {
                val offset = y * width
                for (x in 0 until width) {
                    pixels[offset + x] = if (matrix.get(x, y)) dark else light
                }
            }
            Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888)
        }.getOrNull()
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/ui/QrScannerScreen.kt',
    category: 'ui',
    summary: 'CameraX + ML Kit QR scanner with viewfinder overlay, torch toggle, and gallery image fallback',
    content: `package com.natbeam.app.ui

import android.Manifest
import android.content.pm.PackageManager
import android.util.Size
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.OptIn
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.FlashOff
import androidx.compose.material.icons.outlined.FlashOn
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

@OptIn(ExperimentalGetImage::class)
@Composable
fun QrScannerScreen(
    onQrScanned: (String) -> Unit,
    onClose: () -> Unit
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    var hasPermission by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED
        )
    }
    var torchOn by remember { mutableStateOf(false) }
    var zoomedIn by remember { mutableStateOf(false) }
    var galleryMessage by remember { mutableStateOf("") }
    var boundCamera by remember { mutableStateOf<Camera?>(null) }
    val providerRef = remember { mutableStateOf<ProcessCameraProvider?>(null) }
    val analysisRef = remember { mutableStateOf<ImageAnalysis?>(null) }
    val delivered = remember { AtomicBoolean(false) }
    val disposed = remember { AtomicBoolean(false) }
    val scannerClosed = remember { AtomicBoolean(false) }
    val inFlightScans = remember { AtomicInteger(0) }
    val mainExecutor = remember(context) { ContextCompat.getMainExecutor(context) }

    val scanner = remember {
        val options = BarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
            .build()
        BarcodeScanning.getClient(options)
    }
    val executor = remember { Executors.newSingleThreadExecutor() }

    val closeScannerIfIdle = remember {
        {
            if (disposed.get() && inFlightScans.get() <= 0 && scannerClosed.compareAndSet(false, true)) {
                runCatching { scanner.close() }
            }
        }
    }

    val deliverQr: (String) -> Unit = remember(onQrScanned, mainExecutor) {
        { raw ->
            if (raw.isNotBlank() && delivered.compareAndSet(false, true)) {
                mainExecutor.execute { onQrScanned(raw) }
            }
        }
    }

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted -> hasPermission = granted }

    val galleryLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.PickVisualMedia()
    ) { uri ->
        if (uri == null || disposed.get()) return@rememberLauncherForActivityResult
        galleryMessage = "Scanning image…"
        runCatching {
            val image = InputImage.fromFilePath(context, uri)
            inFlightScans.incrementAndGet()
            scanner.process(image)
                .addOnSuccessListener { barcodes ->
                    val value = barcodes.firstNotNullOfOrNull { it.rawValue?.takeIf { s -> s.isNotBlank() } }
                    if (value != null) {
                        deliverQr(value)
                    } else if (!disposed.get()) {
                        galleryMessage = "No QR code found in the selected image."
                    }
                }
                .addOnFailureListener {
                    if (!disposed.get()) {
                        galleryMessage = "Could not read QR code from that image."
                    }
                }
                .addOnCompleteListener {
                    inFlightScans.decrementAndGet()
                    closeScannerIfIdle()
                }
        }.onFailure {
            if (!disposed.get()) {
                galleryMessage = "Could not open the selected image."
            }
        }
    }

    LaunchedEffect(Unit) {
        if (!hasPermission) {
            permissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    DisposableEffect(Unit) {
        onDispose {
            disposed.set(true)
            runCatching { analysisRef.value?.clearAnalyzer() }
            analysisRef.value = null
            runCatching { boundCamera?.cameraControl?.enableTorch(false) }
            boundCamera = null
            runCatching { providerRef.value?.unbindAll() }
            providerRef.value = null
            runCatching { if (!executor.isShutdown) executor.shutdown() }
            closeScannerIfIdle()
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF0F172A))
    ) {
        if (hasPermission) {
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { ctx ->
                    val previewView = PreviewView(ctx)
                    val scaleDetector = ScaleGestureDetector(
                        ctx,
                        object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
                            override fun onScale(detector: ScaleGestureDetector): Boolean {
                                val cam = boundCamera ?: return false
                                val state = cam.cameraInfo.zoomState.value ?: return false
                                val next = (state.zoomRatio * detector.scaleFactor)
                                    .coerceIn(state.minZoomRatio, state.maxZoomRatio)
                                runCatching { cam.cameraControl.setZoomRatio(next) }
                                zoomedIn = next >= 1.5f
                                return true
                            }
                        }
                    )
                    previewView.setOnTouchListener { view, event ->
                        scaleDetector.onTouchEvent(event)
                        if (event.action == MotionEvent.ACTION_UP && !scaleDetector.isInProgress) {
                            val cam = boundCamera
                            if (cam != null) {
                                runCatching {
                                    val point = previewView.meteringPointFactory.createPoint(event.x, event.y)
                                    val action = FocusMeteringAction.Builder(point).build()
                                    cam.cameraControl.startFocusAndMetering(action)
                                }
                            }
                            view.performClick()
                        }
                        true
                    }
                    val providerFuture = ProcessCameraProvider.getInstance(ctx)
                    providerFuture.addListener({
                        if (disposed.get()) return@addListener
                        runCatching {
                            val provider = providerFuture.get()
                            if (disposed.get()) return@addListener
                            providerRef.value = provider
                            val preview = Preview.Builder().build().also {
                                it.surfaceProvider = previewView.surfaceProvider
                            }
                            val resolutionSelector = ResolutionSelector.Builder()
                                .setResolutionStrategy(
                                    ResolutionStrategy(
                                        Size(1280, 720),
                                        ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER
                                    )
                                )
                                .build()
                            val analysis = ImageAnalysis.Builder()
                                .setResolutionSelector(resolutionSelector)
                                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                                .build()
                            analysisRef.value = analysis
                            analysis.setAnalyzer(executor) { imageProxy ->
                                if (disposed.get() || delivered.get()) {
                                    imageProxy.close()
                                    return@setAnalyzer
                                }
                                val mediaImage = imageProxy.image
                                if (mediaImage == null) {
                                    imageProxy.close()
                                    return@setAnalyzer
                                }
                                runCatching {
                                    val input = InputImage.fromMediaImage(
                                        mediaImage,
                                        imageProxy.imageInfo.rotationDegrees
                                    )
                                    inFlightScans.incrementAndGet()
                                    scanner.process(input)
                                        .addOnSuccessListener { barcodes ->
                                            if (disposed.get()) return@addOnSuccessListener
                                            val raw = barcodes.firstNotNullOfOrNull {
                                                it.rawValue?.takeIf { s -> s.isNotBlank() }
                                            }
                                            if (raw != null) {
                                                deliverQr(raw)
                                            }
                                        }
                                        .addOnFailureListener {
                                            // Ignore transient frame decode failures
                                        }
                                        .addOnCompleteListener {
                                            runCatching { imageProxy.close() }
                                            inFlightScans.decrementAndGet()
                                            closeScannerIfIdle()
                                        }
                                }.onFailure {
                                    runCatching { imageProxy.close() }
                                }
                            }
                            provider.unbindAll()
                            boundCamera = provider.bindToLifecycle(
                                lifecycleOwner,
                                CameraSelector.DEFAULT_BACK_CAMERA,
                                preview,
                                analysis
                            )
                        }
                    }, mainExecutor)
                    previewView
                }
            )

            Box(
                modifier = Modifier
                    .align(Alignment.Center)
                    .size(240.dp)
                    .border(2.5.dp, Color.White.copy(alpha = 0.9f), RoundedCornerShape(24.dp))
            )
        } else {
            Column(
                modifier = Modifier
                    .align(Alignment.Center)
                    .padding(32.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Text(
                    text = "Camera access needed",
                    color = Color.White,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.SemiBold
                )
                Spacer(Modifier.height(8.dp))
                Text(
                    text = "Grant camera permission to scan QR codes, or pick a screenshot from your gallery.",
                    color = Color(0xFFCBD5E1),
                    fontSize = 13.sp,
                    textAlign = TextAlign.Center
                )
                Spacer(Modifier.height(18.dp))
                Button(
                    onClick = { permissionLauncher.launch(Manifest.permission.CAMERA) },
                    colors = ButtonDefaults.buttonColors(containerColor = NatBeamColors.BrandBlue),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Text("Allow Camera")
                }
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .safeDrawingPadding()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(
                onClick = onClose,
                modifier = Modifier
                    .size(44.dp)
                    .background(Color.Black.copy(alpha = 0.45f), CircleShape)
            ) {
                Icon(Icons.Outlined.Close, contentDescription = "Close scanner", tint = Color.White)
            }

            Text(
                text = "Scan QR Code",
                color = Color.White,
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold
            )

            if (hasPermission && boundCamera?.cameraInfo?.hasFlashUnit() == true) {
                IconButton(
                    onClick = {
                        val next = !torchOn
                        torchOn = next
                        runCatching { boundCamera?.cameraControl?.enableTorch(next) }
                    },
                    modifier = Modifier
                        .size(44.dp)
                        .background(Color.Black.copy(alpha = 0.45f), CircleShape)
                ) {
                    Icon(
                        if (torchOn) Icons.Outlined.FlashOn else Icons.Outlined.FlashOff,
                        contentDescription = if (torchOn) "Turn off torch" else "Turn on torch",
                        tint = Color.White
                    )
                }
            } else {
                Spacer(Modifier.size(44.dp))
            }
        }

        Column(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .safeDrawingPadding()
                .padding(horizontal = 24.dp, vertical = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            if (galleryMessage.isNotBlank()) {
                Text(
                    text = galleryMessage,
                    color = Color(0xFFFDE68A),
                    fontSize = 12.sp,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(bottom = 10.dp)
                )
            }
            Text(
                text = "Tap to focus or pinch to zoom on a NATBeam QR",
                color = Color.White.copy(alpha = 0.9f),
                fontSize = 13.sp,
                textAlign = TextAlign.Center
            )
            if (hasPermission && boundCamera != null) {
                Spacer(Modifier.height(10.dp))
                OutlinedButton(
                    onClick = {
                        val cam = boundCamera ?: return@OutlinedButton
                        val state = cam.cameraInfo.zoomState.value ?: return@OutlinedButton
                        val nextZoom = if (zoomedIn) 1.0f else 2.0f
                        val clamped = nextZoom.coerceIn(state.minZoomRatio, state.maxZoomRatio)
                        runCatching { cam.cameraControl.setZoomRatio(clamped) }
                        zoomedIn = !zoomedIn
                    },
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.outlinedButtonColors(
                        containerColor = Color.Black.copy(alpha = 0.45f),
                        contentColor = Color.White
                    )
                ) {
                    Text(if (zoomedIn) "1× Zoom" else "2× Zoom", fontSize = 13.sp, fontWeight = FontWeight.Medium)
                }
            }
            Spacer(Modifier.height(12.dp))
            OutlinedButton(
                onClick = {
                    galleryLauncher.launch(
                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                    )
                },
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.outlinedButtonColors(
                    containerColor = Color.Black.copy(alpha = 0.45f),
                    contentColor = Color.White
                )
            ) {
                Icon(
                    Icons.Outlined.Image,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp)
                )
                Spacer(Modifier.size(8.dp))
                Text("Scan from Gallery", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/ui/NatBeamTheme.kt',
    category: 'ui',
    summary: 'Calm Material 3 theme using exact hex color tokens matching the NATBeam web app 1:1',
    content: `package com.natbeam.app.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

object NatBeamColors {
    val CanvasBg = Color(0xFFF5F7FA)
    val SurfaceWhite = Color(0xFFFFFFFF)
    val SurfaceMuted = Color(0xFFF0F3F8)
    val LineBorder = Color(0xFFE2E8F0)
    val DashedBorder = Color(0xFFCBD5E1)
    val InkDark = Color(0xFF0F172A)
    val InkSecondary = Color(0xFF475569)
    val InkSubtle = Color(0xFF64748B)
    val BrandBlue = Color(0xFF0D4A7D)
    val BrandBlueSoft = Color(0xFFEAF2F8)
    val BrandBorder = Color(0xFFBFDBFE)
    val OkGreen = Color(0xFF0D7A55)
    val OkSoft = Color(0xFFECFDF5)
    val WarnAmber = Color(0xFFB45309)
    val WarnInk = Color(0xFF78350F)
    val WarnSoft = Color(0xFFFFFBEB)
    val WarnBorder = Color(0xFFFDE68A)
    val BadRed = Color(0xFFB91C1C)
    val BadSoft = Color(0xFFFEF2F2)
    val BadBorder = Color(0xFFFECACA)
    val TrackBg = Color(0xFFE2E8F0)
}

private val LightPalette = lightColorScheme(
    primary = NatBeamColors.BrandBlue,
    onPrimary = Color.White,
    primaryContainer = NatBeamColors.BrandBlueSoft,
    onPrimaryContainer = NatBeamColors.BrandBlue,
    background = NatBeamColors.CanvasBg,
    onBackground = NatBeamColors.InkDark,
    surface = NatBeamColors.SurfaceWhite,
    onSurface = NatBeamColors.InkDark,
    surfaceVariant = NatBeamColors.SurfaceMuted,
    onSurfaceVariant = NatBeamColors.InkSecondary,
    outline = NatBeamColors.LineBorder,
    error = NatBeamColors.BadRed,
    errorContainer = NatBeamColors.BadSoft
)

@Composable
fun NatBeamTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = LightPalette,
        content = content
    )
}
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/ui/NatBeamViewModel.kt',
    category: 'ui',
    summary: 'Full end-to-end orchestrator: WebTorrent + WebRTC, Direct LAN TCP, Wi-Fi Direct, NB1/NB2, streaming transfers w/ background SHA-256 & Pause/Resume, FGS, Share Target',
    content: `package com.natbeam.app.ui

import android.Manifest
import android.app.Application
import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.OpenableColumns
import androidx.core.content.ContextCompat
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import com.natbeam.app.crypto.NatBeamCrypto
import com.natbeam.app.crypto.NatBeamCrypto.toHex
import com.natbeam.app.crypto.NatBeamProtocolV3
import com.natbeam.app.discovery.HotspotManager
import com.natbeam.app.discovery.LanBeaconDiscovery
import com.natbeam.app.discovery.LanDiscoveryManager
import com.natbeam.app.model.AppSettings
import com.natbeam.app.model.HotspotState
import com.natbeam.app.model.NatBeamUiState
import com.natbeam.app.model.PeerAdmission
import com.natbeam.app.model.PeerState
import com.natbeam.app.model.QueuedShareFile
import com.natbeam.app.model.SharedNoteState
import com.natbeam.app.model.TrackerState
import com.natbeam.app.model.TrackerStatus
import com.natbeam.app.model.TransferDirection
import com.natbeam.app.model.TransferState
import com.natbeam.app.model.TransferStatus
import com.natbeam.app.model.TransportKind
import com.natbeam.app.protocol.NatBeamProtocol
import com.natbeam.app.service.TransferForegroundService
import com.natbeam.app.signaling.WebTorrentTrackerClient
import com.natbeam.app.storage.SecureSettingsStore
import com.natbeam.app.storage.TempTransferStorage
import com.natbeam.app.transport.DirectLanTransport
import com.natbeam.app.transport.LocalWebServer
import com.natbeam.app.transport.WebRtcTransportManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.WebSocket
import org.json.JSONObject
import org.webrtc.DataChannel
import org.webrtc.PeerConnection
import java.io.File
import java.net.Socket
import java.security.KeyPair
import java.util.BitSet
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

class NatBeamViewModel(
    application: Application,
    private val savedStateHandle: SavedStateHandle
) : AndroidViewModel(application) {

    private class V3HandshakeState(
        val localEcdh: KeyPair = NatBeamCrypto.generateP256KeyPair(),
        val localNonce: ByteArray = NatBeamCrypto.randomBytes(NatBeamProtocolV3.NONCE_BYTES),
        var role: NatBeamProtocolV3.Role? = null,
        var remoteNonce: ByteArray? = null,
        var remoteIdPub: ByteArray? = null,
        var remoteEcdhPub: ByteArray? = null,
        var remoteIsHost: Boolean = false,
        var remoteCreatedAt: Long = 0L,
        var remoteHasRoomKey: Boolean = false,
        var transcriptHash: ByteArray? = null,
        var expectedRemoteMac: ByteArray? = null,
        var pendingCtx: NatBeamProtocolV3.V3SessionContext? = null,
        var pendingSas: String = ""
    )

    private data class PeerSession(
        val id: String,
        val transport: TransportKind,
        var instanceId: String = "",
        var trackerPeerId: String = "",
        var offerId: String = "",
        var isInitiator: Boolean = false,
        var pc: PeerConnection? = null,
        var dc: DataChannel? = null,
        var socket: Socket? = null,
        var wsClient: LocalWebServer.WsClient? = null,
        var verified: Boolean = false,
        var approved: Boolean = false,
        var remoteIsHost: Boolean = false,
        var remoteCreatedAt: Long = 0L,
        var pub: String = "",
        var sasWords: String = "",
        var lastSeenAt: Long = System.currentTimeMillis(),
        var lastHostSeq: Long = 0L,
        var isIpOnlyPaired: Boolean = false,
        var sessionKeyBytes: ByteArray? = null,
        var v3Ctx: NatBeamProtocolV3.V3SessionContext? = null,
        var hs: V3HandshakeState? = null,
        val createdAt: Long = System.currentTimeMillis(),
        var openedAt: Long = 0L,
        var name: String = "Remote device",
        var deviceType: String = "desktop",
        var os: String = "",
        var browser: String = "",
        var candidateType: String = "direct",
        var remoteIp: String? = null,
        var remotePort: Int? = null,
        var protocol: String? = null,
        var rttMs: Int? = null,
        var maxMsgSize: Int = 64 * 1024
    )

    private data class PendingOffer(
        val pc: PeerConnection,
        val dc: DataChannel,
        val sessionId: String,
        val createdAt: Long = System.currentTimeMillis()
    )

    private class ActiveSend(
        val id: String,
        val peerId: String,
        val uri: Uri,
        var name: String,
        var size: Long,
        var mime: String,
        val chunkSize: Int,
        val paused: AtomicBoolean = AtomicBoolean(false),
        val cancelled: AtomicBoolean = AtomicBoolean(false),
        val sentBytes: AtomicLong = AtomicLong(0L),
        var resumeOffset: Long = 0L,
        var job: Job? = null
    )

    private data class ActiveReceive(
        val id: String,
        val peerId: String,
        val name: String,
        val size: Long,
        val mime: String,
        val chunkSize: Int,
        val totalChunks: Long,
        val tempFile: File,
        var receivedBytes: Long = 0L,
        val receivedChunks: BitSet = BitSet(),
        var expectedSha256: String = "",
        var doneReceived: Boolean = false,
        var exportStarted: Boolean = false,
        val startMs: Long = System.currentTimeMillis(),
        var lastUiMs: Long = 0L,
        var lastNotifMs: Long = 0L
    )

    private val appContext = application.applicationContext
    private val settingsStore = SecureSettingsStore(appContext)
    private val tempStorage = TempTransferStorage(appContext)
    private val trackerClient = WebTorrentTrackerClient()
    private val lanDiscovery = LanDiscoveryManager(appContext)
    private val lanBeacon = LanBeaconDiscovery(appContext, viewModelScope)
    private val hotspotManager = HotspotManager(appContext)
    private val rtcManager = WebRtcTransportManager(appContext)
    private val connectivityManager =
        appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    private val wakeLock = (appContext.getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "natbeam:transfer")

    private val instanceId = UUID.randomUUID().toString().replace("-", "").take(12)
    private val createdAt = System.currentTimeMillis()
    private var peerId = NatBeamProtocol.generatePeerId()

    private var identityKeyPair: KeyPair = NatBeamCrypto.generateP256KeyPair()
    private var identityPubB64u: String = NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(identityKeyPair.public)
    private var pinnedHostPub: String? = null
    private var pinnedHostFp: String? = null
    private val hostSeq = AtomicLong(0L)
    private var sessionClosed: Boolean = false
    private var lastTrackerReconnectMs: Long = 0L

    private var roomCode: String = ""
    private var roomKeyBytes: ByteArray = ByteArray(32)
    private var roomKeyB64u: String = ""
    private var infoHashBinary: String = ""
    private var isHostRole: Boolean = true
    private var blockedReason: String = ""
    private var lanPort: Int = 0
    private var httpPort: Int = 0

    private var lanTransport: DirectLanTransport? = null
    private var localWebServer: LocalWebServer? = null
    private var roomSetupJob: Job? = null
    private var lanRaceJob: Job? = null
    private var heartbeatJob: Job? = null
    private val roomGeneration = AtomicLong(0L)
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    private val trackerSockets = ConcurrentHashMap<String, WebSocket>()
    private val trackerMap = ConcurrentHashMap<String, TrackerState>()
    private val pendingOffers = ConcurrentHashMap<String, PendingOffer>()
    private val answeredOfferIds = ConcurrentHashMap<String, Long>()
    private var pendingDirectOfferPc: PeerConnection? = null

    private val sessions = ConcurrentHashMap<String, PeerSession>()
    private val socketToSessionId = ConcurrentHashMap<Socket, String>()
    private val wsToSessionId = ConcurrentHashMap<String, String>()
    private val activeSends = ConcurrentHashMap<String, ActiveSend>()
    private val activeReceives = ConcurrentHashMap<String, ActiveReceive>()
    private val earlyChunks = ConcurrentHashMap<String, MutableList<Pair<Long, ByteArray>>>()

    private var feedTrackers: List<String> = emptyList()
    private var feedUpdatedAt: Long = 0L

    private val _uiState = MutableStateFlow(NatBeamUiState(settings = settingsStore.loadSettings()))
    val uiState: StateFlow<NatBeamUiState> = _uiState.asStateFlow()

    init {
        TransferForegroundService.onCancelRequested = { cancelAllActiveTransfers() }

        val (cachedUrls, cachedTs) = settingsStore.loadCachedFeed()
        feedTrackers = cachedUrls
        feedUpdatedAt = cachedTs

        registerConnectivityMonitor()
        startHeartbeatLoop()

        val savedHostRoom = savedStateHandle.get<String>("host_room_code")
        val savedHostKey = savedStateHandle.get<String>("host_room_key")
        if (!savedHostRoom.isNullOrBlank() && !savedHostKey.isNullOrBlank()) {
            startRoom(savedHostRoom, savedHostKey, asHost = true)
        } else {
            val newRoom = NatBeamProtocol.generateRoomCode()
            val newKey = NatBeamCrypto.encodeBase64Url(NatBeamCrypto.generateRoomKeyBytes())
            savedStateHandle["host_room_code"] = newRoom
            savedStateHandle["host_room_key"] = newKey
            startRoom(newRoom, newKey, asHost = true)
        }

        if (System.currentTimeMillis() - feedUpdatedAt > NatBeamProtocol.FEED_TTL_MS || feedTrackers.isEmpty()) {
            viewModelScope.launch { syncLiveTrackers(force = false) }
        }
    }

    private fun restoreOrPersistHostIdentity(room: String) {
        val saved = settingsStore.loadHostIdentity(room)
        if (saved != null) {
            val restored = runCatching {
                val kf = java.security.KeyFactory.getInstance("EC")
                val priv = kf.generatePrivate(java.security.spec.PKCS8EncodedKeySpec(NatBeamCrypto.decodeBase64Url(saved.privPkcs8B64u)))
                val pub = NatBeamCrypto.decodeUncompressedP256PublicKeyB64u(saved.pubB64u)
                KeyPair(pub, priv)
            }.getOrNull()
            if (restored != null) {
                identityKeyPair = restored
                identityPubB64u = saved.pubB64u
                hostSeq.set(saved.seq)
                return
            }
        }
        val privBytes = identityKeyPair.private.encoded
        if (privBytes != null && privBytes.isNotEmpty()) {
            settingsStore.saveHostIdentity(room, identityPubB64u, NatBeamCrypto.encodeBase64Url(privBytes), hostSeq.get())
        }
    }

    private fun persistHostSeq() {
        if (!isHostRole || roomCode.isBlank()) return
        val privBytes = identityKeyPair.private.encoded
        if (privBytes != null && privBytes.isNotEmpty()) {
            settingsStore.saveHostIdentity(roomCode, identityPubB64u, NatBeamCrypto.encodeBase64Url(privBytes), hostSeq.get())
        }
    }

    private fun keyFor(session: PeerSession): ByteArray = session.sessionKeyBytes ?: roomKeyBytes

    fun currentInviteUrl(): String =
        NatBeamProtocol.buildInviteUrl(
            _uiState.value.settings.webBaseUrl,
            roomCode,
            roomKeyB64u,
            if (isHostRole) identityPubB64u else (pinnedHostPub ?: pinnedHostFp)
        )

    fun startRoom(
        code: String,
        keyB64u: String?,
        asHost: Boolean,
        hostPubB64u: String? = null,
        hostFpB64u: String? = null,
        onLanReady: (() -> Unit)? = null
    ) {
        val normalized = NatBeamProtocol.normalizeRoomCode(code)
        val keyBytes = keyB64u?.let { runCatching { NatBeamCrypto.decodeBase64Url(it) }.getOrNull() }
            ?.takeIf { it.size == 32 }
            ?: NatBeamCrypto.generateRoomKeyBytes()
        val encodedKey = NatBeamCrypto.encodeBase64Url(keyBytes)

        val savedHost = savedStateHandle.get<String>("host_room_code")
        isHostRole = asHost || (savedHost != null && savedHost == normalized)
        if (isHostRole) {
            savedStateHandle["host_room_code"] = normalized
            savedStateHandle["host_room_key"] = encodedKey
            restoreOrPersistHostIdentity(normalized)
            pinnedHostPub = identityPubB64u
            pinnedHostFp = NatBeamCrypto.computeHostFingerprintB64u(identityPubB64u)
        } else {
            pinnedHostPub = hostPubB64u?.takeIf { it.isNotBlank() }
            pinnedHostFp = hostFpB64u?.takeIf { it.isNotBlank() }
                ?: pinnedHostPub?.let { NatBeamCrypto.computeHostFingerprintB64u(it).takeIf { f -> f.isNotEmpty() } }
        }

        val gen = roomGeneration.incrementAndGet()
        roomCode = normalized
        roomKeyBytes = keyBytes
        roomKeyB64u = encodedKey
        infoHashBinary = NatBeamCrypto.toLatin1String(NatBeamCrypto.deriveInfoHash(normalized))
        peerId = NatBeamProtocol.generatePeerId()
        blockedReason = ""
        sessionClosed = false
        if (!isHostRole) hostSeq.set(0L)

        _uiState.update {
            it.copy(
                roomCode = normalized,
                sasWords = "—",
                isHost = isHostRole,
                sessionClosed = false,
                blockedReason = "",
                peers = emptyList(),
                transfers = emptyList(),
                notes = emptyList(),
                directSignalOut = "",
                directSignalStatus = "",
                noticeTitle = "",
                noticeMessage = "",
                noticeIsError = false,
                lanRaceActive = true
            )
        }

        roomSetupJob?.cancel()
        lanRaceJob?.cancel()
        roomSetupJob = viewModelScope.launch(Dispatchers.IO) {
            runCatching { tearDownTransports() }
            runCatching { tempStorage.cleanupStaleFiles() }
            if (roomGeneration.get() != gen) return@launch

            runCatching { startLanLayer() }
            runCatching { startLocalWebServer() }
            if (roomGeneration.get() != gen) return@launch

            runCatching { onLanReady?.invoke() }

            // Happy Eyeballs LAN-first race: give NSD + UDP HMAC probe 900 ms before touching public trackers.
            lanRaceJob = viewModelScope.launch(Dispatchers.IO) {
                delay(NatBeamProtocol.LAN_HEAD_START_MS)
                if (roomGeneration.get() != gen) return@launch
                _uiState.update { it.copy(lanRaceActive = false) }
                val hasDirectLanPeer = sessions.values.any { it.transport != TransportKind.WEBRTC }
                if ((!hasDirectLanPeer || isHostRole) && !_uiState.value.hotspot.active && !sessionClosed) {
                    runCatching { reconnectTrackers(forceReset = false) }
                }
            }
        }
    }

    fun endSession() {
        sessionClosed = true
        _uiState.update {
            it.copy(
                sessionClosed = true,
                peers = emptyList(),
                lanRaceActive = false,
                directSignalOut = "",
                directSignalStatus = ""
            )
        }
        roomGeneration.incrementAndGet()
        roomSetupJob?.cancel()
        lanRaceJob?.cancel()
        viewModelScope.launch(Dispatchers.IO) {
            sessions.values.toList().forEach { s ->
                runCatching { sendControlBlocking(s, JSONObject().put("kind", "bye")) }
            }
            delay(80L)
            stopOfflineHotspot()
            runCatching { tearDownTransports() }
            runCatching { tempStorage.cleanupStaleFiles() }
        }
    }

    fun startNewSession() {
        val newRoom = NatBeamProtocol.generateRoomCode()
        val newKey = NatBeamCrypto.encodeBase64Url(NatBeamCrypto.generateRoomKeyBytes())
        savedStateHandle["host_room_code"] = newRoom
        savedStateHandle["host_room_key"] = newKey
        startRoom(newRoom, newKey, asHost = true)
    }

    fun clearFinishedTransfers() {
        _uiState.update { state ->
            state.copy(
                transfers = state.transfers.filter { t ->
                    t.status == TransferStatus.STARTING ||
                        t.status == TransferStatus.ACTIVE ||
                        t.status == TransferStatus.PAUSED ||
                        t.status == TransferStatus.VERIFYING
                }
            )
        }
    }

    fun joinRoomInput(rawInput: String): String? {
        val hs = NatBeamProtocol.parseHotspotAppQr(rawInput)
        if (hs != null) {
            handleHotspotAppJoin(hs)
            return null
        }
        val parsed = NatBeamProtocol.parseInviteInput(rawInput)
            ?: return "Enter a full NATBeam invite link containing #k=…."
        val keyToUse = parsed.key?.takeIf { it.isNotBlank() }
            ?: return "Room code alone has no encryption key. Paste the full invite link (#k=…) or scan the QR code."
        startRoom(
            parsed.room,
            keyToUse,
            asHost = false,
            hostPubB64u = parsed.hostPub,
            hostFpB64u = parsed.hostFp
        )
        return null
    }

    fun handleQrPayload(rawText: String) {
        val trimmed = rawText.trim()
        if (trimmed.startsWith("NB1:") || trimmed.startsWith("NB2:")) {
            applyDirectSignal(trimmed)
            return
        }
        val hs = NatBeamProtocol.parseHotspotAppQr(trimmed)
        if (hs != null) {
            handleHotspotAppJoin(hs)
            return
        }
        val parsed = NatBeamProtocol.parseInviteInput(trimmed)
        if (parsed != null) {
            val keyToUse = parsed.key?.takeIf { it.isNotBlank() }
            if (keyToUse == null) {
                showNotice(
                    "Missing encryption key",
                    "This QR code only contains a room code without #k=. Scan the host's invite QR code instead.",
                    isError = true
                )
                return
            }
            val lanProbeHost = runCatching {
                val uri = java.net.URI(trimmed)
                val host = uri.host.orEmpty()
                if (NatBeamProtocol.isPrivateLanHost(host)) host else null
            }.getOrNull()
            startRoom(
                code = parsed.room,
                keyB64u = keyToUse,
                asHost = false,
                hostPubB64u = parsed.hostPub,
                hostFpB64u = parsed.hostFp,
                onLanReady = lanProbeHost?.let { host ->
                    { lanTransport?.connect(host, NatBeamProtocol.LAN_TCP_PORT) }
                }
            )
        } else {
            showNotice("Invalid QR code", "Scan a NATBeam invite link, hotspot QR, or NB1/NB2 handshake QR.", isError = true)
        }
    }

    private fun handleHotspotAppJoin(hs: NatBeamProtocol.HotspotJoinPayload) {
        startRoom(
            code = hs.room,
            keyB64u = hs.key,
            asHost = false,
            hostPubB64u = hs.hostPub,
            hostFpB64u = hs.hostFp,
            onLanReady = {
                if (hs.ssid.isNotBlank()) {
                    hotspotManager.connectGuestToHotspot(
                        ssid = hs.ssid,
                        password = hs.password,
                        onConnected = {
                            lanTransport?.connect(hs.hostIp, hs.tcpPort)
                            showNotice("Offline Hotspot", "Connected to host Wi-Fi. Linking directly…", isError = false)
                        },
                        onUnavailable = {
                            showNotice(
                                "Join Wi-Fi manually",
                                "Connect to \${hs.ssid} in Wi-Fi settings, then tap Retry or rescan.",
                                isError = true
                            )
                        }
                    )
                } else {
                    lanTransport?.connect(hs.hostIp, hs.tcpPort)
                }
            }
        )
        showNotice("Offline Hotspot", "Joining \${hs.ssid.ifBlank { "host hotspot" }}…", isError = false)
    }

    fun handleDeepLink(uri: Uri) {
        val raw = uri.toString()
        if (raw.startsWith("natbeam-hs://", ignoreCase = true)) {
            handleQrPayload(raw)
            return
        }
        val parsed = NatBeamProtocol.parseInviteInput(raw) ?: return
        val savedHost = savedStateHandle.get<String>("host_room_code")
        val asHost = savedHost != null && savedHost == parsed.room
        val keyToUse = parsed.key?.takeIf { it.isNotBlank() }
        if (keyToUse == null) {
            if (!asHost) {
                showNotice(
                    "Missing encryption key",
                    "This invite link is missing the #k= encryption key. Ask the host for the full link or QR.",
                    isError = true
                )
            }
            return
        }
        startRoom(parsed.room, keyToUse, asHost = asHost, hostPubB64u = parsed.hostPub, hostFpB64u = parsed.hostFp)
    }

    fun enqueueSharedUris(uris: List<Uri>) {
        if (uris.isEmpty()) return
        viewModelScope.launch(Dispatchers.IO) {
            val items = uris.mapNotNull { uri ->
                val meta = queryFileMeta(uri)
                QueuedShareFile(uri.toString(), meta.name, meta.size)
            }
            if (items.isNotEmpty()) {
                _uiState.update { state -> state.copy(queuedShares = (state.queuedShares + items).distinctBy { it.uriString }) }
                val hasApproved = sessions.values.any { it.verified && it.approved }
                if (hasApproved && blockedReason.isEmpty()) {
                    sendQueuedShares()
                }
            }
        }
    }

    fun sendQueuedShares() {
        val queued = _uiState.value.queuedShares
        if (queued.isEmpty()) return
        val uris = queued.map { Uri.parse(it.uriString) }
        _uiState.update { it.copy(queuedShares = emptyList()) }
        sendFiles(uris)
    }

    fun clearQueuedShares() {
        _uiState.update { it.copy(queuedShares = emptyList()) }
    }

    // --- Trackers ---

    fun retryTrackers() {
        reconnectTrackers(forceReset = true)
    }

    fun syncLiveTrackers(force: Boolean) {
        if (!force && System.currentTimeMillis() - feedUpdatedAt < NatBeamProtocol.FEED_TTL_MS && feedTrackers.isNotEmpty()) {
            return
        }
        viewModelScope.launch {
            val live = trackerClient.fetchLiveTrackers()
            if (live.isNotEmpty()) {
                feedTrackers = live
                feedUpdatedAt = System.currentTimeMillis()
                settingsStore.saveCachedFeed(live, feedUpdatedAt)
                _uiState.update { it.copy(feedUpdatedAt = feedUpdatedAt) }
                reconnectTrackers(forceReset = false)
            }
        }
    }

    fun addCustomTracker(rawUrl: String): String? {
        val canon = NatBeamProtocol.canonicalizeWss(rawUrl) ?: return "Enter a valid wss:// tracker URL."
        val current = _uiState.value.settings
        if (canon in current.customTrackers) return null
        val updated = current.copy(customTrackers = current.customTrackers + canon)
        saveSettings(updated, reconnect = true)
        return null
    }

    fun removeCustomTracker(url: String) {
        val current = _uiState.value.settings
        val updated = current.copy(customTrackers = current.customTrackers.filterNot { it == url })
        saveSettings(updated, reconnect = true)
    }

    private fun reconnectTrackers(forceReset: Boolean = false) {
        if (sessionClosed) return
        lastTrackerReconnectMs = System.currentTimeMillis()

        val custom = _uiState.value.settings.customTrackers
        val merged = NatBeamProtocol.mergeTrackers(custom, feedTrackers)
        val mergedSet = merged.toSet()

        // Close sockets no longer in merged list or when forceReset is requested.
        trackerSockets.keys.toList().forEach { url ->
            val st = trackerMap[url]?.status
            val keepHealthy = !forceReset && url in mergedSet &&
                (st == TrackerStatus.CONNECTED || st == TrackerStatus.CONNECTING)
            if (!keepHealthy) {
                trackerSockets.remove(url)?.let { runCatching { it.close(1000, "reset") } }
                if (url !in mergedSet) trackerMap.remove(url)
            }
        }

        merged.forEach { url ->
            val existing = trackerMap[url]
            val isHealthy = !forceReset && trackerSockets.containsKey(url) &&
                (existing?.status == TrackerStatus.CONNECTED || existing?.status == TrackerStatus.CONNECTING)
            if (!isHealthy) {
                trackerMap[url] = TrackerState(url = url, status = TrackerStatus.CONNECTING, isCustom = url in custom)
            }
        }
        publishTrackers()

        merged.forEach { url ->
            val existing = trackerMap[url]
            val isHealthy = !forceReset && trackerSockets.containsKey(url) &&
                (existing?.status == TrackerStatus.CONNECTED || existing?.status == TrackerStatus.CONNECTING)
            if (isHealthy) return@forEach

            val ws = trackerClient.connect(
                url = url,
                onOpen = { socket, rtt ->
                    trackerMap[url] = TrackerState(url, TrackerStatus.CONNECTED, rtt, url in custom)
                    publishTrackers()
                    viewModelScope.launch { announceOffers(socket) }
                },
                onMessage = { socket, json ->
                    handleTrackerMessage(socket, json)
                },
                onState = { stateName ->
                    val status = when (stateName) {
                        "connecting" -> TrackerStatus.CONNECTING
                        "connected" -> TrackerStatus.CONNECTED
                        "closed" -> TrackerStatus.CLOSED
                        else -> TrackerStatus.ERROR
                    }
                    val prev = trackerMap[url]
                    trackerMap[url] = TrackerState(
                        url = url,
                        status = status,
                        latencyMs = if (status == TrackerStatus.CONNECTED) prev?.latencyMs else null,
                        isCustom = url in custom
                    )
                    publishTrackers()
                }
            )
            trackerSockets[url] = ws
        }
    }

    private fun publishTrackers() {
        val sorted = trackerMap.values.sortedWith(
            compareBy<TrackerState>(
                {
                    when (it.status) {
                        TrackerStatus.CONNECTED -> 0
                        TrackerStatus.CONNECTING -> 1
                        TrackerStatus.READY -> 2
                        else -> 3
                    }
                },
                { it.latencyMs ?: Long.MAX_VALUE }
            )
        )
        _uiState.update { it.copy(trackers = sorted, feedUpdatedAt = feedUpdatedAt) }
    }

    private suspend fun announceOffers(socket: WebSocket) {
        if (blockedReason.isNotEmpty()) return
        val offers = mutableListOf<Pair<String, String>>()
        repeat(2) {
            val offerId = NatBeamCrypto.randomBytes(8).toHex()
            val pair = createRtcOfferEntry(offerId)
            if (pair != null) {
                val (pc, dc, sdp) = pair
                pendingOffers[offerId] = PendingOffer(
                    pc = pc,
                    dc = dc,
                    sessionId = "rtc-\$offerId",
                    createdAt = System.currentTimeMillis()
                )
                offers.add(offerId to sdp)
            }
        }
        if (offers.isNotEmpty()) {
            socket.send(trackerClient.buildOffersAnnounce(infoHashBinary, peerId, offers))
        }
    }

    private suspend fun createRtcOfferEntry(offerId: String): Triple<PeerConnection, DataChannel, String>? {
        val sessionId = "rtc-\$offerId"
        val pc = rtcManager.createPeerConnection(
            turn = _uiState.value.settings.turn,
            onDataChannel = { _ ->
                // Offerer already owns the locally created DataChannel.
            },
            onIceStateChanged = { state ->
                if (state == PeerConnection.IceConnectionState.FAILED ||
                    state == PeerConnection.IceConnectionState.CLOSED
                ) {
                    handleSessionDisconnected(sessionId)
                }
            }
        ) ?: return null

        val dc = rtcManager.createOrderedDataChannel(pc) ?: run {
            rtcManager.closePeerConnection(pc)
            return null
        }
        val session = PeerSession(
            id = sessionId,
            transport = TransportKind.WEBRTC,
            offerId = offerId,
            isInitiator = true,
            pc = pc,
            dc = dc
        )
        sessions[sessionId] = session
        bindDataChannel(sessionId, dc)

        val sdp = rtcManager.createOfferAndWaitIce(pc, 1500L) ?: run {
            sessions.remove(sessionId)
            rtcManager.closePeerConnection(pc)
            return null
        }
        return Triple(pc, dc, sdp)
    }

    private fun handleTrackerMessage(socket: WebSocket, json: JSONObject) {
        if (blockedReason.isNotEmpty()) return
        val remotePeerId = json.optString("peer_id", "")
        if (remotePeerId == peerId) return

        val offerObj = json.optJSONObject("offer")
        val offerId = json.optString("offer_id", "")
        if (offerObj != null && offerId.isNotBlank() && remotePeerId.isNotBlank()) {
            val alreadyApproved = sessions.values.any {
                it.trackerPeerId == remotePeerId && it.verified && it.approved && it.openedAt > 0L
            }
            if (alreadyApproved) return
            if (answeredOfferIds.putIfAbsent(offerId, System.currentTimeMillis()) != null) return
            val sdp = offerObj.optString("sdp", "")
            if (sdp.isNotBlank()) {
                viewModelScope.launch {
                    val sessionId = "rtc-ans-\$offerId-\${remotePeerId.take(6)}"
                    val pc = rtcManager.createPeerConnection(
                        turn = _uiState.value.settings.turn,
                        onDataChannel = { dc ->
                            sessions[sessionId]?.dc = dc
                            bindDataChannel(sessionId, dc)
                        },
                        onIceStateChanged = { state ->
                            if (state == PeerConnection.IceConnectionState.FAILED ||
                                state == PeerConnection.IceConnectionState.CLOSED
                            ) {
                                handleSessionDisconnected(sessionId)
                            }
                        }
                    ) ?: return@launch
                    sessions[sessionId] = PeerSession(
                        id = sessionId,
                        transport = TransportKind.WEBRTC,
                        trackerPeerId = remotePeerId,
                        offerId = offerId,
                        isInitiator = false,
                        pc = pc
                    )
                    val answerSdp = rtcManager.createAnswerAndWaitIce(pc, sdp, 1500L)
                    if (answerSdp != null) {
                        socket.send(
                            trackerClient.buildAnswerAnnounce(infoHashBinary, peerId, remotePeerId, offerId, answerSdp)
                        )
                    } else {
                        sessions.remove(sessionId)
                        rtcManager.closePeerConnection(pc)
                    }
                }
            }
            return
        }

        val answerObj = json.optJSONObject("answer")
        if (answerObj != null && offerId.isNotBlank()) {
            val answerSdp = answerObj.optString("sdp", "")
            val entry = pendingOffers.remove(offerId) ?: return
            val alreadyApproved = sessions.values.any {
                it.trackerPeerId == remotePeerId && it.verified && it.approved && it.openedAt > 0L
            }
            if (alreadyApproved) {
                closeSession(entry.sessionId)
                return
            }
            sessions[entry.sessionId]?.trackerPeerId = remotePeerId
            if (answerSdp.isNotBlank()) {
                viewModelScope.launch {
                    rtcManager.setRemoteAnswer(entry.pc, answerSdp)
                }
            }
        }
    }

    private fun bindDataChannel(sessionId: String, dc: DataChannel) {
        rtcManager.attachDataChannelObserver(
            dc = dc,
            onOpen = {
                val session = sessions[sessionId] ?: return@attachDataChannelObserver
                val now = System.currentTimeMillis()
                session.openedAt = now
                session.lastSeenAt = now
                sendHsInit(session)
            },
            onClose = {
                val current = sessions[sessionId]
                if (current == null || current.dc !== dc) return@attachDataChannelObserver
                handleSessionDisconnected(sessionId)
            },
            onText = { raw ->
                val session = sessions[sessionId] ?: return@attachDataChannelObserver
                val outer = runCatching { JSONObject(raw) }.getOrNull() ?: return@attachDataChannelObserver
                val ctx = session.v3Ctx
                if (ctx != null) {
                    // Strict no-downgrade: once v3Ctx is active, reject non-_nb3 envelopes.
                    val decrypted = decryptControlV3Envelope(ctx, outer) ?: return@attachDataChannelObserver
                    handleControlMessage(session, decrypted, usedV3 = true)
                    return@attachDataChannelObserver
                }
                if (outer.has("_nb3")) return@attachDataChannelObserver
                val decrypted = runCatching { NatBeamCrypto.decryptControlEnvelope(keyFor(session), raw) }.getOrNull()
                    ?: return@attachDataChannelObserver
                handleControlMessage(session, decrypted, usedV3 = false)
            },
            onBinary = { bytes ->
                val session = sessions[sessionId] ?: return@attachDataChannelObserver
                handleIncomingBinary(session, bytes, isPlainLan = false)
            }
        )
    }

    // --- Direct LAN TCP, UDP HMAC Beacon & Offline Hotspot ---

    private fun startLanLayer() {
        val tag = NatBeamCrypto.deriveLanServiceTag(roomCode, roomKeyBytes)
        val transport = DirectLanTransport(
            scope = viewModelScope,
            roomKey = roomKeyBytes,
            onConnected = { socket, _ ->
                val sid = "lan-\${UUID.randomUUID().toString().take(8)}"
                val session = PeerSession(
                    id = sid,
                    transport = TransportKind.DIRECT_LAN,
                    socket = socket,
                    openedAt = System.currentTimeMillis(),
                    candidateType = "host",
                    remoteIp = socket.inetAddress?.hostAddress,
                    remotePort = socket.port,
                    protocol = "TCP"
                )
                sessions[sid] = session
                socketToSessionId[socket] = sid
                sendHsInit(session)
            },
            onControl = { rawJson, socket, usedV3 ->
                val sid = socketToSessionId[socket] ?: return@DirectLanTransport
                val session = sessions[sid] ?: return@DirectLanTransport
                val json = runCatching { JSONObject(rawJson) }.getOrNull() ?: return@DirectLanTransport
                handleControlMessage(session, json, usedV3 = usedV3)
            },
            onBinary = { bytes, socket ->
                val sid = socketToSessionId[socket] ?: return@DirectLanTransport
                val session = sessions[sid] ?: return@DirectLanTransport
                handleIncomingBinary(session, bytes, isPlainLan = true)
            },
            onResumeRequested = { rawJson, socket ->
                val sid = socketToSessionId[socket] ?: return@DirectLanTransport
                val session = sessions[sid] ?: return@DirectLanTransport
                if (!NatBeamProtocol.canProcessControl(session.verified, session.approved, "file:resume")) return@DirectLanTransport
                val json = runCatching { JSONObject(rawJson) }.getOrNull() ?: return@DirectLanTransport
                val id = json.optString("id", "")
                val offset = json.optLong("offset", 0L)
                val send = activeSends[id] ?: return@DirectLanTransport
                if (send.peerId != session.id) return@DirectLanTransport
                send.resumeOffset = offset.coerceAtLeast(0L)
            },
            onDisconnected = { socket ->
                val sid = socketToSessionId.remove(socket) ?: return@DirectLanTransport
                handleSessionDisconnected(sid)
            }
        )
        lanTransport = transport
        lanPort = runCatching { transport.startServer(NatBeamProtocol.LAN_TCP_PORT) }.getOrDefault(0)
        if (lanPort > 0) {
            val prefix = instanceId.take(6)
            val connectIfNew: (String, Int) -> Unit = { host, port ->
                if (blockedReason.isEmpty()) {
                    val alreadyConnected = sessions.values.any {
                        it.transport == TransportKind.DIRECT_LAN && it.remoteIp == host
                    }
                    if (!alreadyConnected) transport.connect(host, port)
                }
            }
            lanDiscovery.advertise(tag, prefix, lanPort)
            lanDiscovery.discover(tag) { host, port -> connectIfNew(host, port) }
            lanBeacon.start(
                hmacRoomTag = tag,
                instancePrefix = prefix,
                tcpPort = lanPort,
                shouldPause = { sessions.values.any { it.verified && it.approved } }
            ) { host, port, _ -> connectIfNew(host, port) }
        }
    }

    private fun startLocalWebServer() {
        localWebServer?.stop()
        val server = LocalWebServer(
            context = appContext,
            scope = viewModelScope,
            onClientConnected = { client ->
                val sid = "hs-\${UUID.randomUUID().toString().take(8)}"
                val session = PeerSession(
                    id = sid,
                    transport = TransportKind.HOTSPOT_WS,
                    wsClient = client,
                    openedAt = System.currentTimeMillis(),
                    candidateType = "host",
                    remoteIp = client.socket.inetAddress?.hostAddress,
                    remotePort = client.socket.port,
                    protocol = "WS"
                )
                sessions[sid] = session
                wsToSessionId[client.id] = sid
            },
            onTextMessage = { client, rawText ->
                val sid = wsToSessionId[client.id] ?: return@LocalWebServer
                val session = sessions[sid] ?: return@LocalWebServer
                val outer = runCatching { JSONObject(rawText) }.getOrNull() ?: return@LocalWebServer
                val ctx = session.v3Ctx
                if (ctx != null) {
                    // Strict no-downgrade: once v3Ctx is active, only _nb3 envelopes are accepted.
                    val decrypted = decryptControlV3Envelope(ctx, outer) ?: return@LocalWebServer
                    handleControlMessage(session, decrypted, usedV3 = true)
                    return@LocalWebServer
                }
                if (outer.has("_wt")) {
                    val json = runCatching { NatBeamCrypto.decryptControlEnvelope(keyFor(session), rawText) }.getOrNull()
                        ?: return@LocalWebServer
                    handleControlMessage(session, json, usedV3 = false)
                    return@LocalWebServer
                }
                // IP+port-only Hotspot pairing uses mutual P-256 signatures + HMAC confirmation (no pre-shared room key).
                val kind = outer.optString("kind", "")
                if (kind == "hs:init" && !outer.optBoolean("hasRoomKey", true)) {
                    session.isIpOnlyPaired = true
                    handleControlMessage(session, outer, usedV3 = false)
                } else if (kind == "hs:confirm" && session.isIpOnlyPaired) {
                    handleControlMessage(session, outer, usedV3 = false)
                }
            },
            onBinaryMessage = { client, bytes ->
                val sid = wsToSessionId[client.id] ?: return@LocalWebServer
                val session = sessions[sid] ?: return@LocalWebServer
                handleIncomingBinary(session, bytes, isPlainLan = false)
            },
            onClientClosed = { client ->
                val sid = wsToSessionId.remove(client.id) ?: return@LocalWebServer
                handleSessionDisconnected(sid)
            }
        )
        localWebServer = server
        httpPort = runCatching { server.start(NatBeamProtocol.LOCAL_HTTP_PORT) }.getOrDefault(0)
    }

    fun startOfflineHotspot() {
        if (lanPort <= 0) startLanLayer()
        if (httpPort <= 0) startLocalWebServer()
        _uiState.update { it.copy(hotspot = it.hotspot.copy(starting = true, errorMessage = "", isManualFallback = false)) }
        hotspotManager.startLocalHotspot(
            onStarted = { creds ->
                _uiState.update {
                    it.copy(
                        hotspot = HotspotState(
                            active = true,
                            starting = false,
                            ssid = creds.ssid,
                            password = creds.password,
                            hostIp = creds.hostIp,
                            httpPort = httpPort,
                            tcpPort = lanPort,
                            isManualFallback = false,
                            errorMessage = ""
                        )
                    )
                }
            },
            onError = { message ->
                val detectedIp = hotspotManager.detectHotspotIpv4Address().orEmpty()
                val s = _uiState.value.settings
                _uiState.update {
                    it.copy(
                        hotspot = HotspotState(
                            active = false,
                            starting = false,
                            ssid = s.preferredHotspotSsid,
                            password = s.preferredHotspotPassword,
                            hostIp = detectedIp,
                            httpPort = httpPort,
                            tcpPort = lanPort,
                            isManualFallback = true,
                            errorMessage = message
                        )
                    )
                }
            }
        )
    }

    fun refreshManualHotspotIp() {
        val detectedIp = hotspotManager.detectHotspotIpv4Address()
        if (detectedIp.isNullOrBlank()) {
            showNotice("Hotspot not detected", "Turn on Mobile Hotspot in Settings first, then tap Refresh IP.", isError = true)
            return
        }
        if (lanPort <= 0) startLanLayer()
        if (httpPort <= 0) startLocalWebServer()
        val s = _uiState.value.settings
        _uiState.update {
            it.copy(
                hotspot = HotspotState(
                    active = true,
                    starting = false,
                    ssid = s.preferredHotspotSsid,
                    password = s.preferredHotspotPassword,
                    hostIp = detectedIp,
                    httpPort = httpPort,
                    tcpPort = lanPort,
                    isManualFallback = true,
                    errorMessage = ""
                )
            )
        }
    }

    fun openHotspotSettings() {
        hotspotManager.openSystemHotspotSettings()
    }

    fun stopOfflineHotspot() {
        hotspotManager.stopHotspot()
        hotspotManager.releaseGuestNetwork()
        _uiState.update { it.copy(hotspot = HotspotState()) }
    }

    fun hotspotWifiQr(): String {
        val hs = _uiState.value.hotspot
        return if (hs.ssid.isNotBlank()) NatBeamProtocol.buildWifiQrPayload(hs.ssid, hs.password) else ""
    }

    fun hotspotBrowserUrl(): String {
        val hs = _uiState.value.hotspot
        return if (hs.hostIp.isNotBlank() && hs.httpPort > 0) {
            NatBeamProtocol.buildHotspotBrowserUrl(hs.hostIp, hs.httpPort, roomCode, roomKeyB64u, identityPubB64u)
        } else ""
    }

    fun hotspotAppQr(): String {
        val hs = _uiState.value.hotspot
        return if (hs.hostIp.isNotBlank() && hs.tcpPort > 0) {
            NatBeamProtocol.buildHotspotAppQrPayload(hs.ssid, hs.password, hs.hostIp, hs.tcpPort, roomCode, roomKeyB64u, identityPubB64u)
        } else ""
    }

    // --- Direct Handshake (NB1 / NB2) ---

    fun createDirectOffer() {
        viewModelScope.launch {
            _uiState.update { it.copy(directSignalStatus = "Gathering ICE candidates…") }
            val sessionId = "direct-\${UUID.randomUUID().toString().take(8)}"
            val pc = rtcManager.createPeerConnection(
                turn = _uiState.value.settings.turn,
                onDataChannel = { dc ->
                    sessions[sessionId]?.dc = dc
                    bindDataChannel(sessionId, dc)
                },
                onIceStateChanged = { state ->
                    if (state == PeerConnection.IceConnectionState.FAILED ||
                        state == PeerConnection.IceConnectionState.CLOSED
                    ) {
                        handleSessionDisconnected(sessionId)
                    }
                }
            ) ?: run {
                _uiState.update { it.copy(directSignalStatus = "Failed to initialize WebRTC.") }
                return@launch
            }
            val dc = rtcManager.createOrderedDataChannel(pc) ?: run {
                rtcManager.closePeerConnection(pc)
                _uiState.update { it.copy(directSignalStatus = "Failed to open DataChannel.") }
                return@launch
            }
            sessions[sessionId] = PeerSession(
                id = sessionId,
                transport = TransportKind.WEBRTC,
                offerId = "manual",
                isInitiator = true,
                pc = pc,
                dc = dc
            )
            isHostRole = true
            persistHostSeq()
            _uiState.update { it.copy(isHost = true) }
            bindDataChannel(sessionId, dc)
            pendingDirectOfferPc = pc

            val sdp = rtcManager.createOfferAndWaitIce(pc, 1500L)
            if (sdp != null) {
                val token = NatBeamProtocol.encodeDirectSignal(
                    kind = "NB1",
                    sdp = sdp,
                    room = roomCode,
                    key = roomKeyB64u,
                    hostPub = identityPubB64u
                )
                _uiState.update {
                    it.copy(
                        directSignalOut = token,
                        directSignalStatus = "Offer ready. Share this NB1 code or QR with Device 2."
                    )
                }
            } else {
                _uiState.update { it.copy(directSignalStatus = "Could not create offer.") }
            }
        }
    }

    fun applyDirectSignal(rawToken: String) {
        val decoded = NatBeamProtocol.decodeDirectSignalDetails(rawToken)
        if (decoded == null) {
            _uiState.update { it.copy(directSignalStatus = "Invalid handshake code (expected NB1: or NB2:).") }
            return
        }
        val kind = decoded.kind
        val sdp = decoded.sdp
        viewModelScope.launch {
            if (kind == "NB1") {
                runCatching { tearDownTransports() }
                isHostRole = false
                if (!decoded.room.isNullOrBlank()) {
                    roomCode = decoded.room
                    infoHashBinary = NatBeamCrypto.toLatin1String(NatBeamCrypto.deriveInfoHash(roomCode))
                }
                if (!decoded.key.isNullOrBlank()) {
                    val kb = runCatching { NatBeamCrypto.decodeBase64Url(decoded.key) }.getOrNull()
                    if (kb != null && kb.size == 32) {
                        roomKeyBytes = kb
                        roomKeyB64u = NatBeamCrypto.encodeBase64Url(kb)
                    }
                }
                pinnedHostPub = decoded.hostPub?.takeIf { it.isNotBlank() }
                pinnedHostFp = pinnedHostPub?.let { NatBeamCrypto.computeHostFingerprintB64u(it).takeIf { f -> f.isNotEmpty() } }
                sessionClosed = false
                _uiState.update {
                    it.copy(
                        roomCode = roomCode,
                        isHost = false,
                        sessionClosed = false,
                        peers = emptyList(),
                        transfers = emptyList(),
                        notes = emptyList(),
                        sasWords = "—",
                        directSignalStatus = "Creating answer…"
                    )
                }
                val sessionId = "direct-ans-\${UUID.randomUUID().toString().take(8)}"
                val pc = rtcManager.createPeerConnection(
                    turn = _uiState.value.settings.turn,
                    onDataChannel = { dc ->
                        sessions[sessionId]?.dc = dc
                        bindDataChannel(sessionId, dc)
                    },
                    onIceStateChanged = { state ->
                        if (state == PeerConnection.IceConnectionState.FAILED ||
                            state == PeerConnection.IceConnectionState.CLOSED
                        ) {
                            handleSessionDisconnected(sessionId)
                        }
                    }
                ) ?: run {
                    _uiState.update { it.copy(directSignalStatus = "Failed to initialize WebRTC.") }
                    return@launch
                }
                sessions[sessionId] = PeerSession(
                    id = sessionId,
                    transport = TransportKind.WEBRTC,
                    offerId = "manual",
                    isInitiator = false,
                    pc = pc
                )
                val answerSdp = rtcManager.createAnswerAndWaitIce(pc, sdp, 1500L)
                if (answerSdp != null) {
                    val token = NatBeamProtocol.encodeDirectSignal(
                        kind = "NB2",
                        sdp = answerSdp,
                        guestPub = identityPubB64u
                    )
                    _uiState.update {
                        it.copy(
                            directSignalOut = token,
                            directSignalStatus = "Answer ready. Send this NB2 code back to Device 1."
                        )
                    }
                } else {
                    sessions.remove(sessionId)
                    rtcManager.closePeerConnection(pc)
                    _uiState.update { it.copy(directSignalStatus = "Failed to create answer.") }
                }
            } else {
                val pc = pendingDirectOfferPc
                if (pc == null) {
                    _uiState.update { it.copy(directSignalStatus = "Create an Offer (NB1) first before applying an Answer.") }
                    return@launch
                }
                val ok = rtcManager.setRemoteAnswer(pc, sdp)
                _uiState.update {
                    it.copy(
                        directSignalStatus = if (ok) "Answer applied. Connecting…" else "Could not apply answer SDP."
                    )
                }
                if (ok) pendingDirectOfferPc = null
            }
        }
    }

    // --- Control Messaging, Identity Auth & Admission Gate ---

    private fun buildSignedHostMessage(kind: String, targetInstanceId: String): JSONObject {
        val seq = hostSeq.incrementAndGet()
        persistHostSeq()
        val issuedAt = System.currentTimeMillis()
        val canonical = NatBeamProtocol.canonicalHostPayload(
            kind = kind,
            roomCode = roomCode,
            hostPub = identityPubB64u,
            targetInstanceId = targetInstanceId,
            seq = seq,
            issuedAt = issuedAt
        )
        val sig = NatBeamCrypto.signP256B64u(identityKeyPair.private, canonical)
        val msg = JSONObject()
            .put("kind", kind)
            .put("room", roomCode)
            .put("hostPub", identityPubB64u)
            .put("targetInstanceId", targetInstanceId)
            .put("seq", seq)
            .put("issuedAt", issuedAt)
            .put("sig", sig)
        if (kind == "host:approved") {
            msg.put("name", _uiState.value.settings.deviceName)
                .put("deviceType", "mobile")
                .put("os", "Android \${Build.VERSION.RELEASE}")
                .put("browser", "NATBeam Android")
        }
        return msg
    }

    private fun transportName(kind: TransportKind): String = when (kind) {
        TransportKind.WEBRTC -> "webrtc"
        TransportKind.DIRECT_LAN -> "lan_tcp"
        TransportKind.HOTSPOT_WS -> "hotspot_ws"
    }

    private fun encryptControlV3Envelope(ctx: NatBeamProtocolV3.V3SessionContext, payload: JSONObject): String {
        val seq = ctx.sendCtrlSeq.allocate()
        val iv = NatBeamProtocolV3.buildDirectionalIv(ctx.sendCtrlSalt, seq)
        val aad = NatBeamProtocolV3.buildCtrlAad(ctx.sessionId, ctx.sendDir, seq)
        val ct = NatBeamCrypto.encryptAesGcm(ctx.sendCtrlKey, iv, payload.toString().toByteArray(Charsets.UTF_8), aad)
        val inner = JSONObject()
            .put("s", seq)
            .put("ct", NatBeamCrypto.encodeBase64Url(ct))
        return JSONObject().put("_nb3", inner).toString()
    }

    private fun decryptControlV3Envelope(ctx: NatBeamProtocolV3.V3SessionContext, outer: JSONObject): JSONObject? {
        val nb3 = outer.optJSONObject("_nb3") ?: return null
        val seq = nb3.optLong("s", -1L)
        val ctB64 = nb3.optString("ct", "")
        if (seq < 0L || ctB64.isEmpty() || !ctx.recvCtrlReplay.canAccept(seq)) return null
        val iv = NatBeamProtocolV3.buildDirectionalIv(ctx.recvCtrlSalt, seq)
        val aad = NatBeamProtocolV3.buildCtrlAad(ctx.sessionId, ctx.recvDir, seq)
        val plain = runCatching {
            NatBeamCrypto.decryptAesGcm(ctx.recvCtrlKey, iv, NatBeamCrypto.decodeBase64Url(ctB64), aad)
        }.getOrNull() ?: return null
        if (!ctx.recvCtrlReplay.markAccepted(seq)) return null
        return runCatching { JSONObject(String(plain, Charsets.UTF_8)) }.getOrNull()
    }

    private fun sendControlBlocking(session: PeerSession, payload: JSONObject): Boolean {
        return runCatching {
            val ctx = session.v3Ctx
            when (session.transport) {
                TransportKind.DIRECT_LAN -> {
                    val sock = session.socket ?: return@runCatching false
                    lanTransport?.sendFrame(
                        sock,
                        if (ctx != null) DirectLanTransport.TYPE_V3_CONTROL else DirectLanTransport.TYPE_CONTROL,
                        payload.toString().toByteArray(Charsets.UTF_8)
                    ) == true
                }
                TransportKind.HOTSPOT_WS -> {
                    val ws = session.wsClient ?: return@runCatching false
                    val env = when {
                        ctx != null -> encryptControlV3Envelope(ctx, payload)
                        session.isIpOnlyPaired -> payload.toString()
                        else -> NatBeamCrypto.encryptControlEnvelope(keyFor(session), payload)
                    }
                    ws.sendText(env)
                }
                TransportKind.WEBRTC -> {
                    val dc = session.dc ?: return@runCatching false
                    val env = if (ctx != null) {
                        encryptControlV3Envelope(ctx, payload)
                    } else {
                        NatBeamCrypto.encryptControlEnvelope(keyFor(session), payload)
                    }
                    rtcManager.sendText(dc, env)
                }
            }
        }.getOrDefault(false)
    }

    private fun sendControl(session: PeerSession, payload: JSONObject): Boolean {
        viewModelScope.launch(Dispatchers.IO) {
            sendControlBlocking(session, payload)
        }
        return true
    }

    private fun sendHsInit(session: PeerSession) {
        val hs = V3HandshakeState()
        session.hs = hs
        val init = JSONObject()
            .put("kind", "hs:init")
            .put("v", NatBeamProtocolV3.PROTOCOL_VERSION)
            .put("suite", NatBeamProtocolV3.SUITE)
            .put("room", roomCode)
            .put("instanceId", instanceId)
            .put("idPub", identityPubB64u)
            .put("ecdhPub", NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(hs.localEcdh.public))
            .put("nonce", NatBeamCrypto.encodeBase64Url(hs.localNonce))
            .put("isHost", isHostRole)
            .put("createdAt", createdAt)
            .put("hasRoomKey", roomKeyBytes.size == 32)
            .put("name", _uiState.value.settings.deviceName)
            .put("deviceType", "mobile")
            .put("os", "Android \${Build.VERSION.RELEASE}")
            .put("browser", "NATBeam Android")
        sendControl(session, init)
    }

    private fun finalizeV3Identity(
        session: PeerSession,
        remoteInst: String,
        remotePub: String,
        remoteIsHost: Boolean,
        remoteCreatedAt: Long,
        name: String,
        deviceType: String,
        os: String,
        browser: String,
        sasDisplay: String
    ) {
        session.verified = true
        session.instanceId = remoteInst
        session.pub = remotePub
        session.name = name.take(40)
        session.deviceType = deviceType
        session.os = os
        session.browser = browser
        session.remoteIsHost = remoteIsHost
        session.remoteCreatedAt = remoteCreatedAt
        session.sasWords = sasDisplay

        if (!isHostRole && !session.remoteIsHost) {
            closeSession(session.id)
            return
        }
        if (!isHostRole && session.remoteIsHost) {
            if (pinnedHostPub != null && session.pub != pinnedHostPub) {
                closeSession(session.id)
                return
            }
            if (pinnedHostFp != null && NatBeamCrypto.computeHostFingerprintB64u(session.pub) != pinnedHostFp) {
                closeSession(session.id)
                return
            }
        }
        if (!deduplicatePeer(session)) return

        if (isHostRole && session.remoteIsHost) {
            val selfWins = NatBeamProtocol.resolveHostWins(
                selfIsHost = true,
                selfCreatedAt = createdAt,
                selfInstanceId = instanceId,
                remoteIsHost = true,
                remoteCreatedAt = session.remoteCreatedAt,
                remoteInstanceId = session.instanceId
            )
            if (!selfWins) {
                isHostRole = false
                pinnedHostPub = session.pub
                pinnedHostFp = NatBeamCrypto.computeHostFingerprintB64u(session.pub)
                _uiState.update { it.copy(isHost = false) }
            }
        }

        if (isHostRole && _uiState.value.settings.autoAccept && !session.isIpOnlyPaired) {
            acceptPeer(session.id)
        } else {
            publishPeers()
        }
    }

    private fun handleV3HandshakeMessage(session: PeerSession, kind: String, json: JSONObject) {
        if (session.v3Ctx != null) return
        when (kind) {
            "hs:error" -> {
                closeSession(session.id)
            }
            "hs:init" -> {
                if (json.optInt("v", 0) != NatBeamProtocolV3.PROTOCOL_VERSION ||
                    json.optString("suite", "") != NatBeamProtocolV3.SUITE
                ) {
                    closeSession(session.id)
                    return
                }
                val isIpOnlyHotspot = session.transport == TransportKind.HOTSPOT_WS && session.isIpOnlyPaired
                val msgRoom = if (isIpOnlyHotspot) roomCode else NatBeamProtocol.normalizeRoomCode(json.optString("room", ""))
                val hasRk = json.optBoolean("hasRoomKey", false) && !isIpOnlyHotspot
                if (msgRoom != roomCode || (!isIpOnlyHotspot && !hasRk)) {
                    closeSession(session.id)
                    return
                }
                val remoteInst = json.optString("instanceId", "").trim()
                if (remoteInst.isEmpty() || remoteInst == instanceId) {
                    closeSession(session.id)
                    return
                }
                val remoteIdPub = runCatching { NatBeamCrypto.decodeBase64Url(json.optString("idPub", "")) }.getOrNull()
                val remoteEcdhPub = runCatching { NatBeamCrypto.decodeBase64Url(json.optString("ecdhPub", "")) }.getOrNull()
                val remoteNonce = runCatching { NatBeamCrypto.decodeBase64Url(json.optString("nonce", "")) }.getOrNull()
                if (remoteIdPub == null || remoteEcdhPub == null || remoteNonce == null ||
                    !NatBeamProtocolV3.validateUncompressedP256Point(remoteIdPub) ||
                    !NatBeamProtocolV3.validateUncompressedP256Point(remoteEcdhPub) ||
                    remoteNonce.size != NatBeamProtocolV3.NONCE_BYTES
                ) {
                    closeSession(session.id)
                    return
                }
                val hs = session.hs ?: V3HandshakeState().also { session.hs = it }
                hs.remoteNonce = remoteNonce
                hs.remoteIdPub = remoteIdPub
                hs.remoteEcdhPub = remoteEcdhPub
                hs.remoteIsHost = json.optBoolean("isHost", false)
                hs.remoteCreatedAt = json.optLong("createdAt", System.currentTimeMillis())
                hs.remoteHasRoomKey = hasRk
                session.instanceId = remoteInst
                session.name = json.optString("name", "Remote device").take(40)
                session.deviceType = json.optString("deviceType", "desktop")
                session.os = json.optString("os", "")
                session.browser = json.optString("browser", "")

                val myRole = if (isIpOnlyHotspot) {
                    NatBeamProtocolV3.Role.RESPONDER
                } else {
                    NatBeamProtocolV3.compareRoleOrder(instanceId, remoteInst)
                }
                hs.role = myRole

                if (myRole == NatBeamProtocolV3.Role.RESPONDER) {
                    viewModelScope.launch(Dispatchers.IO) {
                        val sid = NatBeamProtocolV3.computeSessionId(roomCode, remoteNonce, hs.localNonce)
                        val localEcdhRaw = NatBeamCrypto.encodeUncompressedP256PublicKey(hs.localEcdh.public)
                        val localIdRaw = NatBeamCrypto.encodeUncompressedP256PublicKey(identityKeyPair.public)
                        val tHash = NatBeamProtocolV3.computeTranscriptHash(
                            NatBeamProtocolV3.TranscriptInput(
                                roomCode = roomCode,
                                sessionId = sid,
                                transport = transportName(session.transport),
                                initiatorInstanceId = remoteInst,
                                responderInstanceId = instanceId,
                                initiatorIdPub = remoteIdPub,
                                responderIdPub = localIdRaw,
                                initiatorEcdhPub = remoteEcdhPub,
                                responderEcdhPub = localEcdhRaw,
                                initiatorNonce = remoteNonce,
                                responderNonce = hs.localNonce,
                                initiatorIsHost = hs.remoteIsHost,
                                responderIsHost = isHostRole,
                                hasRoomKey = hasRk
                            )
                        )
                        val sharedX = runCatching {
                            NatBeamCrypto.ecdhSharedX32(hs.localEcdh.private, NatBeamCrypto.encodeBase64Url(remoteEcdhPub))
                        }.getOrNull() ?: run { closeSession(session.id); return@launch }
                        val sch = NatBeamProtocolV3.deriveSessionKeySchedule(sharedX, tHash, if (hasRk) roomKeyBytes else null)
                        val sas = NatBeamProtocolV3.deriveSasV3(sch.sasSecret, tHash)
                        val respMac = NatBeamProtocolV3.computeKeyConfirmMac(NatBeamProtocolV3.Role.RESPONDER, sch.confirmRespKey, tHash)
                        val expectedInitMac = NatBeamProtocolV3.computeKeyConfirmMac(NatBeamProtocolV3.Role.INITIATOR, sch.confirmInitKey, tHash)
                        val respSig = NatBeamCrypto.signP256B64u(
                            identityKeyPair.private,
                            NatBeamProtocolV3.buildSignaturePayload(NatBeamProtocolV3.Role.RESPONDER, tHash)
                        )
                        val pendingCtx = NatBeamProtocolV3.V3SessionContext(NatBeamProtocolV3.Role.RESPONDER, sid, sch)
                        sch.zeroAll()

                        hs.transcriptHash = tHash
                        hs.expectedRemoteMac = expectedInitMac
                        hs.pendingCtx = pendingCtx
                        hs.pendingSas = sas.display

                        val resp = JSONObject()
                            .put("kind", "hs:resp")
                            .put("v", NatBeamProtocolV3.PROTOCOL_VERSION)
                            .put("suite", NatBeamProtocolV3.SUITE)
                            .put("room", roomCode)
                            .put("instanceId", instanceId)
                            .put("idPub", identityPubB64u)
                            .put("ecdhPub", NatBeamCrypto.encodeBase64Url(localEcdhRaw))
                            .put("nonce", NatBeamCrypto.encodeBase64Url(hs.localNonce))
                            .put("isHost", isHostRole)
                            .put("createdAt", createdAt)
                            .put("hasRoomKey", hasRk)
                            .put("sig", respSig)
                            .put("mac", NatBeamCrypto.encodeBase64Url(respMac))
                            .put("name", _uiState.value.settings.deviceName)
                            .put("deviceType", "mobile")
                            .put("os", "Android \${Build.VERSION.RELEASE}")
                            .put("browser", "NATBeam Android")
                        sendControlBlocking(session, resp)
                    }
                }
            }
            "hs:resp" -> {
                val hs = session.hs ?: run { closeSession(session.id); return }
                if (hs.role != NatBeamProtocolV3.Role.INITIATOR ||
                    json.optInt("v", 0) != NatBeamProtocolV3.PROTOCOL_VERSION ||
                    json.optString("suite", "") != NatBeamProtocolV3.SUITE ||
                    NatBeamProtocol.normalizeRoomCode(json.optString("room", "")) != roomCode ||
                    !json.optBoolean("hasRoomKey", false)
                ) {
                    closeSession(session.id)
                    return
                }
                val remoteInst = json.optString("instanceId", "").trim()
                val remoteIdPub = runCatching { NatBeamCrypto.decodeBase64Url(json.optString("idPub", "")) }.getOrNull()
                val remoteEcdhPub = runCatching { NatBeamCrypto.decodeBase64Url(json.optString("ecdhPub", "")) }.getOrNull()
                val remoteNonce = runCatching { NatBeamCrypto.decodeBase64Url(json.optString("nonce", "")) }.getOrNull()
                val remoteSig = json.optString("sig", "")
                val remoteMac = runCatching { NatBeamCrypto.decodeBase64Url(json.optString("mac", "")) }.getOrNull()
                if (remoteInst != session.instanceId ||
                    remoteIdPub == null || remoteEcdhPub == null || remoteNonce == null || remoteMac == null ||
                    !NatBeamProtocolV3.validateUncompressedP256Point(remoteIdPub) ||
                    !NatBeamProtocolV3.validateUncompressedP256Point(remoteEcdhPub) ||
                    remoteNonce.size != NatBeamProtocolV3.NONCE_BYTES
                ) {
                    closeSession(session.id)
                    return
                }
                viewModelScope.launch(Dispatchers.IO) {
                    val sid = NatBeamProtocolV3.computeSessionId(roomCode, hs.localNonce, remoteNonce)
                    val localEcdhRaw = NatBeamCrypto.encodeUncompressedP256PublicKey(hs.localEcdh.public)
                    val localIdRaw = NatBeamCrypto.encodeUncompressedP256PublicKey(identityKeyPair.public)
                    val remoteIsHost = json.optBoolean("isHost", false)
                    val tHash = NatBeamProtocolV3.computeTranscriptHash(
                        NatBeamProtocolV3.TranscriptInput(
                            roomCode = roomCode,
                            sessionId = sid,
                            transport = transportName(session.transport),
                            initiatorInstanceId = instanceId,
                            responderInstanceId = remoteInst,
                            initiatorIdPub = localIdRaw,
                            responderIdPub = remoteIdPub,
                            initiatorEcdhPub = localEcdhRaw,
                            responderEcdhPub = remoteEcdhPub,
                            initiatorNonce = hs.localNonce,
                            responderNonce = remoteNonce,
                            initiatorIsHost = isHostRole,
                            responderIsHost = remoteIsHost,
                            hasRoomKey = true
                        )
                    )
                    val remotePubB64u = NatBeamCrypto.encodeBase64Url(remoteIdPub)
                    val sigOk = NatBeamCrypto.verifyP256B64u(
                        remotePubB64u,
                        NatBeamProtocolV3.buildSignaturePayload(NatBeamProtocolV3.Role.RESPONDER, tHash),
                        remoteSig
                    )
                    if (!sigOk) { closeSession(session.id); return@launch }

                    val sharedX = runCatching {
                        NatBeamCrypto.ecdhSharedX32(hs.localEcdh.private, NatBeamCrypto.encodeBase64Url(remoteEcdhPub))
                    }.getOrNull() ?: run { closeSession(session.id); return@launch }
                    val sch = NatBeamProtocolV3.deriveSessionKeySchedule(sharedX, tHash, roomKeyBytes)
                    val expectedRespMac = NatBeamProtocolV3.computeKeyConfirmMac(NatBeamProtocolV3.Role.RESPONDER, sch.confirmRespKey, tHash)
                    if (!NatBeamProtocolV3.constantTimeEquals(remoteMac, expectedRespMac)) {
                        sch.zeroAll()
                        closeSession(session.id)
                        return@launch
                    }
                    val initMac = NatBeamProtocolV3.computeKeyConfirmMac(NatBeamProtocolV3.Role.INITIATOR, sch.confirmInitKey, tHash)
                    val initSig = NatBeamCrypto.signP256B64u(
                        identityKeyPair.private,
                        NatBeamProtocolV3.buildSignaturePayload(NatBeamProtocolV3.Role.INITIATOR, tHash)
                    )
                    val sas = NatBeamProtocolV3.deriveSasV3(sch.sasSecret, tHash)
                    val ctx = NatBeamProtocolV3.V3SessionContext(NatBeamProtocolV3.Role.INITIATOR, sid, sch)
                    sch.zeroAll()

                    val confirm = JSONObject()
                        .put("kind", "hs:confirm")
                        .put("v", NatBeamProtocolV3.PROTOCOL_VERSION)
                        .put("sig", initSig)
                        .put("mac", NatBeamCrypto.encodeBase64Url(initMac))
                    // Send hs:confirm under the handshake wrapper strictly BEFORE activating V3SessionContext.
                    sendControlBlocking(session, confirm)

                    session.v3Ctx = ctx
                    session.hs = null
                    session.socket?.let { lanTransport?.setSessionContext(it, ctx) }
                    finalizeV3Identity(
                        session = session,
                        remoteInst = remoteInst,
                        remotePub = remotePubB64u,
                        remoteIsHost = remoteIsHost,
                        remoteCreatedAt = json.optLong("createdAt", System.currentTimeMillis()),
                        name = json.optString("name", "Remote device"),
                        deviceType = json.optString("deviceType", "desktop"),
                        os = json.optString("os", ""),
                        browser = json.optString("browser", ""),
                        sasDisplay = sas.display
                    )
                }
            }
            "hs:confirm" -> {
                val hs = session.hs ?: run { closeSession(session.id); return }
                val pendingCtx = hs.pendingCtx ?: run { closeSession(session.id); return }
                val tHash = hs.transcriptHash ?: run { closeSession(session.id); return }
                val remoteIdPub = hs.remoteIdPub ?: run { closeSession(session.id); return }
                val expectedMac = hs.expectedRemoteMac ?: run { closeSession(session.id); return }
                val remoteSig = json.optString("sig", "")
                val remoteMac = runCatching { NatBeamCrypto.decodeBase64Url(json.optString("mac", "")) }.getOrNull()
                if (hs.role != NatBeamProtocolV3.Role.RESPONDER ||
                    json.optInt("v", 0) != NatBeamProtocolV3.PROTOCOL_VERSION ||
                    remoteMac == null
                ) {
                    pendingCtx.zero()
                    closeSession(session.id)
                    return
                }
                val remotePubB64u = NatBeamCrypto.encodeBase64Url(remoteIdPub)
                val sigOk = NatBeamCrypto.verifyP256B64u(
                    remotePubB64u,
                    NatBeamProtocolV3.buildSignaturePayload(NatBeamProtocolV3.Role.INITIATOR, tHash),
                    remoteSig
                )
                val macOk = NatBeamProtocolV3.constantTimeEquals(remoteMac, expectedMac)
                if (!sigOk || !macOk) {
                    pendingCtx.zero()
                    closeSession(session.id)
                    return
                }
                session.v3Ctx = pendingCtx
                session.hs = null
                session.socket?.let { lanTransport?.setSessionContext(it, pendingCtx) }
                finalizeV3Identity(
                    session = session,
                    remoteInst = session.instanceId,
                    remotePub = remotePubB64u,
                    remoteIsHost = hs.remoteIsHost,
                    remoteCreatedAt = hs.remoteCreatedAt,
                    name = session.name,
                    deviceType = session.deviceType,
                    os = session.os,
                    browser = session.browser,
                    sasDisplay = hs.pendingSas
                )
            }
        }
    }

    private fun handleControlMessage(session: PeerSession, json: JSONObject, usedV3: Boolean) {
        if (sessionClosed) return
        val kind = json.optString("kind", "")
        if (kind.isBlank()) return
        if (kind == "hs:init" || kind == "hs:resp" || kind == "hs:confirm" || kind == "hs:error") {
            if (!usedV3) handleV3HandshakeMessage(session, kind, json)
            return
        }
        if (kind == "hello" && !usedV3) {
            sendControl(
                session,
                JSONObject()
                    .put("kind", "hs:error")
                    .put("v", NatBeamProtocolV3.PROTOCOL_VERSION)
                    .put("reason", "Protocol v3 required — update this device.")
            )
            return
        }
        // Strict no-downgrade: every post-handshake control message MUST arrive over Protocol v3.
        if (!usedV3 || session.v3Ctx == null) return
        if (!NatBeamProtocol.canProcessControl(session.verified, session.approved, kind)) return

        session.lastSeenAt = System.currentTimeMillis()

        when (kind) {
            "ping" -> {
                val ts = json.optLong("ts", System.currentTimeMillis())
                sendControl(session, JSONObject().put("kind", "pong").put("ts", ts))
            }
            "pong" -> {
                val ts = json.optLong("ts", 0L)
                if (ts > 0L) {
                    val rtt = (System.currentTimeMillis() - ts).toInt().coerceIn(1, 60_000)
                    session.rttMs = rtt
                    if (session.verified && session.approved) publishPeers()
                }
            }
            "bye" -> {
                handleSessionDisconnected(session.id)
            }
            "hello" -> {
                val remoteInst = json.optString("instanceId", "").trim()
                val remotePub = json.optString("pub", "").trim()
                if (remoteInst.isEmpty() || remotePub.isEmpty()) return
                val validPub = runCatching { NatBeamCrypto.decodeUncompressedP256PublicKeyB64u(remotePub) }.isSuccess
                if (!validPub) return
                if (session.pub.isNotEmpty() && session.pub != remotePub) {
                    closeSession(session.id)
                    return
                }

                session.verified = true
                session.instanceId = remoteInst
                session.pub = remotePub
                session.name = json.optString("name", "Remote device").take(40)
                session.deviceType = json.optString("deviceType", "desktop")
                session.os = json.optString("os", "")
                session.browser = json.optString("browser", "")
                session.remoteIsHost = json.optBoolean("isHost", false)
                session.remoteCreatedAt = json.optLong("createdAt", 0L)
                session.sasWords = NatBeamCrypto.computePairwiseSasWords(roomCode, identityPubB64u, remotePub).joinToString("-")

                // Guest-to-guest isolation: never promote or keep channels between two guests.
                if (!isHostRole && !session.remoteIsHost) {
                    closeSession(session.id)
                    return
                }

                // Pin check for guests seeing a host claim (supports full &h= key or compact &hf= fingerprint).
                if (!isHostRole && session.remoteIsHost) {
                    if (pinnedHostPub != null && session.pub != pinnedHostPub) {
                        closeSession(session.id)
                        return
                    }
                    if (pinnedHostFp != null && NatBeamCrypto.computeHostFingerprintB64u(session.pub) != pinnedHostFp) {
                        closeSession(session.id)
                        return
                    }
                }

                // Deduplicate peer sessions strictly by verified instanceId.
                if (!deduplicatePeer(session)) return

                if (isHostRole && session.remoteIsHost) {
                    val selfWins = NatBeamProtocol.resolveHostWins(
                        selfIsHost = true,
                        selfCreatedAt = createdAt,
                        selfInstanceId = instanceId,
                        remoteIsHost = true,
                        remoteCreatedAt = session.remoteCreatedAt,
                        remoteInstanceId = session.instanceId
                    )
                    if (!selfWins) {
                        isHostRole = false
                        pinnedHostPub = session.pub
                        pinnedHostFp = NatBeamCrypto.computeHostFingerprintB64u(session.pub)
                        _uiState.update { it.copy(isHost = false) }
                    }
                }

                if (isHostRole && _uiState.value.settings.autoAccept && !session.isIpOnlyPaired) {
                    acceptPeer(session.id)
                } else {
                    publishPeers()
                }
            }
            "host:approved", "host:declined", "host:kicked" -> {
                // Host NEVER accepts incoming host:* messages.
                if (isHostRole) return
                val hostPub = json.optString("hostPub", "").trim()
                val msgRoom = NatBeamProtocol.normalizeRoomCode(json.optString("room", ""))
                val targetId = json.optString("targetInstanceId", "")
                val seq = json.optLong("seq", -1L)
                val issuedAt = json.optLong("issuedAt", 0L)
                val sig = json.optString("sig", "").trim()

                if (hostPub.isEmpty() || sig.isEmpty() || seq <= session.lastHostSeq) return
                if (msgRoom != roomCode || targetId != instanceId) return
                if (session.pub.isNotEmpty() && hostPub != session.pub) return
                if (pinnedHostPub != null && hostPub != pinnedHostPub) return
                if (pinnedHostFp != null && NatBeamCrypto.computeHostFingerprintB64u(hostPub) != pinnedHostFp) return

                val payloadBytes = NatBeamProtocol.canonicalHostPayload(kind, msgRoom, hostPub, targetId, seq, issuedAt)
                if (!NatBeamCrypto.verifyP256B64u(hostPub, payloadBytes, sig)) return

                session.lastHostSeq = seq
                pinnedHostPub = hostPub
                pinnedHostFp = NatBeamCrypto.computeHostFingerprintB64u(hostPub)
                when (kind) {
                    "host:approved" -> {
                        isHostRole = false
                        session.name = json.optString("name", session.name).take(40)
                        session.deviceType = json.optString("deviceType", session.deviceType)
                        session.os = json.optString("os", session.os)
                        session.browser = json.optString("browser", session.browser)
                        session.remoteIsHost = true
                        session.verified = true
                        session.approved = true
                        blockedReason = ""
                        _uiState.update { it.copy(isHost = false, blockedReason = "") }
                        refreshPeerStats(session)
                        publishPeers()
                    }
                    "host:declined" -> {
                        blockedReason = "declined"
                        cancelTransfersForPeer(session.id)
                        closeSession(session.id)
                        _uiState.update { it.copy(blockedReason = "declined") }
                    }
                    "host:kicked" -> {
                        blockedReason = "kicked"
                        cancelTransfersForPeer(session.id)
                        closeSession(session.id)
                        _uiState.update { it.copy(blockedReason = "kicked") }
                    }
                }
            }
            "note" -> {
                val text = json.optString("text", "").trim()
                if (text.isNotEmpty()) {
                    val note = SharedNoteState(
                        id = json.optString("id", UUID.randomUUID().toString()),
                        senderName = json.optString("senderName", session.name).take(40),
                        isSelf = false,
                        text = text,
                        sentAt = json.optLong("sentAt", System.currentTimeMillis())
                    )
                    _uiState.update { it.copy(notes = listOf(note) + it.notes.take(49)) }
                }
            }
            "file:offer" -> handleFileOffer(session, json)
            "file:done" -> handleFileDone(session, json)
            "file:verified" -> handleFileVerified(session, json)
            "file:cancel" -> handleFileCancel(session, json)
            "file:pause" -> {
                val id = json.optString("id", "")
                val send = activeSends[id]
                if (send != null && send.peerId == session.id) {
                    send.paused.set(true)
                    updateTransferRow(id) { it.copy(status = TransferStatus.PAUSED, detail = "Paused by peer") }
                }
            }
            "file:resume" -> {
                val id = json.optString("id", "")
                val offset = json.optLong("offset", -1L)
                activeSends[id]?.let { send ->
                    if (send.peerId != session.id) return@let
                    if (offset >= 0L) send.resumeOffset = offset
                    send.paused.set(false)
                    updateTransferRow(id) { it.copy(status = TransferStatus.ACTIVE, detail = "Resuming…") }
                }
            }
        }
    }

    /** Returns true if incoming session remains active, false if it was closed as a duplicate. */
    private fun deduplicatePeer(incoming: PeerSession): Boolean {
        val dup = sessions.values.firstOrNull {
            it.id != incoming.id && it.instanceId.isNotEmpty() && it.instanceId == incoming.instanceId
        } ?: return true
        val replaceExisting = NatBeamProtocol.shouldReplaceDuplicatePeer(
            existingApproved = dup.approved,
            existingIsDirect = dup.transport != TransportKind.WEBRTC,
            existingInitiatorId = if (dup.isInitiator) instanceId else dup.instanceId,
            existingOfferId = dup.offerId,
            incomingApproved = incoming.approved,
            incomingIsDirect = incoming.transport != TransportKind.WEBRTC,
            incomingInitiatorId = if (incoming.isInitiator) instanceId else incoming.instanceId,
            incomingOfferId = incoming.offerId
        )
        return if (replaceExisting) {
            closeSession(dup.id)
            true
        } else {
            closeSession(incoming.id)
            false
        }
    }

    fun acceptPeer(peerId: String) {
        if (!isHostRole) return
        val session = sessions[peerId] ?: return
        if (!session.verified || session.instanceId.isBlank()) return
        session.approved = true
        val payload = buildSignedHostMessage("host:approved", session.instanceId)
        viewModelScope.launch(Dispatchers.IO) {
            sendControlBlocking(session, payload)
        }
        refreshPeerStats(session)
        publishPeers()
    }

    fun declinePeer(peerId: String) {
        if (!isHostRole) return
        val session = sessions[peerId] ?: return
        cancelTransfersForPeer(peerId)
        val payload = buildSignedHostMessage("host:declined", session.instanceId)
        viewModelScope.launch(Dispatchers.IO) {
            sendControlBlocking(session, payload)
            delay(80L)
            closeSession(peerId)
        }
    }

    fun kickPeer(peerId: String) {
        if (!isHostRole) return
        val session = sessions[peerId] ?: return
        cancelTransfersForPeer(peerId)
        val payload = buildSignedHostMessage("host:kicked", session.instanceId)
        viewModelScope.launch(Dispatchers.IO) {
            sendControlBlocking(session, payload)
            delay(80L)
            closeSession(peerId)
        }
    }

    fun disconnectPeer(peerId: String) {
        val session = sessions[peerId] ?: return
        cancelTransfersForPeer(peerId)
        viewModelScope.launch(Dispatchers.IO) {
            sendControlBlocking(session, JSONObject().put("kind", "bye"))
            delay(80L)
            closeSession(peerId)
        }
    }

    fun requestRejoin() {
        blockedReason = ""
        sessionClosed = false
        _uiState.update { it.copy(blockedReason = "", sessionClosed = false) }
        reconnectTrackers(forceReset = true)
        viewModelScope.launch(Dispatchers.IO) { startLanLayer() }
    }

    private fun refreshPeerStats(session: PeerSession) {
        if (!session.verified || !session.approved) return
        val pc = session.pc ?: return
        rtcManager.extractStats(pc) { stats ->
            session.candidateType = stats.candidateType
            session.remoteIp = stats.remoteIp
            session.remotePort = stats.remotePort
            session.protocol = stats.protocol
            session.rttMs = stats.rttMs
            publishPeers()
        }
    }

    private fun publishPeers() {
        val verifiedSessions = sessions.values.filter { it.verified }
        val deduped = linkedMapOf<String, PeerSession>()
        verifiedSessions.forEach { s ->
            val key = s.instanceId.ifEmpty { s.id }
            val existing = deduped[key]
            if (existing == null || (s.approved && !existing.approved)) {
                deduped[key] = s
            }
        }
        val list = deduped.values.map { s ->
            PeerState(
                id = s.id,
                instanceId = s.instanceId,
                name = s.name,
                deviceType = s.deviceType,
                os = if (s.approved) s.os else "",
                browser = if (s.approved) s.browser else "",
                transport = s.transport,
                candidateType = s.candidateType,
                remoteIp = if (s.approved) s.remoteIp else null,
                remotePort = if (s.approved) s.remotePort else null,
                protocol = if (s.approved) s.protocol else null,
                rttMs = if (s.approved) s.rttMs else null,
                verified = true,
                admission = if (s.approved) PeerAdmission.APPROVED else PeerAdmission.PENDING,
                remoteIsHost = s.remoteIsHost,
                pub = s.pub,
                sasWords = s.sasWords,
                lastSeenAt = s.lastSeenAt,
                isIpOnlyPaired = s.isIpOnlyPaired
            )
        }
        val primarySas = list.firstOrNull { it.sasWords.isNotBlank() }?.sasWords ?: "—"
        _uiState.update { it.copy(peers = list, sasWords = primarySas) }
    }

    // --- Shared Clipboard ---

    fun sendNote(text: String): Boolean {
        val clean = text.trim()
        if (clean.isEmpty() || blockedReason.isNotEmpty()) return false
        val targets = sessions.values.filter { it.verified && it.approved }
        if (targets.isEmpty()) return false
        val noteId = UUID.randomUUID().toString()
        val now = System.currentTimeMillis()
        val payload = JSONObject()
            .put("kind", "note")
            .put("id", noteId)
            .put("senderName", _uiState.value.settings.deviceName)
            .put("text", clean)
            .put("sentAt", now)
        var sentAny = false
        targets.forEach { if (sendControl(it, payload)) sentAny = true }
        if (sentAny) {
            val note = SharedNoteState(noteId, "You", isSelf = true, text = clean, sentAt = now)
            _uiState.update { it.copy(notes = listOf(note) + it.notes.take(49)) }
        }
        return sentAny
    }

    // --- Streaming File Transfers ---

    fun sendFiles(uris: List<Uri>) {
        val targets = sessions.values.filter { it.verified && it.approved }
        if (targets.isEmpty() || blockedReason.isNotEmpty()) return
        targets.forEach { peer ->
            uris.forEach { uri -> launchFileSend(peer, uri) }
        }
    }

    private fun launchFileSend(peer: PeerSession, uri: Uri) {
        val isLan = peer.transport == TransportKind.DIRECT_LAN
        val chunkSize = when (peer.transport) {
            TransportKind.DIRECT_LAN -> NatBeamProtocol.LAN_CHUNK_BYTES
            TransportKind.HOTSPOT_WS -> NatBeamProtocol.DEFAULT_FALLBACK_CHUNK_BYTES
            TransportKind.WEBRTC -> NatBeamProtocol.computeChunkSize(peer.maxMsgSize)
        }
        val xferId = NatBeamCrypto.randomBytes(6).toHex()

        val send = ActiveSend(
            id = xferId,
            peerId = peer.id,
            uri = uri,
            name = "file.bin",
            size = 0L,
            mime = "application/octet-stream",
            chunkSize = chunkSize
        )
        activeSends[xferId] = send

        send.job = viewModelScope.launch(Dispatchers.IO) {
            val meta = queryFileMeta(uri)
            send.name = meta.name
            send.size = meta.size
            send.mime = meta.mime
            val updatedSend = send
            val totalChunks = NatBeamProtocol.computeTotalChunks(meta.size, chunkSize)

            val initial = TransferState(
                id = xferId,
                peerId = peer.id,
                name = meta.name,
                size = meta.size,
                mime = meta.mime,
                direction = TransferDirection.SEND,
                status = TransferStatus.STARTING,
                detail = "Starting stream · \${NatBeamProtocol.formatBytes(meta.size)}",
                canPauseResume = isLan,
                canCancel = true
            )
            addOrReplaceTransfer(initial)
            acquireWakeLock()

            // Zero-pause: emit file:offer immediately with empty sha256 plus both totalChunks and chunkSize.
            val offer = JSONObject()
                .put("kind", "file:offer")
                .put("id", xferId)
                .put("name", meta.name)
                .put("size", meta.size)
                .put("mime", meta.mime)
                .put("sha256", "")
                .put("totalChunks", totalChunks)
                .put("chunkSize", chunkSize)
                .put("senderName", _uiState.value.settings.deviceName)
            sendControl(peer, offer)

            val sha = NatBeamCrypto.newSha256()
            val startedAt = System.currentTimeMillis()
            var lastUiMs = 0L
            var lastNotifMs = 0L
            var chunkIndex = 0L
            var sentBytes = 0L

            try {
                var input = appContext.contentResolver.openInputStream(uri)
                    ?: throw IllegalStateException("Unable to open selected file")
                try {
                    val batch = mutableListOf<Pair<Long, ByteArray>>()
                    val readBuf = ByteArray(chunkSize)
                    while (!updatedSend.cancelled.get()) {
                        var didPause = false
                        while (updatedSend.paused.get() && !updatedSend.cancelled.get()) {
                            didPause = true
                            delay(120L)
                        }
                        if (updatedSend.cancelled.get()) break

                        // Real in-session rewind support over Direct LAN if receiver requested an earlier offset.
                        if (didPause && isLan) {
                            val reqOffset = updatedSend.resumeOffset
                            if (reqOffset in 0L until sentBytes) {
                                val aligned = NatBeamProtocol.computeResumeOffset(reqOffset, chunkSize)
                                runCatching { input.close() }
                                input = appContext.contentResolver.openInputStream(uri)
                                    ?: throw IllegalStateException("Unable to reopen file on resume")
                                sha.reset()
                                var skipped = 0L
                                val skipBuf = ByteArray(chunkSize)
                                while (skipped < aligned) {
                                    val want = minOf(skipBuf.size.toLong(), aligned - skipped).toInt()
                                    val n = input.read(skipBuf, 0, want)
                                    if (n <= 0) break
                                    sha.update(skipBuf, 0, n)
                                    skipped += n.toLong()
                                }
                                sentBytes = skipped
                                chunkIndex = skipped / chunkSize.toLong()
                                updatedSend.sentBytes.set(sentBytes)
                            }
                        }

                        val read = readFullyChunk(input, readBuf)
                        if (read <= 0) break
                        val slice = if (read == readBuf.size) readBuf.copyOf() else readBuf.copyOf(read)
                        sha.update(slice)
                        batch.add(chunkIndex to slice)
                        chunkIndex++

                        if (isLan) {
                            val (idx, plain) = batch.removeAt(0)
                            val sock = peer.socket ?: throw IllegalStateException("LAN socket closed")
                            val frame = NatBeamProtocol.packPlainLanChunk(xferId, idx, plain)
                            val ok = lanTransport?.sendFrame(sock, DirectLanTransport.TYPE_BINARY, frame) == true
                            if (!ok) throw IllegalStateException("LAN write failed")
                            sentBytes += plain.size
                        } else if (batch.size >= NatBeamProtocol.ENCRYPT_PIPELINE_DEPTH) {
                            sentBytes += flushWebRtcPipeline(peer, xferId, batch, updatedSend.cancelled)
                            batch.clear()
                        }

                        updatedSend.sentBytes.set(sentBytes)
                        val now = System.currentTimeMillis()
                        if (now - lastUiMs >= NatBeamProtocol.UI_THROTTLE_MS) {
                            lastUiMs = now
                            val pct = if (meta.size > 0) ((sentBytes * 100L) / meta.size).toInt().coerceIn(0, 100) else 0
                            val elapsedSec = ((now - startedAt).coerceAtLeast(1L)) / 1000.0
                            val speed = (sentBytes / elapsedSec).toLong()
                            val eta = NatBeamProtocol.formatEta((meta.size - sentBytes).coerceAtLeast(0L), speed)
                            val detail = "\${NatBeamProtocol.formatBytes(sentBytes)} / \${NatBeamProtocol.formatBytes(meta.size)} · \${NatBeamProtocol.formatSpeed(speed)} · ETA \$eta"
                            updateTransferRow(xferId) {
                                it.copy(
                                    transferredBytes = sentBytes,
                                    progressPct = pct,
                                    speedBps = speed,
                                    status = TransferStatus.ACTIVE,
                                    detail = detail
                                )
                            }
                            if (now - lastNotifMs >= NatBeamProtocol.NOTIF_THROTTLE_MS) {
                                lastNotifMs = now
                                TransferForegroundService.updateProgress(
                                    appContext,
                                    "Sending \${meta.name}",
                                    "\$pct% · \${NatBeamProtocol.formatSpeed(speed)} · ETA \$eta",
                                    pct
                                )
                            }
                        }
                    }

                    if (!isLan && batch.isNotEmpty() && !updatedSend.cancelled.get()) {
                        sentBytes += flushWebRtcPipeline(peer, xferId, batch, updatedSend.cancelled)
                        batch.clear()
                    }
                } finally {
                    runCatching { input.close() }
                }

                if (updatedSend.cancelled.get()) {
                    sendControl(peer, JSONObject().put("kind", "file:cancel").put("id", xferId))
                    updateTransferRow(xferId) {
                        it.copy(status = TransferStatus.CANCELLED, detail = "Cancelled", canPauseResume = false, canCancel = false)
                    }
                } else {
                    val digestHex = sha.digest().toHex()
                    sendControl(peer, JSONObject().put("kind", "file:done").put("id", xferId).put("sha256", digestHex))
                    updateTransferRow(xferId) {
                        it.copy(
                            transferredBytes = sentBytes,
                            progressPct = 100,
                            status = TransferStatus.VERIFYING,
                            detail = "Sent · awaiting SHA-256 confirmation…",
                            canPauseResume = false,
                            canCancel = false
                        )
                    }
                }
            } catch (e: Exception) {
                if (!updatedSend.cancelled.get()) {
                    updateTransferRow(xferId) {
                        it.copy(
                            status = TransferStatus.FAILED,
                            detail = e.message ?: "Transfer failed",
                            canPauseResume = false,
                            canCancel = false
                        )
                    }
                }
            } finally {
                activeSends.remove(xferId)
                stopServiceIfIdle()
            }
        }
    }

    private suspend fun flushWebRtcPipeline(
        peer: PeerSession,
        xferId: String,
        batch: List<Pair<Long, ByteArray>>,
        cancelled: AtomicBoolean
    ): Long = coroutineScope {
        val ctx = peer.v3Ctx ?: throw IllegalStateException("Protocol v3 session not active")
        val encrypted = batch.map { (idx, plain) ->
            async(Dispatchers.Default) {
                val seq = ctx.sendDataSeq.allocate()
                val iv = NatBeamProtocolV3.buildDirectionalIv(ctx.sendDataSalt, seq)
                val aad = NatBeamProtocolV3.buildDataAad(ctx.sessionId, ctx.sendDir, seq, xferId, idx.toInt())
                val ct = NatBeamCrypto.encryptAesGcm(ctx.sendDataKey, iv, plain, aad)
                Triple(idx, plain.size.toLong(), NatBeamProtocolV3.packBinaryChunkV3(xferId, idx.toInt(), seq, ct))
            }
        }.awaitAll().sortedBy { it.first }

        var bytesSent = 0L
        if (peer.transport == TransportKind.HOTSPOT_WS) {
            val ws = peer.wsClient ?: throw IllegalStateException("Hotspot WebSocket unavailable")
            for ((_, plainSize, packet) in encrypted) {
                if (cancelled.get()) break
                if (!ws.sendBinary(packet)) throw IllegalStateException("Hotspot WebSocket send failed")
                bytesSent += plainSize
            }
        } else {
            val dc = peer.dc ?: throw IllegalStateException("DataChannel unavailable")
            for ((_, plainSize, packet) in encrypted) {
                if (cancelled.get()) break
                val ok = rtcManager.sendBinaryWithBackpressure(dc, packet) { cancelled.get() }
                if (!ok) throw IllegalStateException("DataChannel send interrupted")
                bytesSent += plainSize
            }
        }
        bytesSent
    }

    private fun handleFileOffer(session: PeerSession, json: JSONObject) {
        val id = json.optString("id", "").ifBlank { return }
        val name = NatBeamProtocol.sanitizeFileName(json.optString("name", "file.bin"))
        val size = json.optLong("size", 0L).coerceAtLeast(0L)
        val mime = json.optString("mime", "application/octet-stream")
        val rawTotal = json.optLong("totalChunks", 0L).coerceAtLeast(0L)
        val chunkSize = NatBeamProtocol.inferChunkSize(json.optInt("chunkSize", 0), size, rawTotal)
        val totalChunks = if (rawTotal > 0L) rawTotal else NatBeamProtocol.computeTotalChunks(size, chunkSize)
        if (!NatBeamProtocol.validateFileOffer(size, chunkSize, totalChunks)) return
        val sha256 = json.optString("sha256", "")
        val isLan = session.transport == TransportKind.DIRECT_LAN

        val tempFile = tempStorage.createOrOpenTempFile(id)
        if (size == 0L && !tempFile.exists()) {
            runCatching { tempFile.createNewFile() }
        }
        val recv = ActiveReceive(
            id = id,
            peerId = session.id,
            name = name,
            size = size,
            mime = mime,
            chunkSize = chunkSize,
            totalChunks = totalChunks,
            tempFile = tempFile,
            expectedSha256 = sha256,
            doneReceived = sha256.isNotEmpty()
        )
        activeReceives[id] = recv
        acquireWakeLock()

        addOrReplaceTransfer(
            TransferState(
                id = id,
                peerId = session.id,
                name = name,
                size = size,
                mime = mime,
                direction = TransferDirection.RECEIVE,
                status = TransferStatus.ACTIVE,
                detail = "Receiving · \${NatBeamProtocol.formatBytes(size)}",
                canPauseResume = isLan,
                canCancel = true
            )
        )

        val queued = earlyChunks.remove(id)
        queued?.forEach { (idx, data) -> writeReceivedChunk(recv, idx, data) }

        if (recv.doneReceived && isReceiveComplete(recv)) {
            tryFinalizeReceive(recv)
        }
    }

    private fun isReceiveComplete(recv: ActiveReceive): Boolean {
        if (!recv.doneReceived) return false
        if (recv.totalChunks == 0L) return recv.size == 0L
        return recv.receivedChunks.cardinality().toLong() >= recv.totalChunks && recv.receivedBytes >= recv.size
    }

    private fun handleIncomingBinary(session: PeerSession, bytes: ByteArray, isPlainLan: Boolean) {
        if (!NatBeamProtocol.canProcessBinary(session.verified, session.approved)) return
        val id: String
        val idx: Long
        val plain: ByteArray
        if (isPlainLan) {
            // DirectLanTransport has already decrypted & replay-checked TYPE_V3_BINARY using V3SessionContext.
            val unpacked = runCatching { NatBeamProtocol.unpackPlainLanChunk(bytes) }.getOrNull() ?: return
            id = unpacked.id
            idx = unpacked.index
            plain = unpacked.data
        } else {
            val ctx = session.v3Ctx ?: return
            if (bytes.isEmpty() || bytes[0] != NatBeamProtocolV3.FRAME_MAGIC) return
            val unpacked = runCatching { NatBeamProtocolV3.unpackBinaryChunkV3(bytes) }.getOrNull() ?: return
            if (!ctx.recvDataReplay.canAccept(unpacked.seq)) return
            id = unpacked.id
            idx = unpacked.idx.toLong()
            val iv = NatBeamProtocolV3.buildDirectionalIv(ctx.recvDataSalt, unpacked.seq)
            val aad = NatBeamProtocolV3.buildDataAad(ctx.sessionId, ctx.recvDir, unpacked.seq, id, unpacked.idx)
            plain = runCatching { NatBeamCrypto.decryptAesGcm(ctx.recvDataKey, iv, unpacked.ct, aad) }.getOrNull()
                ?: return
            if (!ctx.recvDataReplay.markAccepted(unpacked.seq)) return
        }

        val recv = activeReceives[id]
        if (recv == null) {
            val list = earlyChunks.getOrPut(id) { mutableListOf() }
            if (list.size < 128) list.add(idx to plain)
            return
        }
        writeReceivedChunk(recv, idx, plain)
    }

    private fun writeReceivedChunk(recv: ActiveReceive, index: Long, data: ByteArray) {
        synchronized(recv) {
            if (index < 0L || (recv.totalChunks > 0L && index >= recv.totalChunks)) return
            val offset = index * recv.chunkSize.toLong()
            runCatching { tempStorage.writeChunkAtOffset(recv.tempFile, offset, data) }.onFailure { return }

            if (!recv.receivedChunks.get(index.toInt())) {
                recv.receivedChunks.set(index.toInt())
                recv.receivedBytes += data.size.toLong()
            }

            val now = System.currentTimeMillis()
            if (now - recv.lastUiMs >= NatBeamProtocol.UI_THROTTLE_MS || recv.receivedBytes >= recv.size) {
                recv.lastUiMs = now
                val pct = if (recv.size > 0) ((recv.receivedBytes * 100L) / recv.size).toInt().coerceIn(0, 100) else 100
                val elapsedSec = ((now - recv.startMs).coerceAtLeast(1L)) / 1000.0
                val speed = (recv.receivedBytes / elapsedSec).toLong()
                val eta = NatBeamProtocol.formatEta((recv.size - recv.receivedBytes).coerceAtLeast(0L), speed)
                val detail = "\${NatBeamProtocol.formatBytes(recv.receivedBytes)} / \${NatBeamProtocol.formatBytes(recv.size)} · \${NatBeamProtocol.formatSpeed(speed)} · ETA \$eta"
                updateTransferRow(recv.id) {
                    it.copy(
                        transferredBytes = recv.receivedBytes,
                        progressPct = pct,
                        speedBps = speed,
                        status = TransferStatus.ACTIVE,
                        detail = detail
                    )
                }
                if (now - recv.lastNotifMs >= NatBeamProtocol.NOTIF_THROTTLE_MS) {
                    recv.lastNotifMs = now
                    TransferForegroundService.updateProgress(
                        appContext,
                        "Receiving \${recv.name}",
                        "\$pct% · \${NatBeamProtocol.formatSpeed(speed)} · ETA \$eta",
                        pct
                    )
                }
            }

            if (isReceiveComplete(recv)) {
                tryFinalizeReceive(recv)
            }
        }
    }

    private fun handleFileDone(session: PeerSession, json: JSONObject) {
        val id = json.optString("id", "").ifBlank { return }
        val recv = activeReceives[id] ?: return
        if (recv.peerId != session.id) return
        synchronized(recv) {
            recv.expectedSha256 = json.optString("sha256", recv.expectedSha256)
            recv.doneReceived = true
            if (isReceiveComplete(recv)) {
                tryFinalizeReceive(recv)
            }
        }
    }

    private fun tryFinalizeReceive(recv: ActiveReceive) {
        if (recv.exportStarted) return
        recv.exportStarted = true
        val useSha = recv.expectedSha256.isNotBlank()
        val verifyMode = if (useSha) "sha256" else "gcm"
        updateTransferRow(recv.id) {
            it.copy(
                progressPct = 100,
                status = TransferStatus.VERIFYING,
                detail = if (useSha) "Verifying SHA-256…" else "Finalizing AES-GCM file…",
                canPauseResume = false,
                canCancel = false
            )
        }
        viewModelScope.launch(Dispatchers.IO) {
            val savedUri = tempStorage.verifyAndExportAtomically(
                transferId = recv.id,
                displayName = recv.name,
                mimeType = recv.mime,
                expectedSha256 = recv.expectedSha256
            )
            activeReceives.remove(recv.id)
            if (savedUri != null) {
                sessions[recv.peerId]?.let { peer ->
                    sendControl(
                        peer,
                        JSONObject()
                            .put("kind", "file:verified")
                            .put("id", recv.id)
                            .put("verified", true)
                            .put("mode", verifyMode)
                    )
                }
                updateTransferRow(recv.id) {
                    it.copy(
                        progressPct = 100,
                        status = TransferStatus.SAVED,
                        savedUri = savedUri.toString(),
                        detail = if (useSha) "Saved to Downloads/NATBeam · SHA-256 verified" else "Saved to Downloads/NATBeam · Verified (AES-GCM)",
                        canPauseResume = false,
                        canCancel = false
                    )
                }
            } else {
                sessions[recv.peerId]?.let { peer ->
                    sendControl(
                        peer,
                        JSONObject()
                            .put("kind", "file:verified")
                            .put("id", recv.id)
                            .put("verified", false)
                            .put("mode", verifyMode)
                    )
                }
                updateTransferRow(recv.id) {
                    it.copy(
                        status = TransferStatus.HASH_MISMATCH,
                        detail = "SHA-256 mismatch — temporary file discarded",
                        canPauseResume = false,
                        canCancel = false
                    )
                }
            }
            stopServiceIfIdle()
        }
    }

    private fun handleFileVerified(session: PeerSession, json: JSONObject) {
        val id = json.optString("id", "")
        val row = _uiState.value.transfers.firstOrNull { it.id == id } ?: return
        if (row.peerId != session.id) return
        val ok = json.optBoolean("verified", false)
        val mode = json.optString("mode", "sha256")
        updateTransferRow(id) {
            if (!ok) {
                it.copy(
                    progressPct = 100,
                    status = TransferStatus.HASH_MISMATCH,
                    detail = "Receiver reported SHA-256 mismatch",
                    canPauseResume = false,
                    canCancel = false
                )
            } else {
                it.copy(
                    progressPct = 100,
                    status = if (mode == "gcm") TransferStatus.VERIFIED_GCM else TransferStatus.VERIFIED,
                    detail = if (mode == "gcm") "Delivered & verified (AES-GCM)" else "Delivered & SHA-256 verified",
                    canPauseResume = false,
                    canCancel = false
                )
            }
        }
    }

    private fun handleFileCancel(session: PeerSession, json: JSONObject) {
        val id = json.optString("id", "")
        val send = activeSends[id]
        val recv = activeReceives[id]
        if (send != null && send.peerId != session.id) return
        if (recv != null && recv.peerId != session.id) return
        if (send == null && recv == null) return
        activeSends.remove(id)?.cancelled?.set(true)
        activeReceives.remove(id)?.let { tempStorage.deleteTempFile(it.id) }
        earlyChunks.remove(id)
        updateTransferRow(id) {
            it.copy(status = TransferStatus.CANCELLED, detail = "Cancelled by peer", canPauseResume = false, canCancel = false)
        }
        stopServiceIfIdle()
    }

    fun togglePauseResume(transferId: String) {
        val send = activeSends[transferId]
        if (send != null) {
            val peer = sessions[send.peerId]
            val nextPaused = !send.paused.get()
            send.paused.set(nextPaused)
            if (peer != null) {
                sendControl(
                    peer,
                    JSONObject()
                        .put("kind", if (nextPaused) "file:pause" else "file:resume")
                        .put("id", transferId)
                        .put("offset", send.sentBytes.get())
                )
            }
            updateTransferRow(transferId) {
                it.copy(
                    status = if (nextPaused) TransferStatus.PAUSED else TransferStatus.ACTIVE,
                    detail = if (nextPaused) "Paused" else "Resuming…"
                )
            }
            return
        }
        val recv = activeReceives[transferId]
        if (recv != null) {
            val peer = sessions[recv.peerId] ?: return
            val row = _uiState.value.transfers.firstOrNull { it.id == transferId } ?: return
            val currentlyPaused = row.status == TransferStatus.PAUSED
            val nextPaused = !currentlyPaused
            sendControl(
                peer,
                JSONObject()
                    .put("kind", if (nextPaused) "file:pause" else "file:resume")
                    .put("id", transferId)
                    .put("offset", NatBeamProtocol.computeResumeOffset(recv.receivedBytes, recv.chunkSize))
            )
            updateTransferRow(transferId) {
                it.copy(
                    status = if (nextPaused) TransferStatus.PAUSED else TransferStatus.ACTIVE,
                    detail = if (nextPaused) "Paused" else "Resuming…"
                )
            }
        }
    }

    fun cancelTransfer(transferId: String) {
        activeSends.remove(transferId)?.let { send ->
            send.cancelled.set(true)
            send.job?.cancel()
            sessions[send.peerId]?.let { sendControl(it, JSONObject().put("kind", "file:cancel").put("id", transferId)) }
        }
        activeReceives.remove(transferId)?.let { recv ->
            tempStorage.deleteTempFile(recv.id)
            sessions[recv.peerId]?.let { sendControl(it, JSONObject().put("kind", "file:cancel").put("id", transferId)) }
        }
        earlyChunks.remove(transferId)
        updateTransferRow(transferId) {
            it.copy(status = TransferStatus.CANCELLED, detail = "Cancelled", canPauseResume = false, canCancel = false)
        }
        stopServiceIfIdle()
    }

    fun cancelAllActiveTransfers() {
        (activeSends.keys.toList() + activeReceives.keys.toList()).distinct().forEach { cancelTransfer(it) }
    }

    private fun cancelTransfersForPeer(peerId: String) {
        activeSends.values.filter { it.peerId == peerId }.map { it.id }.forEach { cancelTransfer(it) }
        activeReceives.values.filter { it.peerId == peerId }.map { it.id }.forEach { cancelTransfer(it) }
    }

    // --- Settings & Cache ---

    fun saveSettings(next: AppSettings, reconnect: Boolean) {
        settingsStore.saveSettings(next)
        _uiState.update { it.copy(settings = next) }
        if (reconnect) {
            reconnectTrackers()
        }
    }

    fun clearCache() {
        tempStorage.cleanupStaleFiles()
        settingsStore.clearFeedCache()
        feedTrackers = emptyList()
        feedUpdatedAt = 0L
        _uiState.update { it.copy(feedUpdatedAt = 0L) }
    }

    fun dismissNotice() {
        _uiState.update { it.copy(noticeTitle = "", noticeMessage = "", noticeIsError = false) }
    }

    private fun showNotice(title: String, message: String, isError: Boolean) {
        _uiState.update { it.copy(noticeTitle = title, noticeMessage = message, noticeIsError = isError) }
    }

    // --- Utilities & Cleanup ---

    private fun addOrReplaceTransfer(item: TransferState) {
        _uiState.update { state ->
            val rest = state.transfers.filterNot { it.id == item.id }
            state.copy(transfers = listOf(item) + rest)
        }
    }

    private fun updateTransferRow(id: String, transform: (TransferState) -> TransferState) {
        _uiState.update { state ->
            state.copy(transfers = state.transfers.map { if (it.id == id) transform(it) else it })
        }
    }

    private data class FileMeta(val name: String, val size: Long, val mime: String)

    private fun queryFileMeta(uri: Uri): FileMeta {
        var name = "file.bin"
        var size = 0L
        appContext.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (nameIdx >= 0) name = cursor.getString(nameIdx) ?: name
                if (sizeIdx >= 0) size = cursor.getLong(sizeIdx)
            }
        }
        val mime = appContext.contentResolver.getType(uri) ?: "application/octet-stream"
        return FileMeta(NatBeamProtocol.sanitizeFileName(name), size.coerceAtLeast(0L), mime)
    }

    private fun readFullyChunk(input: java.io.InputStream, buf: ByteArray): Int {
        var total = 0
        while (total < buf.size) {
            val n = input.read(buf, total, buf.size - total)
            if (n <= 0) break
            total += n
        }
        return total
    }

    private fun acquireWakeLock() {
        runCatching {
            if (!wakeLock.isHeld) wakeLock.acquire(30L * 60L * 1000L)
        }
    }

    private fun stopServiceIfIdle() {
        if (activeSends.isEmpty() && activeReceives.isEmpty()) {
            TransferForegroundService.stop(appContext)
            runCatching { if (wakeLock.isHeld) wakeLock.release() }
        }
    }

    private fun registerConnectivityMonitor() {
        val currentCaps = connectivityManager.getNetworkCapabilities(connectivityManager.activeNetwork)
        val offlineNow = currentCaps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) != true
        _uiState.update { it.copy(isOffline = offlineNow) }

        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                val wasOffline = _uiState.value.isOffline
                _uiState.update { it.copy(isOffline = false) }
                if (wasOffline) reconnectTrackers()
            }

            override fun onLost(network: Network) {
                val caps = connectivityManager.getNetworkCapabilities(connectivityManager.activeNetwork)
                val stillOnline = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
                _uiState.update { it.copy(isOffline = !stillOnline) }
            }
        }
        networkCallback = cb
        runCatching { connectivityManager.registerDefaultNetworkCallback(cb) }
    }

    private fun closeSession(sessionId: String) {
        val session = sessions.remove(sessionId) ?: return
        session.v3Ctx?.zero()
        session.v3Ctx = null
        session.hs?.pendingCtx?.zero()
        session.hs = null
        session.sessionKeyBytes?.fill(0)
        session.sessionKeyBytes = null
        publishPeers()
        // Close sockets and WebRTC handles off the native signaling callback thread to prevent deadlocks.
        viewModelScope.launch(Dispatchers.IO) {
            session.socket?.let {
                socketToSessionId.remove(it)
                lanTransport?.closeSocket(it)
            }
            session.wsClient?.let {
                wsToSessionId.remove(it.id)
                it.close()
            }
            session.dc?.let { runCatching { it.close() } }
            session.pc?.let { rtcManager.closePeerConnection(it) }
        }
    }

    private fun handleSessionDisconnected(sessionId: String) {
        cancelTransfersForPeer(sessionId)
        closeSession(sessionId)
    }

    private fun tearDownTransports() {
        lanRaceJob?.cancel()
        lanRaceJob = null
        cancelAllActiveTransfers()
        trackerSockets.values.forEach { runCatching { it.close(1000, "room change") } }
        trackerSockets.clear()
        val sessionPcs = sessions.values.mapNotNull { it.pc }.toSet()
        pendingOffers.values.forEach { pending ->
            if (pending.pc !in sessionPcs) rtcManager.closePeerConnection(pending.pc)
        }
        pendingOffers.clear()
        answeredOfferIds.clear()
        pendingDirectOfferPc?.let { pc ->
            if (pc !in sessionPcs) rtcManager.closePeerConnection(pc)
        }
        pendingDirectOfferPc = null
        sessions.keys.toList().forEach { closeSession(it) }
        lanDiscovery.stopAll()
        lanBeacon.stop()
        lanTransport?.close()
        lanTransport = null
        localWebServer?.stop()
        localWebServer = null
    }

    private fun startHeartbeatLoop() {
        heartbeatJob?.cancel()
        heartbeatJob = viewModelScope.launch(Dispatchers.IO) {
            while (true) {
                delay(8_000L)
                if (sessionClosed) continue
                val now = System.currentTimeMillis()
                pendingOffers.entries.toList().forEach { (oid, pending) ->
                    if (now - pending.createdAt > 90_000L) {
                        pendingOffers.remove(oid)
                        val s = sessions[pending.sessionId]
                        if (s == null || s.openedAt == 0L) {
                            closeSession(pending.sessionId)
                        }
                    }
                }
                answeredOfferIds.entries.toList().forEach { (oid, ts) ->
                    if (now - ts > 90_000L) {
                        answeredOfferIds.remove(oid)
                    }
                }
                sessions.values.toList().forEach { s ->
                    if (s.verified && now - s.lastSeenAt > 22_000L) {
                        handleSessionDisconnected(s.id)
                    } else if (!s.verified && s.openedAt > 0L && now - s.openedAt > 12_000L) {
                        closeSession(s.id)
                    } else if (s.verified) {
                        runCatching { sendControlBlocking(s, JSONObject().put("kind", "ping").put("ts", now)) }
                    }
                }
                val ui = _uiState.value
                val hasConnectedTracker = trackerMap.values.any { it.status == TrackerStatus.CONNECTED }
                if (!ui.isOffline && !ui.hotspot.active && !ui.lanRaceActive && !hasConnectedTracker &&
                    now - lastTrackerReconnectMs > 25_000L
                ) {
                    reconnectTrackers()
                }
            }
        }
    }

    override fun onCleared() {
        heartbeatJob?.cancel()
        roomSetupJob?.cancel()
        TransferForegroundService.onCancelRequested = null
        networkCallback?.let { runCatching { connectivityManager.unregisterNetworkCallback(it) } }
        tearDownTransports()
        hotspotManager.dispose()
        tempStorage.cleanupStaleFiles()
        rtcManager.dispose()
        super.onCleared()
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/ui/NatBeamScreen.kt',
    category: 'ui',
    summary: 'Compose Material 3 UI matching the rendered web preview 1:1 — pairing bar, dashed drop zone, transfers, clipboard, peers, trackers, NB1/NB2, QR, settings sheet',
    content: `package com.natbeam.app.ui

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

    val approvedCount = state.peers.count { it.verified && it.admission == PeerAdmission.APPROVED }
    val hasPendingGuest = state.peers.any { it.verified && it.admission == PeerAdmission.PENDING }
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
                    text = "\$approvedCount connected",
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
                            text = if (state.noticeTitle.isNotBlank()) "\${state.noticeTitle}: \${state.noticeMessage}" else state.noticeMessage,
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
                            subtitle = "Room \${state.roomCode} · Opens HTTPS invite link",
                            payload = inviteUrl,
                            sasLabel = if (state.sasWords != "—") "Verify: \${state.sasWords}" else "Verify words appear once a peer connects",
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
                            subtitle = "Opens http://\${state.hotspot.hostIp}:\${state.hotspot.httpPort} directly. IP+port alone also works via ECDH pairing.",
                            payload = hotspotBrowserUrl,
                            sasLabel = if (state.sasWords != "—") "Verify: \${state.sasWords}" else "Verify words appear after connecting",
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
                    if (sasWords != "—") "Verify: \$sasWords" else "Verify: waiting",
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
                            "\$queuedCount shared file(s) ready",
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
                    "\${transfers.size}",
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
                "\${item.progressPct}%",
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
                        text = "\${note.senderName}: \${note.text}",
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
    val approvedCount = peers.count { it.verified && it.admission == PeerAdmission.APPROVED }
    NatBeamCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("Connected Peers", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = NatBeamColors.InkDark)
            Text(
                "\$approvedCount",
                fontSize = 12.sp,
                fontFamily = FontFamily.Monospace,
                color = NatBeamColors.InkSubtle
            )
        }
        Spacer(Modifier.height(10.dp))

        if (peers.isEmpty()) {
            Text(
                text = if (blockedReason.isNotEmpty()) {
                    "Disconnected from this room."
                } else {
                    "No verified peer connected yet. Verified devices appear after cryptographic handshake."
                },
                fontSize = 12.sp,
                color = NatBeamColors.InkSubtle,
                lineHeight = 18.sp
            )
        } else {
            peers.forEachIndexed { idx, peer ->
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
                                        "\${peer.name} wants to join",
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = NatBeamColors.InkDark
                                    )
                                    Text("Pending", fontSize = 12.sp, fontWeight = FontWeight.Medium, color = NatBeamColors.WarnAmber)
                                }
                                Spacer(Modifier.height(4.dp))
                                if (peer.isIpOnlyPaired) {
                                    Text(
                                        "IP-only pairing · compare these 4 words on both screens before accepting:",
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = NatBeamColors.WarnAmber
                                    )
                                    Spacer(Modifier.height(4.dp))
                                }
                                Text(
                                    "Verify: \${peer.sasWords.ifBlank { "—" }}\${if (peer.isIpOnlyPaired) "" else " · approve to enable files and clipboard."}",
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
                                "Verify: \${peer.sasWords.ifBlank { "—" }} · Waiting for the host to accept.",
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
                            val formattedIp = if (ip.contains(":")) "[\$ip]" else ip
                            val portPart = peer.remotePort?.let { ":\$it" } ?: ""
                            val protoPart = peer.protocol?.let { " · \$it" } ?: ""
                            "\$formattedIp\$portPart\$protoPart"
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
                            PeerMetaRow("Device", "\$devLabel · \${peer.os} · \${peer.browser}".trim(' ', '·'))
                            PeerMetaRow("Path", NatBeamProtocol.pathLabel(peer.candidateType, peer.transport))
                            if (endpoint != null) PeerMetaRow("Endpoint", endpoint)
                            if (peer.rttMs != null) PeerMetaRow("Latency", "\${peer.rttMs} ms")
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
                        hotspot.active -> "Serving local web UI & TCP · \${hotspot.hostIp}:\${hotspot.httpPort}"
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
                            text = "Wi-Fi: \${hotspot.ssid}",
                            fontSize = 12.sp,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.SemiBold,
                            color = NatBeamColors.InkDark
                        )
                        Text(
                            text = "Password: \${hotspot.password}",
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
                            text = "http://\${hotspot.hostIp}:\${hotspot.httpPort}",
                            fontSize = 12.sp,
                            fontFamily = FontFamily.Monospace,
                            color = NatBeamColors.BrandBlue
                        )
                        IconButton(
                            onClick = { onCopy("http://\${hotspot.hostIp}:\${hotspot.httpPort}") },
                            modifier = Modifier.size(30.dp)
                        ) {
                            Icon(Icons.Outlined.ContentCopy, contentDescription = "Copy server address", modifier = Modifier.size(15.dp), tint = NatBeamColors.InkSecondary)
                        }
                    }
                    Text(
                        text = "Direct TCP port: \${hotspot.tcpPort} · Encryption key stays in QR fragment",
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
                    "\$connectedCount/\${trackers.size} connected · key never shared",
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
                    "connected · \${tracker.latencyMs} ms"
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
                            "\${data.wifiSsid} · \${data.wifiPassword}",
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
    var trackersText by remember { mutableStateOf(settings.customTrackers.joinToString("\\n")) }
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
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/ui/MainActivity.kt',
    category: 'ui',
    summary: 'Edge-to-edge host Activity handling App Links, Share Target, runtime permissions, file picker, and Open saved file intent',
    content: `package com.natbeam.app.ui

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
`,
  },
  {
    path: 'app/src/test/java/com/natbeam/app/NatBeamProtocolTest.kt',
    category: 'tests',
    summary: 'JUnit 4 suite covering AES-256-GCM, _wt envelopes, chunk framing, NB1/NB2 codec, tie-breaker, admission gate, TURN, and helpers',
    content: `package com.natbeam.app

import com.natbeam.app.crypto.NatBeamCrypto
import com.natbeam.app.model.TransportKind
import com.natbeam.app.protocol.NatBeamProtocol
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NatBeamProtocolTest {

    @Test
    fun roomCodesAndInviteUrlsAreValid() {
        val code = NatBeamProtocol.generateRoomCode()
        assertTrue(NatBeamProtocol.isValidRoomCode(code))
        val key = NatBeamCrypto.encodeBase64Url(NatBeamCrypto.generateRoomKeyBytes())
        val url = NatBeamProtocol.buildInviteUrl("https://lmehdi.netlify.app", code, key)
        assertTrue(url.startsWith("https://lmehdi.netlify.app/?room=\$code#k=\$key"))
        val parsed = NatBeamProtocol.parseInviteInput(url)
        assertNotNull(parsed)
        assertEquals(code, parsed?.room)
        assertEquals(key, parsed?.key)
    }

    @Test
    fun aesGcmAndWtEnvelopeRoundTrip() {
        val key = NatBeamCrypto.generateRoomKeyBytes()
        val iv = NatBeamCrypto.randomIv()
        val msg = "NATBeam end-to-end payload".toByteArray(Charsets.UTF_8)
        val ct = NatBeamCrypto.encryptAesGcm(key, iv, msg)
        assertArrayEquals(msg, NatBeamCrypto.decryptAesGcm(key, iv, ct))

        val env = NatBeamCrypto.encryptControlEnvelope(
            key,
            JSONObject().put("kind", "note").put("id", "n1").put("senderName", "Android").put("text", "hi").put("sentAt", 1L)
        )
        assertTrue(env.contains("\\"_wt\\""))
        val decoded = NatBeamCrypto.decryptControlEnvelope(key, env)
        assertNotNull(decoded)
        assertEquals("note", decoded?.optString("kind"))
        assertEquals("hi", decoded?.optString("text"))
    }

    @Test
    fun binaryAndLanChunkFramingRoundTrip() {
        val key = NatBeamCrypto.generateRoomKeyBytes()
        val iv = NatBeamCrypto.randomIv()
        val plain = "chunk-bytes-0123456789".toByteArray(Charsets.UTF_8)
        val ct = NatBeamCrypto.encryptAesGcm(key, iv, plain)
        val frame = NatBeamProtocol.packChunk("xfer42", 7L, iv, ct)
        val unpacked = NatBeamProtocol.unpackChunk(frame)
        assertEquals("xfer42", unpacked.id)
        assertEquals(7L, unpacked.index)
        assertArrayEquals(plain, NatBeamCrypto.decryptAesGcm(key, unpacked.iv, unpacked.ct))

        val lanFrame = NatBeamProtocol.packPlainLanChunk("lan9", 12L, plain)
        val lanUnpacked = NatBeamProtocol.unpackPlainLanChunk(lanFrame)
        assertEquals("lan9", lanUnpacked.id)
        assertEquals(12L, lanUnpacked.index)
        assertArrayEquals(plain, lanUnpacked.data)
    }

    @Test
    fun chunkSizingAndNegotiationMatchBrowser() {
        assertEquals(65280, NatBeamProtocol.computeChunkSize(65536))
        assertEquals(65280, NatBeamProtocol.computeChunkSize(0))
        assertEquals(196608, NatBeamProtocol.computeChunkSize(262144))
        assertEquals(3L, NatBeamProtocol.computeTotalChunks(150_000L, 65280))
        assertEquals(0L, NatBeamProtocol.computeTotalChunks(0L, 65280))
        assertEquals(196608, NatBeamProtocol.inferChunkSize(196608, 500_000L, 3L))
        assertEquals(65280, NatBeamProtocol.inferChunkSize(0, 150_000L, 3L))
        assertEquals(196608, NatBeamProtocol.inferChunkSize(0, 500_000L, 3L))
    }

    @Test
    fun directHandshakeDeflateCodecRoundTrip() {
        val sdp = "v=0\\r\\no=- 123 2 IN IP4 127.0.0.1\\r\\ns=-\\r\\n"
        val offerToken = NatBeamProtocol.encodeDirectSignal("NB1", sdp)
        assertTrue(offerToken.startsWith("NB1:z:"))
        val decoded = NatBeamProtocol.decodeDirectSignal(offerToken)
        assertNotNull(decoded)
        assertEquals("NB1", decoded?.first)
        assertEquals(sdp, decoded?.second)
    }

    @Test
    fun hostTieBreakerAndAdmissionGateAreStrict() {
        assertTrue(NatBeamProtocol.resolveHostWins(true, 100L, "bbb", true, 200L, "aaa"))
        assertFalse(NatBeamProtocol.resolveHostWins(true, 200L, "bbb", true, 100L, "aaa"))
        assertTrue(NatBeamProtocol.resolveHostWins(true, 100L, "aaa", true, 100L, "bbb"))

        assertTrue(NatBeamProtocol.canProcessControl(false, false, "hello"))
        assertFalse(NatBeamProtocol.canProcessControl(true, false, "file:offer"))
        assertFalse(NatBeamProtocol.canProcessControl(true, false, "note"))
        assertFalse(NatBeamProtocol.canProcessBinary(true, false))
        assertTrue(NatBeamProtocol.canProcessBinary(true, true))
    }

    @Test
    fun trackerTurnSanitizeAndFormatHelpersWork() {
        assertEquals("wss://tracker.openwebtorrent.com", NatBeamProtocol.canonicalizeWss("WSS://tracker.openwebtorrent.com:443/"))
        assertNull(NatBeamProtocol.canonicalizeWss("ws://insecure.example"))
        assertTrue(NatBeamProtocol.isValidTurnUrl("turns:turn.example.com:5349"))
        assertTrue(NatBeamProtocol.isValidTurnUrl(""))
        assertFalse(NatBeamProtocol.isValidTurnUrl("http://not-turn.example"))
        assertEquals("Local Wi-Fi (Direct TCP)", NatBeamProtocol.pathLabel("host", TransportKind.DIRECT_LAN))
        assertEquals("Offline Hotspot (Browser WS)", NatBeamProtocol.pathLabel("host", TransportKind.HOTSPOT_WS))
        assertEquals("Relay (TURN)", NatBeamProtocol.pathLabel("relay", TransportKind.WEBRTC))
        assertEquals("report_2026_.pdf", NatBeamProtocol.sanitizeFileName("report/2026?.pdf"))
        assertEquals("1.5 KB", NatBeamProtocol.formatBytes(1536L))
        assertEquals("1m 5s", NatBeamProtocol.formatEta(65_000L, 1_000L))
    }

    @Test
    fun hotspotQrAndHmacLanTagWork() {
        val wifiQr = NatBeamProtocol.buildWifiQrPayload("My;Hot:Spot", "pa,ss\\"1")
        assertEquals("WIFI:T:WPA;S:My\\\\;Hot\\\\:Spot;P:pa\\\\,ss\\\\\\"1;;", wifiQr)

        val key = NatBeamCrypto.encodeBase64Url(NatBeamCrypto.generateRoomKeyBytes())
        val browserUrl = NatBeamProtocol.buildHotspotBrowserUrl("192.168.43.1", 45457, "ABCD-2345", key)
        assertEquals("http://192.168.43.1:45457/?room=ABCD-2345#k=\$key", browserUrl)
        assertTrue(NatBeamProtocol.isPrivateLanHost("192.168.43.1"))
        assertTrue(NatBeamProtocol.isPrivateLanHost("10.0.0.5"))
        assertFalse(NatBeamProtocol.isPrivateLanHost("8.8.8.8"))

        val appQr = NatBeamProtocol.buildHotspotAppQrPayload("DIRECT-NB", "secret123", "192.168.43.1", 45455, "ABCD-2345", key)
        val parsed = NatBeamProtocol.parseHotspotAppQr(appQr)
        assertNotNull(parsed)
        assertEquals("DIRECT-NB", parsed?.ssid)
        assertEquals("secret123", parsed?.password)
        assertEquals("192.168.43.1", parsed?.hostIp)
        assertEquals(45455, parsed?.tcpPort)
        assertEquals("ABCD-2345", parsed?.room)
        assertEquals(key, parsed?.key)

        val k1 = NatBeamCrypto.generateRoomKeyBytes()
        val k2 = NatBeamCrypto.generateRoomKeyBytes()
        val t1 = NatBeamCrypto.deriveLanServiceTag("ABCD-2345", k1)
        val t2 = NatBeamCrypto.deriveLanServiceTag("ABCD-2345", k2)
        assertEquals(12, t1.length)
        assertFalse(t1 == t2)
    }

    @Test
    fun v2CryptoAadEcdsaEcdhPairwiseSasAndDirectSignalExtras() {
        // Guest-guest tie-breaker must NEVER promote a guest to host
        assertFalse(NatBeamProtocol.resolveHostWins(false, 100L, "aaa", false, 200L, "bbb"))
        assertFalse(NatBeamProtocol.resolveHostWins(false, 200L, "bbb", false, 100L, "aaa"))

        // AES-GCM chunk AAD rejects wrong index or wrong transfer ID
        val key = NatBeamCrypto.generateRoomKeyBytes()
        val iv = NatBeamCrypto.randomIv()
        val plain = "aad-bound-chunk".toByteArray(Charsets.UTF_8)
        val aadGood = NatBeamProtocol.chunkAadBytes("xfer-1", 3L)
        val ct = NatBeamCrypto.encryptAesGcm(key, iv, plain, aadGood)
        assertArrayEquals(plain, NatBeamCrypto.decryptAesGcm(key, iv, ct, aadGood))
        val wrongIdx = runCatching { NatBeamCrypto.decryptAesGcm(key, iv, ct, NatBeamProtocol.chunkAadBytes("xfer-1", 4L)) }
        val wrongId = runCatching { NatBeamCrypto.decryptAesGcm(key, iv, ct, NatBeamProtocol.chunkAadBytes("xfer-2", 3L)) }
        assertTrue(wrongIdx.isFailure)
        assertTrue(wrongId.isFailure)

        // ECDSA P-256 sign/verify over canonical host payload
        val hostKp = NatBeamCrypto.generateP256KeyPair()
        val otherKp = NatBeamCrypto.generateP256KeyPair()
        val hostPub = NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(hostKp.public)
        val otherPub = NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(otherKp.public)
        val payload = NatBeamProtocol.canonicalHostPayload("host:approved", "ABCD-2345", hostPub, "guest-1", 1L, 1700000000000L)
        val sig = NatBeamCrypto.signP256B64u(hostKp.private, payload)
        assertTrue(NatBeamCrypto.verifyP256B64u(hostPub, payload, sig))
        assertFalse(NatBeamCrypto.verifyP256B64u(otherPub, payload, sig))
        val wrongTarget = NatBeamProtocol.canonicalHostPayload("host:approved", "ABCD-2345", hostPub, "guest-2", 1L, 1700000000000L)
        assertFalse(NatBeamCrypto.verifyP256B64u(hostPub, wrongTarget, sig))

        // ECDH shared secret symmetry & derived per-session key
        val hostEph = NatBeamCrypto.generateP256KeyPair()
        val guestEph = NatBeamCrypto.generateP256KeyPair()
        val hostEphPub = NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(hostEph.public)
        val guestEphPub = NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(guestEph.public)
        val s1 = NatBeamCrypto.ecdhSharedX32(hostEph.private, guestEphPub)
        val s2 = NatBeamCrypto.ecdhSharedX32(guestEph.private, hostEphPub)
        assertArrayEquals(s1, s2)
        val kA = NatBeamCrypto.derivePairSessionKey("ABCD-2345", s1, hostEphPub, guestEphPub)
        val kB = NatBeamCrypto.derivePairSessionKey("ABCD-2345", s2, guestEphPub, hostEphPub)
        assertArrayEquals(kA, kB)

        // Pairwise SAS symmetry & uniqueness
        val sas1 = NatBeamCrypto.computePairwiseSasWords("ABCD-2345", hostPub, otherPub)
        val sas2 = NatBeamCrypto.computePairwiseSasWords("ABCD-2345", otherPub, hostPub)
        assertEquals(sas1, sas2)
        assertEquals(4, sas1.size)

        // NB1 carries room, key, and hostPub; invite URL carries compact #hf= (legacy #h= still parses)
        val keyB64u = NatBeamCrypto.encodeBase64Url(key)
        val nb1 = NatBeamProtocol.encodeDirectSignal("NB1", "v=0\\r\\ns=-\\r\\n", room = "ABCD-2345", key = keyB64u, hostPub = hostPub)
        val decoded = NatBeamProtocol.decodeDirectSignalDetails(nb1)
        assertNotNull(decoded)
        assertEquals("ABCD-2345", decoded?.room)
        assertEquals(keyB64u, decoded?.key)
        assertEquals(hostPub, decoded?.hostPub)
        val expectedFp = NatBeamCrypto.computeHostFingerprintB64u(hostPub)
        val invite = NatBeamProtocol.buildInviteUrl("https://lmehdi.netlify.app", "ABCD-2345", keyB64u, hostPub)
        assertTrue(invite.contains("&hf="))
        val parsedInvite = NatBeamProtocol.parseInviteInput(invite)
        assertNull(parsedInvite?.hostPub)
        assertEquals(expectedFp, parsedInvite?.hostFp)
        val legacyInvite = "https://lmehdi.netlify.app/?room=ABCD-2345#k=\$keyB64u&h=\${java.net.URLEncoder.encode(hostPub, "UTF-8")}"
        val parsedLegacy = NatBeamProtocol.parseInviteInput(legacyInvite)
        assertEquals(hostPub, parsedLegacy?.hostPub)
        assertEquals(expectedFp, parsedLegacy?.hostFp)

        // Deterministic duplicate-peer tie-breaker matches Web protocol exactly
        assertTrue(
            NatBeamProtocol.shouldReplaceDuplicatePeer(
                existingApproved = false, existingIsDirect = false, existingInitiatorId = "ph-bbb", existingOfferId = "o2",
                incomingApproved = false, incomingIsDirect = false, incomingInitiatorId = "pc-aaa", incomingOfferId = "o1"
            )
        )
        assertFalse(
            NatBeamProtocol.shouldReplaceDuplicatePeer(
                existingApproved = false, existingIsDirect = false, existingInitiatorId = "pc-aaa", existingOfferId = "o1",
                incomingApproved = false, incomingIsDirect = false, incomingInitiatorId = "ph-bbb", incomingOfferId = "o2"
            )
        )
        assertFalse(
            NatBeamProtocol.shouldReplaceDuplicatePeer(
                existingApproved = true, existingIsDirect = false, existingInitiatorId = "ph-bbb", existingOfferId = "o9",
                incomingApproved = false, incomingIsDirect = true, incomingInitiatorId = "pc-aaa", incomingOfferId = "o0"
            )
        )
        assertTrue(
            NatBeamProtocol.shouldReplaceDuplicatePeer(
                existingApproved = false, existingIsDirect = false, existingInitiatorId = "pc-aaa", existingOfferId = "o9",
                incomingApproved = false, incomingIsDirect = false, incomingInitiatorId = "pc-aaa", incomingOfferId = "o2"
            )
        )
    }
}
`,
  },
  {
    path: 'app/src/test/java/com/natbeam/app/NatBeamInteropTest.kt',
    category: 'tests',
    summary: 'Cross-platform interop test decrypting real WebCrypto _wt envelopes, AAD binary chunk packets, signed host:approved, and pairwise SAS',
    content: `package com.natbeam.app

import com.natbeam.app.crypto.NatBeamCrypto
import com.natbeam.app.protocol.NatBeamProtocol
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Verifies byte-for-byte wire compatibility against real WebCrypto AES-256-GCM + ECDSA P-256 fixtures
 * generated directly by the browser implementation (src/core/protocol.ts).
 */
class NatBeamInteropTest {
    companion object {
        private const val TEST_KEY_B64U = "DRQbIikwNz5FTFNaYWhvdn2Ei5KZoKeutbzDytHY3-Y"
        private const val HOST_PUB_B64U = "BK4F2aznO7oCOlf_Bui903TYTFsmNPAHSicJ_gjmnsWBl_F_uhuVTtgwRUZuYxHFvoVAx12DsFVCfUm8ONfLQe4"
        private const val GUEST_PUB_B64U = "BAiqogWGPboSNdk1AkrtkXSqg8o7i0QWpn6ccH9g3oaWZmJTp_JevFQjtf5T7eVpf40rPSwzHt1co_ea4gLKKTY"
        private const val HELLO_ENV = "{\\"_wt\\":{\\"iv\\":\\"AQQHCg0QExYZHB8i\\",\\"ct\\":\\"WqF41_4hdMva_4VCQ-NxUv4T4kb9HBsmHxxskNRVVGeNLYL0r3oj9o_1RVYH5B9Oe-BsfAh3S91Crzbb6uhN-ruTwTZKZV5_ETBJkxYt60rI6Z86DrELMcZGF1Frbdmcf8mNxYns06zHjT0juI8lJP4lH2ITvglOc_J6Vyu5SQ4c-xAPVwunjT2igd7meKwRkIYC7c07JH1IHd3riZSxDlnlwkGrtf6cSs2BjZ2hUoA4vXJxlAGFSPfvSWvWaAALhLyK22kVdfObDT0ENPPRI_ylxydSZ6qLR58tUMybIRQ3lcHtH_IaEq5C9MPbmPQaR9ae9aLy2OR5TG6z78IwbMa_mUzfAb6ND2PVk7pSVHQ\\"}}"
        private const val APPROVED_ENV = "{\\"_wt\\":{\\"iv\\":\\"Cw4RFBcaHSAjJiks\\",\\"ct\\":\\"vbFS8P_Ot2_58P9khbhDAhkaEaT_I9r7OsdaU6Erir0D1B6VuZcID9Yfe1wUGS9vKLZY8Wm5ualGeRhNVZvbFvv6uRmrk_kM_m53ANZEpL_btfZ5GKOmxr5a14BFfGo7d7EK_t4ehIvJdS14GvkGx4gBZ7ona22pGkl3MEan8paDLPNsvw6PIL-XVWC0cIgFU1V7GRC159NBXT-DV9OOggD5SD8U4o-1kdulvKDF5mQ5ie_1PvDmhwUt9a0iUQhm-6nA7hJjzH3NUQrnxTrD_ojFhuRhEdu5n8eHJoz8FA2D-6m6jn-LK60WL5BI0f8WXWtT5NP7rr4G3iHLEy3nUXdWENuZjs13geWp-e1Ln22aOhtgicyr4K9Q1eBAsL6Dph1Kb2T8lXT51rKvW9DFDuEOFxeTV1CRrJ8d4hc4xysC1CPM5SuIKVtShdD74-X6MDADi8ejbWpq1N6Ko4G-fELi8Gw3DwWeePV9wy7s4GcsYfvM2nuUsMYp4txN0KTP2VCUzG3JGm8CF8NDvNmjChs\\"}}"
        private const val NOTE_ENV = "{\\"_wt\\":{\\"iv\\":\\"FRgbHiEkJyotMDM2\\",\\"ct\\":\\"QdbHXQT7aR9iiRGUbSHQectcMALzoHl85t-_zJJjW-grGz0qRbknkIiS0e6oEc54i9DAtdpLi42t7fM3JL5Qm2p_gEWMDvil2Yw0RvPSFA7tSA0Kgggvs2lh1oTbFUHSepW8_Tr9ajXFF1IDKqCd3QCMNzLnHFHYCx_0NzNuU5Qm\\"}}"
        private const val OFFER_ENV = "{\\"_wt\\":{\\"iv\\":\\"HyIlKCsuMTQ3Oj1A\\",\\"ct\\":\\"ZC1bgx__bQq_Jrk2os9ZnT7KRdGXfo0Iu2mLMG2aY0RxvqzwrHTYcaJov3QatDc57fmos_28EnzGJsuOq8OgnBEDQta7vvUwSTw82qFJPzasKytdlEECCNIbpbXVdOc32lawBi0O8F4MImneNorr6vwBXl8bHuyWSWXBckGcDVj_m4N161FIX8C_u-GsYtiTxBD5VpI8ozgO3MROdrChy02V4rEHh67UbzUgxrgLuhxyVdJAAsOoO9LnS6pjLtwwkYX4mlIvKA\\"}}"
        private const val DONE_ENV = "{\\"_wt\\":{\\"iv\\":\\"KSwvMjU4Oz5BREdK\\",\\"ct\\":\\"275d1tXDeui_PXTplTsST5mpMMId71wjuIJBVtaVlwS91HHgmvTyAEpdsG4biAIOjUGqEXshKw60lXtm03i4_gry1bpsaRhokeDuXHpuONgC73dMbHFtbUTI0hU4hi3sfxdX__8h802r7rCxBlPfcE-1hYV8C4WAo5LqSon5LcG96TFXeAA\\"}}"
        private const val VERIFIED_ENV = "{\\"_wt\\":{\\"iv\\":\\"MzY5PD9CRUhLTlFU\\",\\"ct\\":\\"r0M4m2v4ftgECmCs_Jleq2QYlK25FXzeAigdewSAoo4YdI1f6Di9rSwOgIlkqJzhQ_5EBUDDVktQ-N-9ajn3cWKxzd19i2q8hhNOMYagfQfLfZPds4m2FAPLbujJeQ\\"}}"
        private const val CHUNK_PACKET_B64U = "DnhmZXItaW50ZXJvcC0xAAAAAlpbXF1eX2BhYmNkZV1ieCGZ-oyRFgLLX-jTQeRNpgN8H6C3LicGky8NCod0n6oKfEgPjin_GbSLizGaIyXw-QHH62FRoEh2vPcYPQ"
    }

    @Test
    fun decryptsAllBrowserControlEnvelopesAndVerifiesSignedHostApproval() {
        val key = NatBeamCrypto.decodeBase64Url(TEST_KEY_B64U)

        val hello = NatBeamCrypto.decryptControlEnvelope(key, HELLO_ENV)
        assertNotNull(hello)
        assertEquals("hello", hello?.optString("kind"))
        assertEquals("Chrome PC", hello?.optString("name"))
        assertEquals("web-inst-001", hello?.optString("instanceId"))
        assertEquals(HOST_PUB_B64U, hello?.optString("pub"))
        assertTrue(hello?.optBoolean("isHost") == true)

        val approved = NatBeamCrypto.decryptControlEnvelope(key, APPROVED_ENV)!!
        assertEquals("host:approved", approved.optString("kind"))
        assertEquals("Chrome PC", approved.optString("name"))
        val payload = NatBeamProtocol.canonicalHostPayload(
            "host:approved",
            approved.optString("room"),
            approved.optString("hostPub"),
            approved.optString("targetInstanceId"),
            approved.optLong("seq"),
            approved.optLong("issuedAt")
        )
        assertTrue(NatBeamCrypto.verifyP256B64u(HOST_PUB_B64U, payload, approved.optString("sig")))
        val forged = NatBeamProtocol.canonicalHostPayload("host:approved", "ABCD-2345", HOST_PUB_B64U, "other", 1L, approved.optLong("issuedAt"))
        assertFalse(NatBeamCrypto.verifyP256B64u(HOST_PUB_B64U, forged, approved.optString("sig")))

        val note = NatBeamCrypto.decryptControlEnvelope(key, NOTE_ENV)
        assertEquals("note", note?.optString("kind"))
        assertEquals("hello from browser", note?.optString("text"))

        val offer = NatBeamCrypto.decryptControlEnvelope(key, OFFER_ENV)
        assertEquals("file:offer", offer?.optString("kind"))
        assertEquals("xfer-interop-1", offer?.optString("id"))
        assertEquals(150_000L, offer?.optLong("size"))
        assertEquals(3L, offer?.optLong("totalChunks"))
        assertEquals(65280, offer?.optInt("chunkSize"))

        val done = NatBeamCrypto.decryptControlEnvelope(key, DONE_ENV)
        assertEquals("file:done", done?.optString("kind"))
        assertEquals("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", done?.optString("sha256"))

        val verified = NatBeamCrypto.decryptControlEnvelope(key, VERIFIED_ENV)
        assertEquals("file:verified", verified?.optString("kind"))
        assertTrue(verified?.optBoolean("verified") == true)
        assertEquals("sha256", verified?.optString("mode"))

        val sas = NatBeamCrypto.computePairwiseSasWords("ABCD-2345", HOST_PUB_B64U, GUEST_PUB_B64U)
        assertEquals(listOf("ridge", "quartz", "sable", "meadow"), sas)
    }

    @Test
    fun unpacksAndDecryptsAadBoundBrowserBinaryChunkPacket() {
        val key = NatBeamCrypto.decodeBase64Url(TEST_KEY_B64U)
        val packet = NatBeamCrypto.decodeBase64Url(CHUNK_PACKET_B64U)
        val unpacked = NatBeamProtocol.unpackChunk(packet)
        assertEquals("xfer-interop-1", unpacked.id)
        assertEquals(2L, unpacked.index)
        val aad = NatBeamProtocol.chunkAadBytes(unpacked.id, unpacked.index)
        val plain = NatBeamCrypto.decryptAesGcm(key, unpacked.iv, unpacked.ct, aad)
        assertEquals("NATBeam cross-platform binary chunk 0123456789!", String(plain, Charsets.UTF_8))

        val tampered = runCatching {
            NatBeamCrypto.decryptAesGcm(key, unpacked.iv, unpacked.ct, NatBeamProtocol.chunkAadBytes(unpacked.id, 99L))
        }
        assertTrue(tampered.isFailure)
    }
}
`,
  },
  {
    path: 'app/src/test/java/com/natbeam/app/NatBeamProtocolV3Test.kt',
    category: 'tests',
    summary: 'Cross-platform Protocol v3 JVM unit tests matching RFC 4231, RFC 5869, and src/core/protocolV3Vectors.json byte-for-byte',
    content: `package com.natbeam.app

import com.natbeam.app.crypto.NatBeamProtocolV3
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NatBeamProtocolV3Test {
    private fun hex(s: String): ByteArray =
        ByteArray(s.length / 2) { i -> s.substring(i * 2, i * 2 + 2).toInt(16).toByte() }

    private fun toHex(b: ByteArray): String = b.joinToString("") { "%02x".format(it) }

    private fun makePoint(fill: Int): ByteArray = ByteArray(65).apply {
        this[0] = 0x04
        for (i in 1 until 65) this[i] = fill.toByte()
    }

    @Test
    fun sasWordlistHas256UniqueEntries() {
        assertEquals(256, NatBeamProtocolV3.SAS_WORDS_256.size)
        assertEquals(256, NatBeamProtocolV3.SAS_WORDS_256.toSet().size)
    }

    @Test
    fun matchesRfc4231AndRfc5869Vectors() {
        val mac = NatBeamProtocolV3.hmacSha256(
            "Jefe".toByteArray(Charsets.UTF_8),
            "what do ya want for nothing?".toByteArray(Charsets.UTF_8)
        )
        assertEquals("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843", toHex(mac))

        val okm1 = NatBeamProtocolV3.hkdfSha256(
            ByteArray(22) { 0x0b },
            hex("000102030405060708090a0b0c"),
            hex("f0f1f2f3f4f5f6f7f8f9"),
            42
        )
        assertEquals(
            "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865",
            toHex(okm1)
        )

        val okm3 = NatBeamProtocolV3.hkdfSha256(ByteArray(22) { 0x0b }, ByteArray(0), ByteArray(0), 42)
        assertEquals(
            "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8",
            toHex(okm3)
        )
    }

    @Test
    fun matchesSharedProtocolV3GoldenVectorsByteForByte() {
        val iNonce = hex("1111111111111111111111111111111111111111111111111111111111111111")
        val rNonce = hex("2222222222222222222222222222222222222222222222222222222222222222")
        val sharedX = hex("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
        val roomKey = hex("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")

        val sid = NatBeamProtocolV3.computeSessionId("ABCD-2345", iNonce, rNonce)
        assertEquals("539fd896530101a474e23da24a54e6df", toHex(sid))

        val input = NatBeamProtocolV3.TranscriptInput(
            roomCode = "ABCD-2345",
            sessionId = sid,
            transport = "webrtc",
            initiatorInstanceId = "inst-alpha",
            responderInstanceId = "inst-beta",
            initiatorIdPub = makePoint(1),
            responderIdPub = makePoint(2),
            initiatorEcdhPub = makePoint(3),
            responderEcdhPub = makePoint(4),
            initiatorNonce = iNonce,
            responderNonce = rNonce,
            initiatorIsHost = false,
            responderIsHost = true,
            hasRoomKey = true
        )
        val tHash = NatBeamProtocolV3.computeTranscriptHash(input)
        assertEquals("a01da1e07575b5ba833a1e83cd4855376d430e3815c8b36e87e77d6ece044599", toHex(tHash))
        assertEquals(
            "000000134e41544265616d2d76332d7369672d696e697400000020a01da1e07575b5ba833a1e83cd4855376d430e3815c8b36e87e77d6ece044599",
            toHex(NatBeamProtocolV3.buildSignaturePayload(NatBeamProtocolV3.Role.INITIATOR, tHash))
        )
        assertEquals(
            "000000134e41544265616d2d76332d7369672d7265737000000020a01da1e07575b5ba833a1e83cd4855376d430e3815c8b36e87e77d6ece044599",
            toHex(NatBeamProtocolV3.buildSignaturePayload(NatBeamProtocolV3.Role.RESPONDER, tHash))
        )

        val sch = NatBeamProtocolV3.deriveSessionKeySchedule(sharedX, tHash, roomKey)
        assertEquals("12a22a57ffd567a5d4332dd000ae2bf445e963da3d1ddcf8029f360c4d450ecf", toHex(sch.i2rCtrlKey))
        assertEquals("9fbfb2a1c2307c699d071aca81f2e8a2befa80f74f8c87bdf04430318a966c54", toHex(sch.r2iCtrlKey))
        assertEquals("26ad7d375dc044b5ef3455e20ed9a046cf9773763bee32d6231abd3adc103695", toHex(sch.i2rDataKey))
        assertEquals("99c3b191bf6ca429ad374ae0b0be497221e319b05ea44e3a7b8fb1db570fc1df", toHex(sch.r2iDataKey))
        assertEquals("7cd9a4e3", toHex(sch.i2rCtrlIvSalt))
        assertEquals("68722142", toHex(sch.r2iCtrlIvSalt))
        assertEquals("5b9410d7", toHex(sch.i2rDataIvSalt))
        assertEquals("9704895c", toHex(sch.r2iDataIvSalt))

        assertEquals(
            "fbc9e8700e5aae6f62b8e6b5b326f77e81afd69140b33aef401d0a9e5d2d7767",
            toHex(NatBeamProtocolV3.computeKeyConfirmMac(NatBeamProtocolV3.Role.INITIATOR, sch.confirmInitKey, tHash))
        )
        assertEquals(
            "03e4cf3c71ca173b91643dfd01986017bc8e99503f1fc5e8da65aad848f73a51",
            toHex(NatBeamProtocolV3.computeKeyConfirmMac(NatBeamProtocolV3.Role.RESPONDER, sch.confirmRespKey, tHash))
        )

        val sas = NatBeamProtocolV3.deriveSasV3(sch.sasSecret, tHash)
        assertEquals(listOf("coast", "circle", "cart", "cape", "deck", "brook"), sas.words)
        assertEquals("4890", sas.code)

        assertEquals("5b9410d70000000000000007", toHex(NatBeamProtocolV3.buildDirectionalIv(sch.i2rDataIvSalt, 7L)))
        assertEquals(
            "000000086e62332d6374726c000000010300000010539fd896530101a474e23da24a54e6df0000000101000000080000000000000003",
            toHex(NatBeamProtocolV3.buildCtrlAad(sid, NatBeamProtocolV3.DIR_I2R, 3L))
        )
        assertEquals(
            "000000086e62332d64617461000000010300000010539fd896530101a474e23da24a54e6df00000001020000000800000000000000090000000774782d64656d6f0000000400000004",
            toHex(NatBeamProtocolV3.buildDataAad(sid, NatBeamProtocolV3.DIR_R2I, 9L, "tx-demo", 4))
        )

        // Mutating transport must change transcript hash
        val altered = NatBeamProtocolV3.computeTranscriptHash(input.copy(transport = "lan_tcp"))
        assertNotEquals(toHex(tHash), toHex(altered))
    }

    @Test
    fun replayWindowAndChunkFramingWork() {
        val rw = NatBeamProtocolV3.ReplayWindow()
        assertTrue(rw.canAccept(0L))
        assertTrue(rw.markAccepted(0L))
        assertFalse(rw.canAccept(0L))
        assertTrue(rw.markAccepted(10L))
        assertTrue(rw.markAccepted(5L))
        assertFalse(rw.markAccepted(5L))
        assertTrue(rw.markAccepted(300L))
        assertFalse(rw.canAccept(10L))

        val ct = ByteArray(24) { it.toByte() }
        val packed = NatBeamProtocolV3.packBinaryChunkV3("xfer-v3", 12, 42L, ct)
        val unpacked = NatBeamProtocolV3.unpackBinaryChunkV3(packed)
        assertEquals("xfer-v3", unpacked.id)
        assertEquals(12, unpacked.idx)
        assertEquals(42L, unpacked.seq)
        assertArrayEquals(ct, unpacked.ct)
        assertEquals(NatBeamProtocolV3.Role.INITIATOR, NatBeamProtocolV3.compareRoleOrder("inst-a", "inst-b"))
        assertEquals(NatBeamProtocolV3.Role.RESPONDER, NatBeamProtocolV3.compareRoleOrder("inst-b", "inst-a"))
    }
}
`,
  },
];
