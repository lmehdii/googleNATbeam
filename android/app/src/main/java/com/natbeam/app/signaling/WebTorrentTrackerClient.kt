package com.natbeam.app.signaling

import com.natbeam.app.protocol.NatBeamProtocol
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class WebTorrentTrackerClient(
    private val httpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()
) {
    companion object {
        const val FEED_URL =
            "https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_all_ws.txt"
    }

    suspend fun fetchLiveTrackers(): List<String> = withContext(Dispatchers.IO) {
        runCatching {
            val request = Request.Builder().url(FEED_URL).header("Cache-Control", "no-store").build()
            httpClient.newCall(request).execute().use { res ->
                if (!res.isSuccessful) emptyList()
                else res.body?.string().orEmpty()
                    .lineSequence()
                    .mapNotNull { NatBeamProtocol.canonicalizeWss(it) }
                    .distinct()
                    .toList()
            }
        }.getOrDefault(emptyList())
    }

    fun connect(
        url: String,
        onOpen: (WebSocket, Long) -> Unit,
        onMessage: (WebSocket, JSONObject) -> Unit,
        onState: (String) -> Unit
    ): WebSocket {
        val started = System.currentTimeMillis()
        onState("connecting")
        val request = Request.Builder().url(url).build()
        return httpClient.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                val rtt = (System.currentTimeMillis() - started).coerceAtLeast(1L)
                onState("connected")
                onOpen(webSocket, rtt)
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                runCatching { JSONObject(text) }.onSuccess { onMessage(webSocket, it) }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                onState("error")
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                onState("closed")
            }
        })
    }

    fun buildOffersAnnounce(
        infoHashBinary: String,
        peerId: String,
        offers: List<Pair<String, String>>
    ): String {
        val arr = JSONArray()
        offers.forEach { (offerId, sdp) ->
            arr.put(
                JSONObject()
                    .put("offer_id", offerId)
                    .put("offer", JSONObject().put("type", "offer").put("sdp", sdp))
            )
        }
        return JSONObject()
            .put("action", "announce")
            .put("info_hash", infoHashBinary)
            .put("peer_id", peerId)
            .put("numwant", 5)
            .put("uploaded", 0)
            .put("downloaded", 0)
            .put("left", 1)
            .put("offers", arr)
            .toString()
    }

    fun buildAnswerAnnounce(
        infoHashBinary: String,
        peerId: String,
        toPeerId: String,
        offerId: String,
        answerSdp: String
    ): String = JSONObject()
        .put("action", "announce")
        .put("info_hash", infoHashBinary)
        .put("peer_id", peerId)
        .put("to_peer_id", toPeerId)
        .put("offer_id", offerId)
        .put("numwant", 0)
        .put("answer", JSONObject().put("type", "answer").put("sdp", answerSdp))
        .toString()
}
