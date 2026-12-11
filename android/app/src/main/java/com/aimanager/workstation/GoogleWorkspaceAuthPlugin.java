package com.aimanager.workstation;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.Build;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.Scope;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONException;

/**
 * Native Android Google Workspace authorization plugin using Google Play Services
 * Identity AuthorizationClient (zero embedded WebView OAuth popups).
 */
@CapacitorPlugin(name = "GoogleWorkspaceAuth")
public class GoogleWorkspaceAuthPlugin extends Plugin {

    private ActivityResultLauncher<IntentSenderRequest> authIntentLauncher;
    private PluginCall pendingAuthCall;
    private long authLaunchTimestampMs = 0L;

    @Override
    public void load() {
        super.load();
        if (getActivity() == null) {
            return;
        }
        authIntentLauncher = getActivity().registerForActivityResult(
            new ActivityResultContracts.StartIntentSenderForResult(),
            result -> {
                PluginCall savedCall = pendingAuthCall;
                pendingAuthCall = null;
                long elapsedMs = authLaunchTimestampMs > 0L
                    ? Math.max(0L, System.currentTimeMillis() - authLaunchTimestampMs)
                    : 0L;
                authLaunchTimestampMs = 0L;

                if (savedCall == null) {
                    return;
                }

                Intent data = result.getData();
                if (result.getResultCode() != Activity.RESULT_OK) {
                    // Inspect intent payload first: Play Services often embeds the real ApiException even when resultCode == RESULT_CANCELED.
                    if (data != null && getActivity() != null) {
                        try {
                            AuthorizationResult authResult = Identity.getAuthorizationClient(getActivity())
                                .getAuthorizationResultFromIntent(data);
                            if (authResult != null && authResult.getAccessToken() != null && !authResult.getAccessToken().isEmpty()) {
                                resolveAuthorizationResult(savedCall, authResult);
                                return;
                            }
                        } catch (ApiException e) {
                            rejectWithApiError(savedCall, e);
                            return;
                        } catch (Exception ignored) {
                            // Fall through to diagnostic reporting below
                        }
                    }

                    if (elapsedMs > 0L && elapsedMs < 1500L) {
                        String pkg = getContext().getPackageName();
                        String sha1 = computeSigningSha1();
                        savedCall.reject(
                            "Google Play Services closed authorization immediately (" +
                            elapsedMs +
                            "ms, resultCode=" +
                            result.getResultCode() +
                            "). Verify in Google Cloud Console: (1) Android OAuth 2.0 Client ID exists for package " +
                            pkg +
                            " with SHA-1 " +
                            sha1 +
                            ", and (2) your phone's Google account is listed under Google Auth Platform → Audience → Test users.",
                            "AUTO_CANCELLED"
                        );
                        return;
                    }

                    savedCall.reject("Google Workspace authorization was cancelled by user.", "USER_CANCELLED");
                    return;
                }

                if (data == null) {
                    savedCall.reject("Google Play Services returned an empty authorization result.", "EMPTY_RESULT");
                    return;
                }

                try {
                    AuthorizationResult authResult = Identity.getAuthorizationClient(getActivity())
                        .getAuthorizationResultFromIntent(data);
                    resolveAuthorizationResult(savedCall, authResult);
                } catch (ApiException e) {
                    rejectWithApiError(savedCall, e);
                } catch (Exception e) {
                    savedCall.reject("Failed to complete Google Workspace sign-in: " + e.getLocalizedMessage(), "AUTH_ERROR");
                }
            }
        );
    }

    @PluginMethod
    public void getSigningSha1(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("packageName", getContext().getPackageName());
        ret.put("sha1", computeSigningSha1());
        call.resolve(ret);
    }

    @PluginMethod
    public void authorizeWorkspace(PluginCall call) {
        if (getActivity() == null || authIntentLauncher == null) {
            call.reject("Android Activity is not ready for Google Workspace authorization.", "ACTIVITY_UNAVAILABLE");
            return;
        }
        if (pendingAuthCall != null) {
            call.reject("A Google Workspace authorization request is already in progress.", "IN_PROGRESS");
            return;
        }

        JSArray scopesArray = call.getArray("scopes");
        List<Scope> requestedScopes = new ArrayList<>();
        if (scopesArray != null) {
            for (int i = 0; i < scopesArray.length(); i++) {
                try {
                    String scopeUri = scopesArray.getString(i);
                    if (scopeUri != null && !scopeUri.trim().isEmpty()) {
                        requestedScopes.add(new Scope(scopeUri.trim()));
                    }
                } catch (JSONException ignored) {
                    // Skip malformed entry
                }
            }
        }

        if (requestedScopes.isEmpty()) {
            call.reject("At least one Google Workspace scope is required.", "INVALID_SCOPES");
            return;
        }

        AuthorizationRequest request = AuthorizationRequest.builder()
            .setRequestedScopes(requestedScopes)
            .build();

        Identity.getAuthorizationClient(getActivity())
            .authorize(request)
            .addOnSuccessListener(authResult -> {
                if (authResult.hasResolution()) {
                    PendingIntent pendingIntent = authResult.getPendingIntent();
                    if (pendingIntent == null) {
                        call.reject("Google Play Services did not return a consent screen intent.", "NO_RESOLUTION");
                        return;
                    }
                    pendingAuthCall = call;
                    getActivity().runOnUiThread(() -> {
                        try {
                            IntentSenderRequest senderRequest = new IntentSenderRequest.Builder(
                                pendingIntent.getIntentSender()
                            ).build();
                            authLaunchTimestampMs = System.currentTimeMillis();
                            authIntentLauncher.launch(senderRequest);
                        } catch (Exception e) {
                            pendingAuthCall = null;
                            authLaunchTimestampMs = 0L;
                            call.reject("Unable to launch Google consent sheet: " + e.getLocalizedMessage(), "LAUNCH_ERROR");
                        }
                    });
                } else {
                    resolveAuthorizationResult(call, authResult);
                }
            })
            .addOnFailureListener(e -> {
                if (e instanceof ApiException) {
                    rejectWithApiError(call, (ApiException) e);
                } else {
                    call.reject("Google Workspace authorization failed: " + e.getLocalizedMessage(), "AUTH_ERROR");
                }
            });
    }

    private void resolveAuthorizationResult(PluginCall call, AuthorizationResult authResult) {
        String accessToken = authResult.getAccessToken();
        if (accessToken == null || accessToken.isEmpty()) {
            call.reject("Google authorization completed, but no access token was returned.", "NO_TOKEN");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("accessToken", accessToken);
        JSArray granted = new JSArray();
        List<String> grantedScopes = authResult.getGrantedScopes();
        if (grantedScopes != null) {
            for (String s : grantedScopes) {
                granted.put(s);
            }
        }
        ret.put("grantedScopes", granted);
        call.resolve(ret);
    }

    private void rejectWithApiError(PluginCall call, ApiException e) {
        int code = e.getStatusCode();
        String pkg = getContext().getPackageName();
        String sha1 = computeSigningSha1();
        String rawMsg = e.getStatusMessage() != null && !e.getStatusMessage().isEmpty()
            ? e.getStatusMessage()
            : (e.getLocalizedMessage() != null ? e.getLocalizedMessage() : "Unknown Google Play Services error");

        if (code == 12501) {
            call.reject("Google Workspace authorization was cancelled by user (code 12501).", "USER_CANCELLED");
            return;
        }
        if (code == 8 || rawMsg.contains("UNREGISTERED_ON_API_CONSOLE")) {
            call.reject(
                "This APK is not registered in Google Cloud Console yet (UNREGISTERED_ON_API_CONSOLE). Open APIs & Services → Credentials → Create Credentials → OAuth client ID → Application type: Android, enter Package name " +
                pkg +
                " and SHA-1 " +
                sha1 +
                ", then save and retry in 1–2 minutes (no APK rebuild needed).",
                "UNREGISTERED_ON_API_CONSOLE"
            );
            return;
        }
        if (code == 10 || code == 28444) {
            call.reject(
                "Android OAuth Client ID not configured in Google Cloud Console (code " +
                code +
                ": " +
                rawMsg +
                "). Add an Android OAuth 2.0 client for package " +
                pkg +
                " with SHA-1 " +
                sha1 +
                ", and add your phone's Google email under OAuth consent screen → Test users.",
                "DEVELOPER_ERROR_" + code
            );
            return;
        }
        if (code == 16 || code == 28433) {
            call.reject(
                "Google Play Services rejected authorization (code " +
                code +
                ": " +
                rawMsg +
                "). Verify your Android OAuth 2.0 Client ID (package " +
                pkg +
                ", SHA-1 " +
                sha1 +
                ") and confirm your phone's Google account is listed under Google Auth Platform → Audience → Test users.",
                "PLAY_SERVICES_REJECTED_" + code
            );
            return;
        }
        call.reject(
            "Google Play Services authorization error (code " +
            code +
            ": " +
            rawMsg +
            "). Package: " +
            pkg +
            " · SHA-1: " +
            sha1,
            "API_ERROR_" + code
        );
    }

    @SuppressWarnings("deprecation")
    private String computeSigningSha1() {
        try {
            PackageManager pm = getContext().getPackageManager();
            String pkg = getContext().getPackageName();
            Signature[] signatures = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageInfo info = pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
                SigningInfo signingInfo = info.signingInfo;
                if (signingInfo != null) {
                    signatures = signingInfo.hasMultipleSigners()
                        ? signingInfo.getApkContentsSigners()
                        : signingInfo.getSigningCertificateHistory();
                }
            } else {
                PackageInfo info = pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES);
                signatures = info.signatures;
            }
            if (signatures == null || signatures.length == 0) {
                return "Unavailable";
            }
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            byte[] digest = md.digest(signatures[0].toByteArray());
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < digest.length; i++) {
                if (i > 0) sb.append(':');
                sb.append(String.format("%02X", digest[i] & 0xFF));
            }
            return sb.toString();
        } catch (Exception e) {
            return "Unavailable";
        }
    }
}
