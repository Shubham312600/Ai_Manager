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

    @Override
    public void load() {
        super.load();
        authIntentLauncher = getActivity().registerForActivityResult(
            new ActivityResultContracts.StartIntentSenderForResult(),
            result -> {
                PluginCall savedCall = pendingAuthCall;
                pendingAuthCall = null;
                if (savedCall == null) {
                    return;
                }
                if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
                    savedCall.reject("Google Workspace authorization was cancelled.", "CANCELLED");
                    return;
                }
                try {
                    Intent data = result.getData();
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
                            authIntentLauncher.launch(senderRequest);
                        } catch (Exception e) {
                            pendingAuthCall = null;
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
        String sha1 = computeSigningSha1();
        if (code == 10) {
            call.reject(
                "Android OAuth Client ID not configured in Google Cloud Console (code 10). Add an Android OAuth client for package " +
                getContext().getPackageName() +
                " with SHA-1 " +
                sha1 +
                ".",
                "DEVELOPER_ERROR_10"
            );
            return;
        }
        if (code == 16 || code == 12501) {
            call.reject("Google Workspace authorization was cancelled.", "CANCELLED");
            return;
        }
        call.reject("Google Play Services authorization error (code " + code + "): " + e.getLocalizedMessage(), "API_ERROR_" + code);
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
