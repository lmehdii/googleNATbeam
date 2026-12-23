package com.natbeam.app.ui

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
