package io.xora.app;

import android.app.PictureInPictureParams;
import android.content.Context;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Rational;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.coordinatorlayout.widget.CoordinatorLayout;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import org.videolan.libvlc.LibVLC;
import org.videolan.libvlc.Media;
import org.videolan.libvlc.MediaPlayer;
import org.videolan.libvlc.util.VLCVideoLayout;

import java.io.IOException;
import java.io.InterruptedIOException;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.util.ArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import okhttp3.Credentials;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

@CapacitorPlugin(name = "XoraVlc")
public class XoraVlcPlugin extends Plugin {
    private enum PlayerMode {
        PINNED, THEATER, FULLSCREEN, TABLET
    }

    private enum PlaybackState {
        IDLE,
        OFFLINE,
        CONNECTING,
        BUFFERING,
        PLAYING,
        ERR_REGION,
        ERR_CHANNEL_DOWN,
        ERR_TIMEOUT,
        ERR_UNKNOWN
    }

    private static volatile XoraVlcPlugin activeInstance;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ArrayList<String> streamUrls = new ArrayList<>();
    private final ArrayList<JSONObject> streamHeaders = new ArrayList<>();
    private final ArrayList<String> streamTransports = new ArrayList<>();
    private final ArrayList<String> upstreamStreamUrls = new ArrayList<>();
    private LocalHlsProxy localHlsProxy;
    private int directCandidateCount = 0;
    private String lastReportedTransport = "";
    private final ExecutorService probeExecutor = Executors.newSingleThreadExecutor();

    private FrameLayout rootContainer;
    private FrameLayout playerOverlay;
    private FrameLayout videoFrame;
    private VLCVideoLayout videoLayout;
    private LinearLayout controls;
    private LinearLayout topBar;
    private LinearLayout statusCard;
    private TextView statusIcon;
    private TextView statusText;
    private TextView offlineBanner;
    private TextView bufferProgressText;
    private TextView bufferHealthBanner;
    private ProgressBar bufferProgressBar;
    private TextView channelTitleText;
    private TextView liveBadge;
    private TextView streamInfoBadge;
    private TextView playButton;
    private TextView muteButton;
    private TextView fullscreenButton;
    private TextView pipButton;
    private TextView closeButton;
    private Button retryButton;
    private View topScrim;
    private View bottomScrim;
    private View.OnLayoutChangeListener rootLayoutListener;

    private WebView webView;
    private ViewGroup webViewParent;
    private ViewGroup.LayoutParams originalWebViewParams;
    private int originalWebViewVisibility = View.VISIBLE;
    private int originalSystemUiVisibility = -1;

    private LibVLC libVLC;
    private MediaPlayer mediaPlayer;
    private AudioManager audioManager;
    private AudioFocusRequest audioFocusRequest;
    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;
    private OkHttpClient probeClient;
    private boolean audioFocusHeld;
    private boolean resumeAfterFocusGain;
    private boolean playingBeforeAppPause;
    private boolean startupBufferActive;
    private boolean directPlaybackOnly;
    private boolean bufferHealthKnown;
    private boolean bufferHealthy = true;

    private int currentStreamIndex;
    private int autoRetryCount;
    private boolean userPaused;
    private boolean isMuted;
    private boolean decoderFallbackAttempted;
    private boolean bufferingStallRestarted;
    private boolean resumeWhenOnline;
    private boolean networkUsable;
    private boolean pipRequested;
    private boolean pipMode;
    private boolean controlsVisible = true;
    private boolean userCloseRequested;
    private String currentChannelId = "";
    private String currentChannelTitle = "Live TV";
    private PlaybackState playbackState = PlaybackState.IDLE;
    private long playerGeneration;
    private long playbackAttemptGeneration;
    private long bufferingStartedAt;
    private Runnable streamStartupTimeout;
    private Runnable bufferingWatchdog;
    private Runnable bufferingIndicatorDelay;
    private Runnable stablePlaybackReset;
    private Runnable retryRunnable;
    private Runnable controlsAutoHide;
    private PlayerMode mode = PlayerMode.PINNED;
    private boolean hasPinnedBounds;
    private boolean debugMode;
    private int pinnedLeft, pinnedTop, pinnedWidth, pinnedHeight;
    private View.OnScrollChangeListener nativeWebScrollListener;

    private final AudioManager.OnAudioFocusChangeListener audioFocusListener = change -> {
        mainHandler.post(() -> handleAudioFocusChange(change));
    };

    @Override
    public void load() {
        super.load();
        activeInstance = this;
        registerNetworkCallback();
        refreshNetworkState();
        probeClient = buildProbeClient();
    }

    private void registerNetworkCallback() {
        connectivityManager = (ConnectivityManager) getContext()
            .getSystemService(Context.CONNECTIVITY_SERVICE);
        if (connectivityManager == null) return;

        networkCallback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) {
                mainHandler.post(() -> refreshNetworkState());
            }

            @Override
            public void onCapabilitiesChanged(Network network, NetworkCapabilities capabilities) {
                boolean internetAvailable = hasUsableInternet(capabilities);
                mainHandler.post(() -> setNetworkUsable(internetAvailable));
            }

            @Override
            public void onLost(Network network) {
                mainHandler.post(() -> refreshNetworkState());
            }
        };

        try {
            connectivityManager.registerDefaultNetworkCallback(networkCallback);
        } catch (RuntimeException ignored) {
            networkCallback = null;
        }
    }

    private void refreshNetworkState() {
        boolean usable = false;
        if (connectivityManager != null) {
            try {
                Network active = connectivityManager.getActiveNetwork();
                NetworkCapabilities capabilities = active == null
                    ? null
                    : connectivityManager.getNetworkCapabilities(active);
                usable = hasUsableInternet(capabilities);
            } catch (SecurityException ignored) {
                usable = false;
            }
        }
        setNetworkUsable(usable);
    }

    /**
     * NET_CAPABILITY_VALIDATED is a useful positive signal, but it is not safe as a
     * hard requirement for playback. Some Android 8.x/OEM network stacks omit it while
     * ordinary app traffic still works. INTERNET means the network can carry app traffic;
     * actual stream reachability is then determined by LibVLC and the stream probe.
     */
    private boolean hasUsableInternet(NetworkCapabilities capabilities) {
        return capabilities != null
            && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }

    private boolean isNetworkUsable() {
        return networkUsable;
    }

    private void setNetworkUsable(boolean usable) {
        boolean changed = networkUsable != usable;
        networkUsable = usable;
        if (!changed || streamUrls.isEmpty()) return;

        if (!usable) {
            clearRetry();
            clearBufferingWatchdog();
            resumeWhenOnline = !userPaused;
            if (mediaPlayer != null && mediaPlayer.isPlaying()) mediaPlayer.pause();
            setState(PlaybackState.OFFLINE);
            return;
        }

        if (playbackState == PlaybackState.OFFLINE && resumeWhenOnline && !userPaused) {
            resumeWhenOnline = false;
            autoRetryCount = 0;
            try {
                refreshLocalPlaybackSessions();
                startCurrentStream(true);
            } catch (IOException error) {
                setState(PlaybackState.ERR_UNKNOWN);
            }
        }
    }

    private OkHttpClient buildProbeClient() {
        OkHttpClient.Builder builder = new OkHttpClient.Builder()
            .connectTimeout(4, TimeUnit.SECONDS)
            .readTimeout(4, TimeUnit.SECONDS)
            .writeTimeout(4, TimeUnit.SECONDS)
            .callTimeout(4, TimeUnit.SECONDS);

        // The stream URL is already XoraTV's /api/tv/stream reverse-proxy URL.
        // Optional HTTP transport-proxy settings can be supplied in Android manifest
        // metadata without placing proxy credentials in JavaScript or the repository.
        try {
            ApplicationInfo info = getContext().getPackageManager().getApplicationInfo(
                getContext().getPackageName(),
                PackageManager.GET_META_DATA
            );
            Bundle metadata = info.metaData;
            if (metadata != null) {
                String host = metadata.getString("io.xora.app.HTTP_PROXY_HOST");
                int port = metadata.getInt("io.xora.app.HTTP_PROXY_PORT", 0);
                String username = metadata.getString("io.xora.app.HTTP_PROXY_USERNAME");
                String password = metadata.getString("io.xora.app.HTTP_PROXY_PASSWORD");
                if (host != null && !host.trim().isEmpty() && port > 0) {
                    builder.proxy(new Proxy(
                        Proxy.Type.HTTP,
                        new InetSocketAddress(host.trim(), port)
                    ));
                    builder.proxyAuthenticator((route, response) -> {
                        if (username == null || username.isEmpty()) return null;
                        if (response.request().header("Proxy-Authorization") != null) return null;
                        return response.request().newBuilder()
                            .header("Proxy-Authorization", Credentials.basic(
                                username,
                                password == null ? "" : password
                            ))
                            .build();
                    });
                }
            }
        } catch (Exception ignored) {
            // The Android system/default proxy is retained when no explicit proxy is configured.
        }
        return builder.build();
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        if (mediaPlayer != null && mediaPlayer.isPlaying()
            && !pipRequested && !isActivityInPipMode()) {
            playingBeforeAppPause = true;
            playbackAttemptGeneration++;
            clearStartupTimeout();
            clearBufferingWatchdog();
            clearRetry();
            // Stop the media connection while the app is backgrounded. The
            // same MediaPlayer and attached surface are reused on resume.
            mediaPlayer.stop();
        }
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        refreshNetworkState();
        if (pipRequested && !isActivityInPipMode()) {
            pipRequested = false;
            pipMode = false;
            restoreWebViewForNormalMode();
            applyModeLayout();
        }
        if (mediaPlayer != null && playingBeforeAppPause && !userPaused
            && isNetworkUsable() && !isActivityInPipMode()) {
            requestAudioFocus();
            try {
                refreshLocalPlaybackSessions();
                startCurrentStream(true);
            } catch (IOException error) {
                setState(PlaybackState.ERR_UNKNOWN);
            }
        }
        playingBeforeAppPause = false;
        updateControlLabels();
    }

    private void applyVideoScaleForCurrentOrientation() {
        if (mediaPlayer == null) return;
        boolean portrait = getContext().getResources().getConfiguration().orientation
            == Configuration.ORIENTATION_PORTRAIT;
        MediaPlayer.ScaleType scaleType = directPlaybackOnly && portrait
            ? MediaPlayer.ScaleType.SURFACE_FIT_SCREEN
            : MediaPlayer.ScaleType.SURFACE_BEST_FIT;
        mediaPlayer.setVideoScale(scaleType);
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration newConfig) {
        super.handleOnConfigurationChanged(newConfig);
        if (playerOverlay != null) {
            if (mode == PlayerMode.TABLET && newConfig.smallestScreenWidthDp < 600) {
                mode = PlayerMode.PINNED;
            }
            mainHandler.post(() -> {
                applyVideoScaleForCurrentOrientation();
                applyModeLayout();
            });
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (connectivityManager != null && networkCallback != null) {
            try {
                connectivityManager.unregisterNetworkCallback(networkCallback);
            } catch (Exception ignored) {
                // It may already have been unregistered by the operating system.
            }
        }
        networkCallback = null;
        closePlayerInternal(false);
        if (activeInstance == this) activeInstance = null;
        mainHandler.removeCallbacksAndMessages(null);
        probeExecutor.shutdownNow();
        super.handleOnDestroy();
    }

    public static void dispatchPictureInPictureModeChanged(boolean inPictureInPictureMode) {
        XoraVlcPlugin plugin = activeInstance;
        if (plugin == null) return;
        plugin.mainHandler.post(() -> plugin.onPictureInPictureModeChanged(inPictureInPictureMode));
    }

    private void onPictureInPictureModeChanged(boolean inPictureInPictureMode) {
        pipMode = inPictureInPictureMode;
        if (inPictureInPictureMode) {
            pipRequested = true;
        } else if (pipRequested) {
            pipRequested = false;
            restoreWebViewForNormalMode();
        }
        applyModeLayout();
        emitPlaybackState(
            mediaPlayer != null && mediaPlayer.isPlaying(),
            playbackState == PlaybackState.CONNECTING || playbackState == PlaybackState.BUFFERING,
            isErrorState(playbackState),
            false
        );
    }

    private OkHttpClient buildLocalProxyClient() {
        OkHttpClient.Builder builder = probeClient != null
            ? probeClient.newBuilder()
            : new OkHttpClient.Builder();
        return builder
            .connectTimeout(12, TimeUnit.SECONDS)
            .readTimeout(45, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .callTimeout(0, TimeUnit.MILLISECONDS)
            .retryOnConnectionFailure(true)
            .build();
    }

    private void addStreamCandidate(String upstreamUrl, JSONObject headers, String transport) throws IOException {
        if (!isHttpUrl(upstreamUrl) || upstreamStreamUrls.contains(upstreamUrl)) return;
        if (localHlsProxy == null) localHlsProxy = LocalHlsProxy.start(buildLocalProxyClient(), getContext().getCacheDir());
        String localUrl = localHlsProxy.createSession(upstreamUrl, headers);
        upstreamStreamUrls.add(upstreamUrl);
        streamUrls.add(localUrl);
        // Keep the resolver headers beside the upstream URL so sessions can be renewed on resume.
        streamHeaders.add(headers == null ? new JSONObject() : headers);
        streamTransports.add(transport);
    }

    private void refreshLocalPlaybackSessions() throws IOException {
        if (directPlaybackOnly) return;
        if (upstreamStreamUrls.isEmpty()) throw new IOException("No upstream playback candidates are available.");
        if (localHlsProxy == null) localHlsProxy = LocalHlsProxy.start(buildLocalProxyClient(), getContext().getCacheDir());
        localHlsProxy.clearSessions();
        for (int i = 0; i < upstreamStreamUrls.size(); i++) {
            JSONObject headers = i < streamHeaders.size() ? streamHeaders.get(i) : null;
            streamUrls.set(i, localHlsProxy.createSession(upstreamStreamUrls.get(i), headers));
        }
    }

    private void configureStreamCandidates(PluginCall call, String url, String fallbackUrl1, String fallbackUrl2) throws IOException {
        streamUrls.clear();
        streamHeaders.clear();
        streamTransports.clear();
        upstreamStreamUrls.clear();
        directCandidateCount = 0;
        lastReportedTransport = "";
        if (localHlsProxy != null) localHlsProxy.clearSessions();

        directPlaybackOnly = call.getBoolean("directOnly", false);
        if (directPlaybackOnly) {
            JSONArray directCandidates = call.getArray("candidates");
            if (directCandidates != null && directCandidates.length() > 0) {
                for (int i = 0; i < directCandidates.length(); i++) {
                    JSONObject candidate = directCandidates.optJSONObject(i);
                    if (candidate == null) continue;
                    String candidateUrl = candidate.optString("url", "");
                    if (!isDirectStreamUrl(candidateUrl) || streamUrls.contains(candidateUrl)) continue;
                    streamUrls.add(candidateUrl);
                    upstreamStreamUrls.add(candidateUrl);
                    JSONObject candidateHeaders = candidate.optJSONObject("headers");
                    streamHeaders.add(candidateHeaders == null ? new JSONObject() : candidateHeaders);
                    streamTransports.add("direct");
                }
            }
            // Keep the channel catalogue URL as the final same-channel fallback.
            // Direct-only mode never creates a local or Render proxy candidate.
            if (isDirectStreamUrl(url) && !streamUrls.contains(url)) {
                streamUrls.add(url);
                upstreamStreamUrls.add(url);
                streamHeaders.add(call.getObject("headers") == null ? new JSONObject() : call.getObject("headers"));
                streamTransports.add("direct");
            }
            if (streamUrls.isEmpty()) throw new IOException("No direct provider URLs are available for this channel.");
            directCandidateCount = streamUrls.size();
            return;
        }

        JSONArray candidates = call.getArray("candidates");
        if (candidates != null && candidates.length() > 0) {
            for (int i = 0; i < candidates.length(); i++) {
                JSONObject candidate = candidates.optJSONObject(i);
                if (candidate == null) continue;
                addStreamCandidate(candidate.optString("url", ""), candidate.optJSONObject("headers"), "local");
            }
            directCandidateCount = streamUrls.size();
        } else {
            addStreamCandidate(url, call.getObject("headers"), "proxy");
        }

        String proxyFallbackUrl = call.getString("proxyFallbackUrl");
        if (isSecureUrl(proxyFallbackUrl)) addStreamCandidate(proxyFallbackUrl, null, "proxy");
        if (isSecureUrl(fallbackUrl1)) addStreamCandidate(fallbackUrl1, null, "proxy");
        if (isSecureUrl(fallbackUrl2)) addStreamCandidate(fallbackUrl2, null, "proxy");
        if (streamUrls.isEmpty()) addStreamCandidate(url, null, "proxy");
        if (streamUrls.isEmpty()) throw new IOException("Could not create a local playback session.");
    }

    @PluginMethod
    public void open(PluginCall call) {
        String url = call.getString("url");
        String fallbackUrl1 = call.getString("fallbackUrl1");
        String fallbackUrl2 = call.getString("fallbackUrl2");
        String requestedTitle = call.getString("title", "Live TV");
        String requestedChannelId = call.getString("channelId");

        boolean directOnlyRequest = call.getBoolean("directOnly", false);
        debugMode = call.getBoolean("debug", false);
        if (directOnlyRequest ? !isDirectStreamUrl(url) : !isSecureUrl(url)) {
            call.reject(directOnlyRequest ? "A valid supported network stream URL is required." : "A secure stream URL is required.");
            return;
        }

        getActivity().runOnUiThread(() -> {
            try {
                // Preserve the viewer's audio preference when the native player
                // is reopened for another channel or its surface is recreated.
                boolean mutePreference = isMuted;
                closePlayerInternal(false);
                isMuted = mutePreference;
                configureStreamCandidates(call, url, fallbackUrl1, fallbackUrl2);

                currentChannelId = requestedChannelId == null
                    ? channelIdFromUrl(url)
                    : requestedChannelId;
                currentChannelTitle = requestedTitle == null || requestedTitle.trim().isEmpty()
                    ? "Live TV"
                    : requestedTitle.trim();
                if (channelTitleText != null) channelTitleText.setText(currentChannelTitle);
                currentStreamIndex = 0;
                autoRetryCount = 0;
                userPaused = false;
                // Keep the current mute preference while switching channels.
                decoderFallbackAttempted = false;
                bufferingStallRestarted = false;
                playingBeforeAppPause = false;
                resumeWhenOnline = true;
                pipRequested = false;
                pipMode = false;

                createNativePlayerViews();
                refreshNetworkState();
                if (isNetworkUsable()) {
                    startCurrentStream(true);
                } else {
                    setState(PlaybackState.OFFLINE);
                }
                call.resolve();
            } catch (Exception error) {
                closePlayerInternal(false);
                call.reject("Could not start this channel.", error);
            }
        });
    }

    @PluginMethod
    public void lockLandscape(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            getActivity().setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
            call.resolve();
        });
    }

    @PluginMethod
    public void unlockOrientation(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            getActivity().setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
            call.resolve();
        });
    }

    @PluginMethod
    public void switchChannel(PluginCall call) {
        String url = call.getString("url");
        String fallbackUrl1 = call.getString("fallbackUrl1");
        String fallbackUrl2 = call.getString("fallbackUrl2");
        String requestedTitle = call.getString("title", "Live TV");
        String requestedChannelId = call.getString("channelId");

        boolean directOnlyRequest = call.getBoolean("directOnly", false);
        debugMode = call.getBoolean("debug", false);
        if (directOnlyRequest ? !isDirectStreamUrl(url) : !isSecureUrl(url)) {
            call.reject(directOnlyRequest ? "A valid supported network stream URL is required." : "A secure stream URL is required.");
            return;
        }

        getActivity().runOnUiThread(() -> {
            try {
                if (videoLayout == null || mediaPlayer == null) {
                    call.reject("The native player is not ready to switch channels.");
                    return;
                }
                clearStartupTimeout();
                clearBufferingWatchdog();
                clearRetry();
                configureStreamCandidates(call, url, fallbackUrl1, fallbackUrl2);
                currentChannelId = requestedChannelId == null ? channelIdFromUrl(url) : requestedChannelId;
                currentChannelTitle = requestedTitle == null || requestedTitle.trim().isEmpty()
                    ? "Live TV"
                    : requestedTitle.trim();
                if (channelTitleText != null) channelTitleText.setText(currentChannelTitle);
                currentStreamIndex = 0;
                autoRetryCount = 0;
                userPaused = false;
                // Preserve mute state when changing the active channel.
                decoderFallbackAttempted = false;
                bufferingStallRestarted = false;
                playingBeforeAppPause = false;
                resumeWhenOnline = true;
                if (isNetworkUsable()) {
                    startCurrentStream(true);
                } else {
                    setState(PlaybackState.OFFLINE);
                }
                call.resolve();
            } catch (Exception error) {
                call.reject("Could not switch the live channel.", error);
            }
        });
    }

    @PluginMethod
    public void updateBounds(PluginCall call) {
        final float x = call.getFloat("x", 0f);
        final float y = call.getFloat("y", 0f);
        final float width = call.getFloat("width", 0f);
        final float height = call.getFloat("height", 0f);
        final boolean visible = call.getBoolean("visible", width > 0f && height > 0f);
        getActivity().runOnUiThread(() -> {
            boolean wasVisible = hasPinnedBounds;
            int oldLeft = pinnedLeft;
            int oldTop = pinnedTop;
            int oldWidth = pinnedWidth;
            int oldHeight = pinnedHeight;
            hasPinnedBounds = visible && width > 0f && height > 0f
                && webView != null && rootContainer != null;
            if (hasPinnedBounds) {
                float density = getContext().getResources().getDisplayMetrics().density;
                float pixelScale = call.getFloat("devicePixelRatio", density);
                if (pixelScale <= 0f) pixelScale = density;
                int[] webLocation = new int[2];
                int[] rootLocation = new int[2];
                webView.getLocationOnScreen(webLocation);
                rootContainer.getLocationOnScreen(rootLocation);
                pinnedLeft = webLocation[0] - rootLocation[0] + Math.round(x * pixelScale);
                pinnedTop = webLocation[1] - rootLocation[1] + Math.round(y * pixelScale);
                pinnedWidth = Math.max(1, Math.round(width * pixelScale));
                pinnedHeight = Math.max(1, Math.round(height * pixelScale));
            }
            boolean changed = wasVisible != hasPinnedBounds
                || oldLeft != pinnedLeft || oldTop != pinnedTop
                || oldWidth != pinnedWidth || oldHeight != pinnedHeight;
            if (changed && playerOverlay != null && mode == PlayerMode.PINNED) applyModeLayout();
            call.resolve();
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            closePlayerInternal(false);
            call.resolve();
        });
    }

    @PluginMethod
    public void togglePlayback(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            togglePlaybackInternal();
            call.resolve();
        });
    }

    @PluginMethod
    public void toggleMute(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            toggleMuteInternal();
            call.resolve();
        });
    }

    @PluginMethod
    public void cycleMode(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            toggleFullscreenInternal();
            call.resolve();
        });
    }

    @PluginMethod
    public void retry(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            retryCurrentStream();
            call.resolve();
        });
    }

    @PluginMethod
    public void enterPictureInPicture(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            boolean entered = enterPictureInPictureInternal();
            if (entered) call.resolve();
            else call.reject("Picture-in-picture is not available on this device.");
        });
    }

    private String channelIdFromUrl(String value) {
        try {
            String id = Uri.parse(value).getQueryParameter("channel");
            return id == null ? "" : id;
        } catch (Exception ignored) {
            return "";
        }
    }

    private boolean isSecureUrl(String url) {
        if (url == null || url.trim().isEmpty()) return false;
        Uri uri = Uri.parse(url);
        return "https".equalsIgnoreCase(uri.getScheme());
    }

    private boolean isHttpUrl(String url) {
        if (url == null || url.trim().isEmpty()) return false;
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme();
        return uri.getHost() != null
            && ("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme));
    }

    /**
     * Direct LibVLC streams may use supported network protocols beyond HTTP(S).
     * Keep this allow-list explicit: local files and executable/non-network schemes
     * must never be accepted from the channel catalogue.
     */
    private boolean isDirectStreamUrl(String url) {
        if (url == null || url.trim().isEmpty()) return false;
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme();
        if (scheme == null) return false;
        switch (scheme.toLowerCase(java.util.Locale.ROOT)) {
            case "http":
            case "https":
            case "rtsp":
            case "rtmp":
            case "rtp":
            case "srt":
            case "mms":
            case "mmsh":
            case "ftp":
                return uri.getHost() != null && !uri.getHost().isEmpty();
            case "udp":
                // VLC also supports listener-style udp://@:port URLs.
                return (uri.getHost() != null && !uri.getHost().isEmpty()) || uri.getPort() > 0;
            default:
                return false;
        }
    }

    private boolean isLocalProxyUrl(String url) {
        if (url == null) return false;
        Uri uri = Uri.parse(url);
        return "http".equalsIgnoreCase(uri.getScheme())
            && "127.0.0.1".equals(uri.getHost());
    }

    // Keep decoder preferences isolated to the channel that needs software decoding.
    private boolean prefersSoftwareDecoder(String streamUrl) {
        if (streamUrl == null) return false;
        String channel = Uri.parse(streamUrl).getQueryParameter("channel");
        return "tna-wrestling-pluto".equals(channel)
            || "wrestling-legends-tv".equals(channel);
    }

    private void createNativePlayerViews() {
        rootContainer = getActivity().findViewById(android.R.id.content);
        if (rootContainer == null) {
            throw new IllegalStateException("The Android player container is unavailable.");
        }

        webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null || !(webView.getParent() instanceof ViewGroup)) {
            throw new IllegalStateException("The XoraTV WebView is unavailable.");
        }

        webViewParent = (ViewGroup) webView.getParent();
        originalWebViewParams = copyLayoutParams(webView.getLayoutParams());
        originalWebViewVisibility = webView.getVisibility();

        if (getContext().getResources().getConfiguration().smallestScreenWidthDp >= 600) {
            mode = PlayerMode.TABLET;
        } else {
            mode = PlayerMode.PINNED;
        }

        playerOverlay = new FrameLayout(getContext());
        playerOverlay.setBackgroundColor(Color.TRANSPARENT);
        playerOverlay.setElevation(dp(28));
        playerOverlay.setVisibility(View.INVISIBLE);

        // Keep the native LibVLC surface flush with the in-flow DOM video stage.
        // Do not round or clip the native surface: XoraTV players are edge-to-edge.
        videoFrame = new FrameLayout(getContext());
        GradientDrawable videoBackground = new GradientDrawable();
        videoBackground.setColor(Color.BLACK);
        videoFrame.setBackground(videoBackground);
        videoFrame.setClipToOutline(false);
        videoFrame.setClickable(true);
        videoFrame.setOnLongClickListener(view -> {
            if (streamInfoBadge != null) {
                boolean show = streamInfoBadge.getVisibility() != View.VISIBLE;
                streamInfoBadge.setVisibility(show ? View.VISIBLE : View.GONE);
                if (show) mainHandler.postDelayed(() -> {
                    if (!debugMode && streamInfoBadge != null) streamInfoBadge.setVisibility(View.GONE);
                }, 3500L);
            }
            return true;
        });
        videoFrame.setOnClickListener(view -> {
            if (!controlsVisible) showControls();
            else scheduleControlsAutoHide();
        });

        videoLayout = new VLCVideoLayout(getContext());
        videoFrame.addView(videoLayout, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ));

        topScrim = new View(getContext());
        topScrim.setBackground(new GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM,
            new int[] { 0xD9000000, 0x00000000 }
        ));
        videoFrame.addView(topScrim, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            dp(86),
            Gravity.TOP
        ));

        bottomScrim = new View(getContext());
        bottomScrim.setBackground(new GradientDrawable(
            GradientDrawable.Orientation.BOTTOM_TOP,
            new int[] { 0xDC000000, 0x00000000 }
        ));
        videoFrame.addView(bottomScrim, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            dp(86),
            Gravity.BOTTOM
        ));

        topBar = new LinearLayout(getContext());
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setPadding(dp(12), dp(9), dp(12), dp(8));

        channelTitleText = new TextView(getContext());
        channelTitleText.setText(currentChannelTitle);
        channelTitleText.setTextColor(Color.WHITE);
        channelTitleText.setTextSize(14);
        channelTitleText.setTypeface(null, android.graphics.Typeface.BOLD);
        channelTitleText.setSingleLine(true);
        channelTitleText.setEllipsize(android.text.TextUtils.TruncateAt.END);
        channelTitleText.setMaxWidth(dp(230));
        LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(
            0,
            LinearLayout.LayoutParams.WRAP_CONTENT,
            1f
        );
        topBar.addView(channelTitleText, titleParams);

        streamInfoBadge = new TextView(getContext());
        streamInfoBadge.setTextColor(0xFFF4E7DF);
        streamInfoBadge.setTextSize(9);
        streamInfoBadge.setTypeface(null, android.graphics.Typeface.BOLD);
        streamInfoBadge.setSingleLine(true);
        streamInfoBadge.setPadding(dp(8), dp(5), dp(8), dp(5));
        streamInfoBadge.setBackground(roundedBackground(0x88201C1A, dp(20)));
        streamInfoBadge.setText(directPlaybackOnly ? "DIRECT · 0 CACHED" : "0 SEGMENTS CACHED");
        streamInfoBadge.setVisibility(debugMode ? View.VISIBLE : View.GONE);
        LinearLayout.LayoutParams infoParams = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        infoParams.setMargins(0, 0, dp(7), 0);
        topBar.addView(streamInfoBadge, infoParams);

        liveBadge = new TextView(getContext());
        liveBadge.setText("LIVE");
        liveBadge.setTextColor(Color.WHITE);
        liveBadge.setTextSize(9);
        liveBadge.setTypeface(null, android.graphics.Typeface.BOLD);
        liveBadge.setPadding(dp(8), dp(5), dp(8), dp(5));
        liveBadge.setBackground(roundedBackground(0xCCB5532F, dp(20)));
        topBar.addView(liveBadge);
        videoFrame.addView(topBar, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            dp(56),
            Gravity.TOP
        ));

        offlineBanner = new TextView(getContext());
        offlineBanner.setText("You're offline. Playback resumes automatically.");
        offlineBanner.setTextColor(Color.WHITE);
        offlineBanner.setTextSize(10);
        offlineBanner.setGravity(Gravity.CENTER);
        offlineBanner.setSingleLine(true);
        offlineBanner.setEllipsize(android.text.TextUtils.TruncateAt.END);
        offlineBanner.setPadding(dp(10), dp(6), dp(10), dp(6));
        offlineBanner.setBackground(roundedBackground(0xDD3A302A, dp(9)));
        offlineBanner.setVisibility(View.GONE);
        FrameLayout.LayoutParams offlineParams = new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.TOP
        );
        offlineParams.setMargins(dp(12), dp(58), dp(12), 0);
        videoFrame.addView(offlineBanner, offlineParams);

        bufferHealthBanner = new TextView(getContext());
        bufferHealthBanner.setTextColor(Color.WHITE);
        bufferHealthBanner.setTextSize(10);
        bufferHealthBanner.setGravity(Gravity.CENTER);
        bufferHealthBanner.setSingleLine(true);
        bufferHealthBanner.setEllipsize(android.text.TextUtils.TruncateAt.END);
        bufferHealthBanner.setPadding(dp(10), dp(6), dp(10), dp(6));
        bufferHealthBanner.setBackground(roundedBackground(0xDD315847, dp(9)));
        bufferHealthBanner.setText("Stream buffer healthy");
        bufferHealthBanner.setVisibility(View.GONE);
        // Buffer health is represented by the compact streamInfoBadge in the top rail.
        // Never place a full-width status banner over the broadcast picture.
        bufferHealthBanner.setVisibility(View.GONE);

        statusCard = new LinearLayout(getContext());
        statusCard.setOrientation(LinearLayout.VERTICAL);
        statusCard.setGravity(Gravity.CENTER);
        statusCard.setPadding(dp(16), dp(12), dp(16), dp(12));
        statusCard.setBackground(roundedBackground(0xD91A1715, dp(14)));

        statusIcon = new TextView(getContext());
        statusIcon.setTextColor(Color.WHITE);
        statusIcon.setTextSize(18);
        statusIcon.setGravity(Gravity.CENTER);
        statusCard.addView(statusIcon);

        statusText = new TextView(getContext());
        statusText.setTextColor(Color.WHITE);
        statusText.setTextSize(12);
        statusText.setGravity(Gravity.CENTER);
        statusText.setSingleLine(true);
        statusText.setEllipsize(android.text.TextUtils.TruncateAt.END);
        statusText.setPadding(dp(4), dp(5), dp(4), dp(2));
        statusCard.addView(statusText);

        bufferProgressText = new TextView(getContext());
        bufferProgressText.setTextColor(0xFFEEDFD4);
        bufferProgressText.setTextSize(10);
        bufferProgressText.setGravity(Gravity.CENTER);
        bufferProgressText.setPadding(dp(2), dp(5), dp(2), dp(3));
        bufferProgressText.setVisibility(View.GONE);
        statusCard.addView(bufferProgressText);

        bufferProgressBar = new ProgressBar(getContext(), null, android.R.attr.progressBarStyleHorizontal);
        bufferProgressBar.setMax(100);
        bufferProgressBar.setProgress(0);
        bufferProgressBar.setProgressTintList(ColorStateList.valueOf(0xFFE5A58D));
        bufferProgressBar.setProgressBackgroundTintList(ColorStateList.valueOf(0x55FFFFFF));
        bufferProgressBar.setVisibility(View.GONE);
        LinearLayout.LayoutParams bufferBarParams = new LinearLayout.LayoutParams(
            Math.min(dp(230), getContext().getResources().getDisplayMetrics().widthPixels - dp(96)), dp(5)
        );
        bufferBarParams.setMargins(0, dp(3), 0, dp(8));
        statusCard.addView(bufferProgressBar, bufferBarParams);

        retryButton = new Button(getContext());
        retryButton.setText("Retry");
        retryButton.setTextSize(11);
        retryButton.setAllCaps(false);
        retryButton.setMinHeight(dp(38));
        retryButton.setPadding(dp(18), 0, dp(18), 0);
        retryButton.setOnClickListener(view -> retryCurrentStream());
        statusCard.addView(retryButton);
        FrameLayout.LayoutParams statusParams = new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.CENTER
        );
        statusParams.setMargins(dp(18), dp(12), dp(18), dp(12));
        videoFrame.addView(statusCard, statusParams);

        controls = new LinearLayout(getContext());
        controls.setOrientation(LinearLayout.HORIZONTAL);
        controls.setGravity(Gravity.CENTER_VERTICAL | Gravity.END);
        controls.setPadding(dp(8), dp(7), dp(10), dp(7));
        playButton = addControl("Ⅱ", "Pause playback", controls, this::togglePlaybackInternal);
        playButton.setBackground(roundedBackground(0xCCB5532F, dp(26)));
        LinearLayout.LayoutParams primaryControlParams = (LinearLayout.LayoutParams) playButton.getLayoutParams();
        primaryControlParams.width = dp(52);
        primaryControlParams.height = dp(52);
        playButton.setLayoutParams(primaryControlParams);
        muteButton = addControl("◖))", "Mute", controls, this::toggleMuteInternal);
        fullscreenButton = addControl("⛶", "Enter fullscreen", controls, this::toggleFullscreenInternal);
        pipButton = addControl("▣", "Picture in picture", controls, this::enterPictureInPictureInternal);
        closeButton = addControl("×", "Close player", controls, this::closeFromNativeControls);
        FrameLayout.LayoutParams controlParams = new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            dp(58),
            Gravity.BOTTOM
        );
        videoFrame.addView(controls, controlParams);

        playerOverlay.addView(videoFrame, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ));
        rootContainer.addView(playerOverlay, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.TOP | Gravity.START
        ));

        rootLayoutListener = (view, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> {
            if (playerOverlay != null) applyModeLayout();
        };
        rootContainer.addOnLayoutChangeListener(rootLayoutListener);

        // The LibVLC surface is a native sibling of the WebView. Follow WebView
        // scroll deltas directly on Android's UI thread so it stays locked to
        // the DOM stage instead of lagging behind asynchronous JS scroll events.
        nativeWebScrollListener = (view, scrollX, scrollY, oldScrollX, oldScrollY) -> {
            if (mode != PlayerMode.PINNED || !hasPinnedBounds || playerOverlay == null) return;
            int deltaX = scrollX - oldScrollX;
            int deltaY = scrollY - oldScrollY;
            if (deltaX == 0 && deltaY == 0) return;
            pinnedLeft -= deltaX;
            pinnedTop -= deltaY;
            applyModeLayout();
        };
        webView.setOnScrollChangeListener(nativeWebScrollListener);

        ArrayList<String> options = new ArrayList<>();
        options.add("--network-caching=4000");
        options.add("--live-caching=4000");
        options.add("--drop-late-frames");
        options.add("--skip-frames");
        libVLC = new LibVLC(getContext(), options);

        playerGeneration++;
        applyModeLayout();
        showControls();
    }

    private TextView addControl(String symbol, String description, LinearLayout parent, Runnable action) {
        TextView button = new TextView(getContext());
        button.setText(symbol);
        button.setTextColor(Color.WHITE);
        button.setTextSize(18);
        button.setTypeface(null, android.graphics.Typeface.BOLD);
        button.setGravity(Gravity.CENTER);
        button.setContentDescription(description);
        button.setFocusable(true);
        button.setClickable(true);
        button.setBackground(roundedBackground(0x66221F24, dp(22)));
        button.setOnClickListener(view -> {
            button.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP);
            action.run();
            showControls();
        });
        button.setOnTouchListener((view, event) -> {
            if (event.getAction() == MotionEvent.ACTION_DOWN) {
                view.animate().cancel();
                view.animate().scaleX(0.94f).scaleY(0.94f).setDuration(85L).start();
            } else if (event.getAction() == MotionEvent.ACTION_UP || event.getAction() == MotionEvent.ACTION_CANCEL) {
                view.animate().scaleX(1f).scaleY(1f).setDuration(190L).start();
            }
            return false;
        });

        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(dp(48), dp(48));
        params.setMargins(dp(4), 0, dp(4), 0);
        parent.addView(button, params);
        return button;
    }

    private GradientDrawable roundedBackground(int color, int radius) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(radius);
        drawable.setStroke(dp(1), 0x44FFFFFF);
        return drawable;
    }

    private void showControls() {
        if (topBar == null || controls == null) return;
        controlsVisible = true;
        topBar.setVisibility(View.VISIBLE);
        controls.setVisibility(View.VISIBLE);
        if (topScrim != null) topScrim.setVisibility(View.VISIBLE);
        if (bottomScrim != null) bottomScrim.setVisibility(View.VISIBLE);
        scheduleControlsAutoHide();
    }

    private void scheduleControlsAutoHide() {
        if (controlsAutoHide != null) mainHandler.removeCallbacks(controlsAutoHide);
        controlsAutoHide = () -> {
            if (playbackState == PlaybackState.PLAYING && controls != null && !pipMode) {
                controlsVisible = false;
                controls.setVisibility(View.GONE);
                if (topBar != null) topBar.setVisibility(View.GONE);
                if (topScrim != null) topScrim.setVisibility(View.GONE);
                if (bottomScrim != null) bottomScrim.setVisibility(View.GONE);
            }
        };
        mainHandler.postDelayed(controlsAutoHide, 3000L);
    }

    private ViewGroup.LayoutParams copyLayoutParams(ViewGroup.LayoutParams params) {
        if (params == null) {
            return new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            );
        }
        if (params instanceof CoordinatorLayout.LayoutParams) {
            return new CoordinatorLayout.LayoutParams((CoordinatorLayout.LayoutParams) params);
        }
        if (params instanceof FrameLayout.LayoutParams) {
            return new FrameLayout.LayoutParams((FrameLayout.LayoutParams) params);
        }
        if (params instanceof ViewGroup.MarginLayoutParams) {
            return new ViewGroup.MarginLayoutParams((ViewGroup.MarginLayoutParams) params);
        }
        return new ViewGroup.LayoutParams(params);
    }

    private void applyModeLayout() {
        if (playerOverlay == null || rootContainer == null || videoFrame == null) return;

        int width = rootContainer.getWidth();
        int height = rootContainer.getHeight();
        if (width <= 0 || height <= 0) {
            width = getContext().getResources().getDisplayMetrics().widthPixels;
            height = getContext().getResources().getDisplayMetrics().heightPixels;
        }

        int panelWidth = width;
        int videoHeight;
        int overlayHeight;
        int overlayWidth;

        if (pipMode || isActivityInPipMode()) {
            setWebViewVisibility(View.GONE);
            if (controls != null) controls.setVisibility(View.GONE);
            if (topBar != null) topBar.setVisibility(View.GONE);
            if (statusCard != null) statusCard.setVisibility(View.GONE);
            if (offlineBanner != null) offlineBanner.setVisibility(View.GONE);
            playerOverlay.setLayoutParams(new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
                Gravity.TOP | Gravity.START
            ));
            videoFrame.setLayoutParams(new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            ));
            return;
        }

        if (controls != null) controls.setVisibility(controlsVisible ? View.VISIBLE : View.GONE);
        if (topBar != null) topBar.setVisibility(controlsVisible ? View.VISIBLE : View.GONE);
        if (topScrim != null) topScrim.setVisibility(controlsVisible ? View.VISIBLE : View.GONE);
        if (bottomScrim != null) bottomScrim.setVisibility(controlsVisible ? View.VISIBLE : View.GONE);
        if (offlineBanner != null && playbackState != PlaybackState.OFFLINE) offlineBanner.setVisibility(View.GONE);

        switch (mode) {
            case THEATER:
                videoHeight = Math.min(
                    Math.round(height * 0.56f),
                    Math.round(width * 0.76f)
                );
                overlayWidth = width;
                overlayHeight = Math.min(height, videoHeight);
                setWebViewRegion(0, overlayHeight, width, Math.max(1, height - overlayHeight));
                break;

            case FULLSCREEN:
                videoHeight = height;
                overlayWidth = width;
                overlayHeight = height;
                setWebViewVisibility(View.GONE);
                break;

            case TABLET:
                panelWidth = Math.max(dp(300), Math.round(width * 0.42f));
                panelWidth = Math.min(panelWidth, Math.round(width * 0.55f));
                videoHeight = Math.min(
                    Math.round(panelWidth * 9f / 16f),
                    Math.max(1, height)
                );
                overlayWidth = panelWidth;
                overlayHeight = height;
                setWebViewRegion(panelWidth, 0, Math.max(1, width - panelWidth), height);
                break;

            case PINNED:
            default:
                setWebViewVisibility(View.VISIBLE);
                if (!hasPinnedBounds) {
                    playerOverlay.setVisibility(View.INVISIBLE);
                    return;
                }
                overlayWidth = pinnedWidth;
                overlayHeight = pinnedHeight;
                videoHeight = pinnedHeight;
                playerOverlay.setVisibility(View.VISIBLE);
                FrameLayout.LayoutParams pinnedParams = new FrameLayout.LayoutParams(overlayWidth, overlayHeight);
                pinnedParams.leftMargin = pinnedLeft;
                pinnedParams.topMargin = pinnedTop;
                playerOverlay.setLayoutParams(pinnedParams);
                videoFrame.setLayoutParams(new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
                return;
        }

        playerOverlay.setLayoutParams(new FrameLayout.LayoutParams(
            overlayWidth,
            overlayHeight,
            Gravity.TOP | Gravity.START
        ));

        FrameLayout.LayoutParams videoParams = new FrameLayout.LayoutParams(
            overlayWidth,
            videoHeight,
            mode == PlayerMode.TABLET ? Gravity.TOP | Gravity.CENTER_HORIZONTAL : Gravity.TOP | Gravity.START
        );
        videoFrame.setLayoutParams(videoParams);

        if (mode == PlayerMode.FULLSCREEN) {
            enterImmersiveSystemUi();
        } else {
            restoreSystemUi();
        }
    }

    private void setWebViewRegion(int left, int top, int width, int height) {
        if (webView == null || webViewParent == null) return;
        if (webViewParent instanceof CoordinatorLayout
            && originalWebViewParams instanceof CoordinatorLayout.LayoutParams) {
            CoordinatorLayout.LayoutParams params = new CoordinatorLayout.LayoutParams(
                (CoordinatorLayout.LayoutParams) originalWebViewParams
            );
            params.width = width;
            params.height = height;
            params.setMargins(left, top, 0, 0);
            webView.setLayoutParams(params);
            webView.setVisibility(View.VISIBLE);
        } else {
            webView.setVisibility(View.VISIBLE);
        }
    }

    private void setWebViewVisibility(int visibility) {
        if (webView != null) webView.setVisibility(visibility);
    }

    private void restoreWebViewForNormalMode() {
        if (webView == null) return;
        if (originalWebViewParams != null) {
            webView.setLayoutParams(copyLayoutParams(originalWebViewParams));
        }
        webView.setVisibility(originalWebViewVisibility);
    }

    private void enterImmersiveSystemUi() {
        if (getActivity() == null) return;
        View decor = getActivity().getWindow().getDecorView();
        if (originalSystemUiVisibility < 0) {
            originalSystemUiVisibility = decor.getSystemUiVisibility();
        }
        decor.setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        );
    }

    private void restoreSystemUi() {
        if (getActivity() == null || originalSystemUiVisibility < 0) return;
        getActivity().getWindow().getDecorView().setSystemUiVisibility(originalSystemUiVisibility);
        originalSystemUiVisibility = -1;
    }

    private void toggleFullscreenInternal() {
        if (playerOverlay == null || pipMode) return;
        boolean enteringFullscreen = mode != PlayerMode.FULLSCREEN;
        mode = enteringFullscreen ? PlayerMode.FULLSCREEN : PlayerMode.PINNED;
        if (getActivity() != null) {
            // Match the live-player card's landscape viewing behaviour on Android.
            // Exiting fullscreen or closing the player restores the app's normal orientation.
            getActivity().setRequestedOrientation(
                enteringFullscreen
                    ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            );
        }
        if (!enteringFullscreen) restoreSystemUi();
        applyModeLayout();
        updateControlLabels();
        showControls();
    }

    private void togglePlaybackInternal() {
        if (streamUrls.isEmpty()) return;
        if (!isNetworkUsable()) {
            resumeWhenOnline = !userPaused;
            setState(PlaybackState.OFFLINE);
            return;
        }
        if (mediaPlayer == null || isErrorState(playbackState)) {
            retryCurrentStream();
            return;
        }
        if (mediaPlayer.isPlaying()) {
            userPaused = true;
            mediaPlayer.pause();
            emitPlaybackState(false, false, false, false);
        } else {
            userPaused = false;
            requestAudioFocus();
            if (isNetworkUsable()) {
                if (touchCurrentLocalSession()) {
                    // Keep the paused MediaPlayer position when its local session is still valid.
                    mediaPlayer.play();
                    setState(PlaybackState.CONNECTING);
                } else {
                    try {
                        refreshLocalPlaybackSessions();
                        startCurrentStream(true);
                    } catch (IOException error) {
                        setState(PlaybackState.ERR_UNKNOWN);
                    }
                }
            } else {
                setState(PlaybackState.OFFLINE);
            }
        }
        updateControlLabels();
    }

    private void toggleMuteInternal() {
        isMuted = !isMuted;
        if (mediaPlayer != null) mediaPlayer.setVolume(isMuted ? 0 : 100);
        updateControlLabels();
        emitPlaybackState(
            mediaPlayer != null && mediaPlayer.isPlaying(),
            playbackState == PlaybackState.CONNECTING || playbackState == PlaybackState.BUFFERING,
            isErrorState(playbackState),
            false
        );
    }

    private void updateControlLabels() {
        if (playButton != null) {
            boolean playing = mediaPlayer != null && mediaPlayer.isPlaying();
            playButton.setText(playing ? "Ⅱ" : "▶");
            playButton.setContentDescription(playing ? "Pause playback" : "Play playback");
        }
        if (muteButton != null) {
            muteButton.setText(isMuted ? "◖×" : "◖))");
            muteButton.setContentDescription(isMuted ? "Unmute" : "Mute");
        }
        if (fullscreenButton != null) {
            fullscreenButton.setText(mode == PlayerMode.FULLSCREEN ? "↙" : "⛶");
            fullscreenButton.setContentDescription(mode == PlayerMode.FULLSCREEN ? "Exit fullscreen" : "Enter fullscreen");
        }
    }

    private boolean enterPictureInPictureInternal() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || mediaPlayer == null) return false;
        try {
            PictureInPictureParams params = new PictureInPictureParams.Builder()
                .setAspectRatio(new Rational(16, 9))
                .build();
            pipRequested = true;
            boolean entered = getActivity().enterPictureInPictureMode(params);
            if (!entered) {
                pipRequested = false;
                return false;
            }
            pipMode = true;
            applyModeLayout();
            return true;
        } catch (Exception error) {
            pipRequested = false;
            return false;
        }
    }

    private boolean isActivityInPipMode() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && getActivity() != null
            && getActivity().isInPictureInPictureMode();
    }

    private void requestAudioFocus() {
        if (audioManager == null) {
            audioManager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        }
        if (audioManager == null) return;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (audioFocusRequest == null) {
                AudioAttributes attributes = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE)
                    .build();
                audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(attributes)
                    .setOnAudioFocusChangeListener(audioFocusListener, mainHandler)
                    .setWillPauseWhenDucked(true)
                    .build();
            }
            audioFocusHeld = audioManager.requestAudioFocus(audioFocusRequest)
                == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        } else {
            audioFocusHeld = audioManager.requestAudioFocus(
                audioFocusListener,
                AudioManager.STREAM_MUSIC,
                AudioManager.AUDIOFOCUS_GAIN
            ) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        }
    }

    private void handleAudioFocusChange(int change) {
        if (mediaPlayer == null) return;

        if (change == AudioManager.AUDIOFOCUS_GAIN) {
            mediaPlayer.setVolume(isMuted ? 0 : 100);
            if (resumeAfterFocusGain && !userPaused && !isErrorState(playbackState)
                && isNetworkUsable()) {
                mediaPlayer.play();
            }
            resumeAfterFocusGain = false;
            updateControlLabels();
        } else if (change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
            mediaPlayer.setVolume(isMuted ? 0 : 35);
        } else if (change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            resumeAfterFocusGain = mediaPlayer.isPlaying() && !userPaused;
            mediaPlayer.pause();
            updateControlLabels();
        } else if (change == AudioManager.AUDIOFOCUS_LOSS) {
            resumeAfterFocusGain = false;
            mediaPlayer.pause();
            updateControlLabels();
        }
    }

    private void abandonAudioFocus() {
        if (audioManager != null && audioFocusHeld) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && audioFocusRequest != null) {
                audioManager.abandonAudioFocusRequest(audioFocusRequest);
            } else {
                audioManager.abandonAudioFocus(audioFocusListener);
            }
        }
        audioFocusHeld = false;
        resumeAfterFocusGain = false;
    }

    private void startCurrentStream(boolean usePreferredDecoder) {
        if (libVLC == null || videoLayout == null || currentStreamIndex >= streamUrls.size()) return;

        if (!isNetworkUsable()) {
            resumeWhenOnline = !userPaused;
            setState(PlaybackState.OFFLINE);
            return;
        }

        clearStartupTimeout();
        clearBufferingWatchdog();
        clearRetry();
        final String selectedUrl = streamUrls.get(currentStreamIndex);
        if (directPlaybackOnly ? !isHttpUrl(selectedUrl) : !isLocalProxyUrl(selectedUrl)) {
            setState(PlaybackState.ERR_UNKNOWN);
            return;
        }
        if (!directPlaybackOnly && localHlsProxy != null && !localHlsProxy.isBufferReady(selectedUrl)) {
            final long bufferPlayerGeneration = playerGeneration;
            final long bufferAttemptGeneration = ++playbackAttemptGeneration;
            startupBufferActive = true;
            setState(PlaybackState.CONNECTING);
            try {
                localHlsProxy.prebufferSession(selectedUrl, progress -> mainHandler.post(() -> {
                    if (bufferPlayerGeneration != playerGeneration
                        || currentStreamIndex >= streamUrls.size()
                        || !selectedUrl.equals(streamUrls.get(currentStreamIndex))) return;
                    if (!progress.ready && bufferAttemptGeneration != playbackAttemptGeneration) return;
                    updateBufferProgress(progress);
                    if (progress.failed && bufferAttemptGeneration == playbackAttemptGeneration) {
                        startupBufferActive = false;
                        if (progress.error.startsWith("region:")) {
                            if (!tryNextStream()) setState(PlaybackState.ERR_REGION);
                        } else if (progress.error.startsWith("down:")) {
                            if (!tryNextStream()) setState(PlaybackState.ERR_CHANNEL_DOWN);
                        } else {
                            if (!tryNextStream()) setState(PlaybackState.ERR_TIMEOUT);
                        }
                        return;
                    }
                    if (progress.ready && startupBufferActive
                        && bufferAttemptGeneration == playbackAttemptGeneration) {
                        startupBufferActive = false;
                        setBufferProgressVisible(false);
                        startCurrentStream(usePreferredDecoder);
                    }
                }));
            } catch (IOException error) {
                startupBufferActive = false;
                setState(PlaybackState.ERR_UNKNOWN);
            }
            return;
        }
        startupBufferActive = false;
        setBufferProgressVisible(false);
        final long activePlayerGeneration = playerGeneration;
        final long activeAttemptGeneration = ++playbackAttemptGeneration;
        // Enforce the core invariant: LibVLC must never receive an origin or Render URL.
        if (directPlaybackOnly ? !isHttpUrl(selectedUrl) : !isLocalProxyUrl(selectedUrl)) {
            setState(PlaybackState.ERR_UNKNOWN);
            return;
        }

        final MediaPlayer activePlayer;
        if (mediaPlayer == null) {
            activePlayer = new MediaPlayer(libVLC);
            activePlayer.attachViews(videoLayout, null, false, false);
            mediaPlayer = activePlayer;
        } else {
            activePlayer = mediaPlayer;
            // Keep the same native player and attached video surface while replacing
            // the media source; the previous attempt generation is already invalidated.
            try {
                activePlayer.stop();
            } catch (RuntimeException ignored) {
                // LibVLC may already have stopped the previous media.
            }
        }

        // Keep the live picture filling the portrait stage. LibVLC's default
        // SURFACE_BEST_FIT can leave unused bars when the stream ratio differs.
        // VOD/non-direct playback retains the original best-fit behaviour.
        applyVideoScaleForCurrentOrientation();

        boolean preferSoftware = "tna-wrestling-pluto".equals(currentChannelId)
            || "wrestling-legends-tv".equals(currentChannelId);
        boolean useHardwareDecoder = preferSoftware ? !usePreferredDecoder : usePreferredDecoder;

        activePlayer.setEventListener(event -> {
            if (getActivity() == null) return;
            getActivity().runOnUiThread(() ->
                handlePlayerEvent(activePlayer, activePlayerGeneration, activeAttemptGeneration, event)
            );
        });

        Media media = new Media(libVLC, Uri.parse(selectedUrl));
        media.setHWDecoderEnabled(useHardwareDecoder, false);
        if (directPlaybackOnly && currentStreamIndex < streamHeaders.size()) {
            JSONObject headers = streamHeaders.get(currentStreamIndex);
            String userAgent = headers.optString("User-Agent", headers.optString("user-agent", ""));
            String referer = headers.optString("Referer", headers.optString("referer", headers.optString("referrer", "")));
            if (!userAgent.isEmpty()) media.addOption(":http-user-agent=" + userAgent);
            if (!referer.isEmpty()) media.addOption(":http-referrer=" + referer);
        }
        // Direct-only mode sends the origin URL; default mode stays loopback-proxied.
        media.addOption(":network-caching=4000");
        media.addOption(":live-caching=4000");
        media.addOption(":http-reconnect");
        activePlayer.setMedia(media);
        media.release();

        activePlayer.setVolume(isMuted ? 0 : 100);
        requestAudioFocus();
        setState(PlaybackState.CONNECTING);

        // Re-check just before play. Airplane mode must never reach libVLC.play().
        if (!isNetworkUsable()) {
            activePlayer.pause();
            setState(PlaybackState.OFFLINE);
            return;
        }
        activePlayer.play();

        Runnable timeout = () -> {
            if (!isCurrentPlayer(activePlayer, activePlayerGeneration, activeAttemptGeneration)) return;
            if (userPaused || isNetworkUsable() == false || playbackState == PlaybackState.PLAYING) return;
            probeAndSetError(selectedUrl, activePlayerGeneration, activeAttemptGeneration, true);
        };
        streamStartupTimeout = timeout;
        mainHandler.postDelayed(timeout, 15000L);
        updateControlLabels();
    }

    private boolean isCurrentPlayer(
        MediaPlayer candidate,
        long candidatePlayerGeneration,
        long candidateAttemptGeneration
    ) {
        return candidate != null
            && candidate == mediaPlayer
            && candidatePlayerGeneration == playerGeneration
            && candidateAttemptGeneration == playbackAttemptGeneration;
    }

    private void clearStartupTimeout() {
        if (streamStartupTimeout != null) {
            mainHandler.removeCallbacks(streamStartupTimeout);
            streamStartupTimeout = null;
        }
    }

    private void clearStablePlaybackReset() {
        if (stablePlaybackReset != null) {
            mainHandler.removeCallbacks(stablePlaybackReset);
            stablePlaybackReset = null;
        }
    }

    private void clearBufferingWatchdog() {
        clearStablePlaybackReset();
        if (bufferingIndicatorDelay != null) {
            mainHandler.removeCallbacks(bufferingIndicatorDelay);
            bufferingIndicatorDelay = null;
        }
        if (bufferingWatchdog != null) {
            mainHandler.removeCallbacks(bufferingWatchdog);
            bufferingWatchdog = null;
        }
        bufferingStartedAt = 0L;
    }

    private void clearRetry() {
        if (retryRunnable != null) {
            mainHandler.removeCallbacks(retryRunnable);
            retryRunnable = null;
        }
    }

    private void releaseMediaPlayer(MediaPlayer player) {
        if (player == null) return;
        try {
            player.setEventListener(null);
            player.stop();
            player.detachViews();
            player.release();
        } catch (Exception ignored) {
            // A player may already have stopped while being replaced.
        }
    }

    private boolean tryNextStream() {
        if (mediaPlayer == null || userPaused || !isNetworkUsable()) return false;

        if (currentStreamIndex + 1 < streamUrls.size()) {
            currentStreamIndex++;
            decoderFallbackAttempted = false;
            startCurrentStream(true);
            return true;
        }

        if (!decoderFallbackAttempted) {
            decoderFallbackAttempted = true;
            startCurrentStream(false);
            return true;
        }
        return false;
    }

    private boolean touchCurrentLocalSession() {
        if (directPlaybackOnly) return true;
        return localHlsProxy != null
            && currentStreamIndex >= 0
            && currentStreamIndex < streamUrls.size()
            && localHlsProxy.touchSession(streamUrls.get(currentStreamIndex));
    }

    private void retryCurrentStream() {
        if (streamUrls.isEmpty() || libVLC == null || videoLayout == null) return;
        if (!isNetworkUsable()) {
            resumeWhenOnline = true;
            setState(PlaybackState.OFFLINE);
            return;
        }
        userPaused = false;
        playbackState = PlaybackState.IDLE;
        autoRetryCount = 0;
        decoderFallbackAttempted = false;
        bufferingStallRestarted = false;
        try {
            refreshLocalPlaybackSessions();
        } catch (IOException error) {
            setState(PlaybackState.ERR_UNKNOWN);
            return;
        }
        currentStreamIndex = 0;
        startCurrentStream(true);
    }

    private void handlePlayerEvent(
        MediaPlayer eventPlayer,
        long eventPlayerGeneration,
        long eventAttemptGeneration,
        MediaPlayer.Event event
    ) {
        if (!isCurrentPlayer(eventPlayer, eventPlayerGeneration, eventAttemptGeneration)) return;

        switch (event.type) {
            case MediaPlayer.Event.Opening:
                setState(PlaybackState.CONNECTING);
                break;

            case MediaPlayer.Event.Buffering:
                if (event.getBuffering() < 100f) {
                    // A short return to PLAYING must not reset recovery attempts;
                    // only a sustained 30-second healthy session earns a reset.
                    clearStablePlaybackReset();
                    scheduleBufferingIndicator(eventPlayer, eventPlayerGeneration, eventAttemptGeneration);
                    startBufferingWatchdog(eventPlayer, eventPlayerGeneration, eventAttemptGeneration);
                }
                break;

            case MediaPlayer.Event.Playing:
                clearStartupTimeout();
                clearBufferingWatchdog();
                clearRetry();
                setState(PlaybackState.PLAYING);
                Runnable stableReset = () -> {
                    stablePlaybackReset = null;
                    if (isCurrentPlayer(eventPlayer, eventPlayerGeneration, eventAttemptGeneration)
                        && playbackState == PlaybackState.PLAYING) {
                        autoRetryCount = 0;
                        bufferingStallRestarted = false;
                    }
                };
                stablePlaybackReset = stableReset;
                mainHandler.postDelayed(stableReset, 30000L);
                updateControlLabels();
                showControls();
                break;

            case MediaPlayer.Event.Paused:
                updateControlLabels();
                emitPlaybackState(false, false, false, false);
                break;

            case MediaPlayer.Event.Stopped:
                clearStartupTimeout();
                if (userPaused || !isNetworkUsable()) break;
                if (!tryNextStream()) {
                    probeAndSetError(
                        streamUrls.get(currentStreamIndex),
                        eventPlayerGeneration,
                        eventAttemptGeneration,
                        false
                    );
                }
                break;

            case MediaPlayer.Event.EncounteredError:
                clearStartupTimeout();
                clearBufferingWatchdog();
                if (userPaused || !isNetworkUsable()) {
                    if (!isNetworkUsable()) setState(PlaybackState.OFFLINE);
                    break;
                }
                if (!tryNextStream()) {
                    probeAndSetError(
                        streamUrls.get(currentStreamIndex),
                        eventPlayerGeneration,
                        eventAttemptGeneration,
                        false
                    );
                }
                break;

            default:
                break;
        }
    }

    private void scheduleBufferingIndicator(
        MediaPlayer eventPlayer,
        long eventPlayerGeneration,
        long eventAttemptGeneration
    ) {
        if (bufferingIndicatorDelay != null) return;
        bufferingIndicatorDelay = () -> {
            bufferingIndicatorDelay = null;
            if (isCurrentPlayer(eventPlayer, eventPlayerGeneration, eventAttemptGeneration)
                && playbackState != PlaybackState.PLAYING && !userPaused) {
                setState(PlaybackState.BUFFERING);
            }
        };
        mainHandler.postDelayed(bufferingIndicatorDelay, 400L);
    }

    private void startBufferingWatchdog(
        MediaPlayer eventPlayer,
        long eventPlayerGeneration,
        long eventAttemptGeneration
    ) {
        if (bufferingWatchdog != null || bufferingStartedAt > 0L) return;
        bufferingStartedAt = System.currentTimeMillis();
        bufferingWatchdog = () -> {
            bufferingWatchdog = null;
            bufferingStartedAt = 0L;
            if (!isCurrentPlayer(eventPlayer, eventPlayerGeneration, eventAttemptGeneration)
                || playbackState != PlaybackState.BUFFERING || userPaused) return;

            if (!isNetworkUsable()) {
                setState(PlaybackState.OFFLINE);
                return;
            }

            if (!bufferingStallRestarted) {
                bufferingStallRestarted = true;
                startCurrentStream(true);
            } else {
                probeAndSetError(
                    streamUrls.get(currentStreamIndex),
                    eventPlayerGeneration,
                    eventAttemptGeneration,
                    false
                );
            }
        };
        mainHandler.postDelayed(bufferingWatchdog, 15000L);
    }

    private void probeAndSetError(
        String url,
        long expectedPlayerGeneration,
        long expectedAttemptGeneration,
        boolean fromStartupTimeout
    ) {
        if (!isNetworkUsable()) {
            setState(PlaybackState.OFFLINE);
            return;
        }

        probeExecutor.execute(() -> {
            PlaybackState probeResult = probeUrl(url);
            mainHandler.post(() -> {
                if (expectedPlayerGeneration != playerGeneration
                    || expectedAttemptGeneration != playbackAttemptGeneration) return;
                if (!isNetworkUsable()) {
                    setState(PlaybackState.OFFLINE);
                    return;
                }
                // A failed direct origin should fall through to the proxy immediately,
                // rather than waiting for the user's manual retry.
                if (currentStreamIndex + 1 < streamUrls.size() && probeResult != PlaybackState.PLAYING) {
                    if (tryNextStream()) return;
                }
                setState(probeResult);
                if (probeResult == PlaybackState.ERR_TIMEOUT || probeResult == PlaybackState.ERR_UNKNOWN) {
                    scheduleAutoRetry();
                }
            });
        });
    }

    private PlaybackState probeUrl(String url) {
        if (probeClient == null) probeClient = buildProbeClient();
        Request request = new Request.Builder()
            .url(url)
            .get()
            .header("Range", "bytes=0-0")
            .build();

        OkHttpClient requestClient = isLocalProxyUrl(url)
            ? probeClient.newBuilder().proxy(Proxy.NO_PROXY).build()
            : probeClient;
        try (Response response = requestClient.newCall(request).execute()) {
            int code = response.code();
            if (code == 403 || code == 451) return PlaybackState.ERR_REGION;
            if (code == 404 || code == 410) return PlaybackState.ERR_CHANNEL_DOWN;
            return PlaybackState.ERR_UNKNOWN;
        } catch (InterruptedIOException timeout) {
            return PlaybackState.ERR_TIMEOUT;
        } catch (IOException error) {
            return PlaybackState.ERR_UNKNOWN;
        } catch (RuntimeException error) {
            return PlaybackState.ERR_UNKNOWN;
        }
    }

    private void scheduleAutoRetry() {
        if (!isNetworkUsable() || userPaused || streamUrls.isEmpty()) return;
        if (autoRetryCount >= 3) return;
        clearRetry();

        final long[] delays = { 1000L, 2000L, 4000L };
        long delay = delays[autoRetryCount];
        autoRetryCount++;
        retryRunnable = () -> {
            retryRunnable = null;
            if (isNetworkUsable() && !userPaused) {
                startCurrentStream(true);
            }
        };
        mainHandler.postDelayed(retryRunnable, delay);
    }

    private void setBufferProgressVisible(boolean visible) {
        if (bufferProgressText != null) bufferProgressText.setVisibility(visible ? View.VISIBLE : View.GONE);
        if (bufferProgressBar != null) bufferProgressBar.setVisibility(visible ? View.VISIBLE : View.GONE);
    }

    private void updateBufferProgress(LocalHlsBuffer.Progress progress) {
        if (progress == null) return;
        bufferHealthKnown = progress.ready;
        bufferHealthy = progress.healthy;
        if (startupBufferActive && statusText != null) {
            statusText.setText(!progress.healthy
                ? "Slow internet connection · caching stream segments"
                : "Preparing your live stream on this device");
        }
        if (bufferProgressBar != null) bufferProgressBar.setProgress(progress.percent);
        if (bufferProgressText != null) {
            bufferProgressText.setText("Preparing stream · " + progress.downloadedSegments + " segments cached");
        }
        if (streamInfoBadge != null && !directPlaybackOnly) {
            streamInfoBadge.setText(progress.downloadedSegments + " SEGMENTS CACHED");
        }
        if (bufferHealthBanner != null) {
            if (!progress.healthy) {
                bufferHealthBanner.setText("Slow internet connection · buffer replenishing slowly");
                bufferHealthBanner.setBackground(roundedBackground(0xDD8E482F, dp(9)));
            } else {
                bufferHealthBanner.setText("Stream buffer healthy · " + progress.downloadedSegments + " segments cached");
                bufferHealthBanner.setBackground(roundedBackground(0xDD315847, dp(9)));
            }
            bufferHealthBanner.setVisibility(progress.ready && playbackState == PlaybackState.PLAYING
                ? View.VISIBLE : View.GONE);
        }
    }

    private void setState(PlaybackState next) {
        if (next == null) return;
        PlaybackState previous = playbackState;
        playbackState = next;

        if (statusCard != null) {
            boolean error = isErrorState(next);
            boolean showCard = next == PlaybackState.CONNECTING
                || next == PlaybackState.BUFFERING
                || error;
            statusCard.setVisibility(showCard ? View.VISIBLE : View.GONE);
            statusIcon.setText(stateIcon(next));
            statusText.setText(stateMessage(next));
            boolean showManualRetry = next == PlaybackState.ERR_REGION
                || next == PlaybackState.ERR_CHANNEL_DOWN
                || ((next == PlaybackState.ERR_TIMEOUT || next == PlaybackState.ERR_UNKNOWN)
                    && autoRetryCount >= 3);
            retryButton.setVisibility(showManualRetry ? View.VISIBLE : View.GONE);
            offlineBanner.setVisibility(next == PlaybackState.OFFLINE ? View.VISIBLE : View.GONE);
            if (bufferProgressText != null) bufferProgressText.setVisibility(startupBufferActive ? View.VISIBLE : View.GONE);
            if (bufferProgressBar != null) bufferProgressBar.setVisibility(startupBufferActive ? View.VISIBLE : View.GONE);
            if (bufferHealthBanner != null) {
                boolean showHealth = !directPlaybackOnly && next == PlaybackState.PLAYING && bufferHealthKnown;
                bufferHealthBanner.setVisibility(showHealth ? View.VISIBLE : View.GONE);
            }
        }
        if (streamInfoBadge != null) {
            streamInfoBadge.setText(directPlaybackOnly ? "DIRECT · 0 CACHED" : (bufferHealthKnown ? streamInfoBadge.getText() : "LIVE STREAM"));
        }
        String transport = currentStreamIndex < streamTransports.size()
            ? streamTransports.get(currentStreamIndex)
            : "local";
        if (previous != next || !transport.equals(lastReportedTransport)) {
            JSObject state = new JSObject();
            state.put("state", next.name());
            state.put("channelId", currentChannelId);
            state.put("message", stateMessage(next));
            state.put("transport", transport);
            notifyListeners("stateChanged", state);
            lastReportedTransport = transport;
        }

        emitPlaybackState(
            next == PlaybackState.PLAYING,
            next == PlaybackState.CONNECTING || next == PlaybackState.BUFFERING,
            isErrorState(next),
            false
        );
        updateControlLabels();
    }

    private String stateMessage(PlaybackState state) {
        switch (state) {
            case OFFLINE: return "You're offline. Playback resumes automatically.";
            case CONNECTING: return startupBufferActive ? "Preparing your live stream on this device" : "Connecting to channel";
            case BUFFERING: return "Buffering";
            case PLAYING: return "";
            case ERR_REGION: return "Not available in your region";
            case ERR_CHANNEL_DOWN: return "Channel is offline";
            case ERR_TIMEOUT: return "Network too slow";
            case ERR_UNKNOWN: return "Unable to play this channel";
            case IDLE:
            default: return "";
        }
    }

    private String stateIcon(PlaybackState state) {
        switch (state) {
            case OFFLINE: return "⌁";
            case CONNECTING: return "◌";
            case BUFFERING: return "◌";
            case ERR_REGION: return "⊘";
            case ERR_CHANNEL_DOWN: return "⌁";
            case ERR_TIMEOUT: return "◷";
            case ERR_UNKNOWN: return "!";
            case PLAYING: return "▶";
            case IDLE:
            default: return "";
        }
    }

    private boolean isErrorState(PlaybackState state) {
        return state == PlaybackState.ERR_REGION
            || state == PlaybackState.ERR_CHANNEL_DOWN
            || state == PlaybackState.ERR_TIMEOUT
            || state == PlaybackState.ERR_UNKNOWN;
    }

    private void emitPlaybackState(boolean playing, boolean waiting, boolean failed, boolean closed) {
        JSObject state = new JSObject();
        state.put("playing", playing);
        state.put("waiting", waiting);
        state.put("failed", failed);
        state.put("closed", closed);
        state.put("muted", isMuted);
        state.put("mode", mode.name().toLowerCase());
        state.put("pip", pipMode);
        state.put("userClosed", closed && userCloseRequested);
        notifyListeners("playbackState", state);
    }

    private void closeFromNativeControls() {
        userCloseRequested = true;
        closePlayerInternal(true);
        userCloseRequested = false;
    }

    private int dp(int value) {
        return Math.round(value * getContext().getResources().getDisplayMetrics().density);
    }

    private void closePlayerInternal(boolean notifyClosed) {
        final String closedChannelId = currentChannelId;
        final boolean emittedIdleState = playbackState != PlaybackState.IDLE;
        if (emittedIdleState) setState(PlaybackState.IDLE);
        playerGeneration++;
        playbackAttemptGeneration++;
        clearStartupTimeout();
        clearBufferingWatchdog();
        clearRetry();
        if (controlsAutoHide != null) mainHandler.removeCallbacks(controlsAutoHide);
        abandonAudioFocus();

        if (webView != null && nativeWebScrollListener != null) {
            webView.setOnScrollChangeListener(null);
            nativeWebScrollListener = null;
        }
        if (rootContainer != null && rootLayoutListener != null) {
            rootContainer.removeOnLayoutChangeListener(rootLayoutListener);
        }

        MediaPlayer previousPlayer = mediaPlayer;
        mediaPlayer = null;
        releaseMediaPlayer(previousPlayer);
        if (localHlsProxy != null) {
            localHlsProxy.stop();
            localHlsProxy = null;
        }

        LibVLC previousLibVLC = libVLC;
        libVLC = null;
        if (previousLibVLC != null) previousLibVLC.release();

        restoreWebViewForNormalMode();
        restoreSystemUi();
        if (getActivity() != null) {
            getActivity().setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        }

        if (playerOverlay != null && playerOverlay.getParent() instanceof ViewGroup) {
            ((ViewGroup) playerOverlay.getParent()).removeView(playerOverlay);
        }
        hasPinnedBounds = false;
        pinnedLeft = pinnedTop = pinnedWidth = pinnedHeight = 0;

        rootContainer = null;
        playerOverlay = null;
        videoFrame = null;
        videoLayout = null;
        topBar = null;
        controls = null;
        statusCard = null;
        statusIcon = null;
        statusText = null;
        offlineBanner = null;
        bufferProgressText = null;
        bufferProgressBar = null;
        bufferHealthBanner = null;
        startupBufferActive = false;
        bufferHealthKnown = false;
        bufferHealthy = true;
        channelTitleText = null;
        liveBadge = null;
        topScrim = null;
        bottomScrim = null;
        retryButton = null;
        playButton = null;
        muteButton = null;
        fullscreenButton = null;
        pipButton = null;
        closeButton = null;
        webView = null;
        webViewParent = null;
        originalWebViewParams = null;

        streamUrls.clear();
        streamHeaders.clear();
        streamTransports.clear();
        upstreamStreamUrls.clear();
        currentStreamIndex = 0;
        currentChannelId = "";
        currentChannelTitle = "Live TV";
        userPaused = false;
        isMuted = false;
        decoderFallbackAttempted = false;
        bufferingStallRestarted = false;
        resumeWhenOnline = false;
        playingBeforeAppPause = false;
        pipRequested = false;
        pipMode = false;
        controlsVisible = true;
        playbackState = PlaybackState.IDLE;

        if (notifyClosed) {
            if (!emittedIdleState) {
                JSObject state = new JSObject();
                state.put("state", PlaybackState.IDLE.name());
                state.put("channelId", closedChannelId);
                state.put("message", "");
                notifyListeners("stateChanged", state);
            }
            emitPlaybackState(false, false, false, true);
        }
    }
}
