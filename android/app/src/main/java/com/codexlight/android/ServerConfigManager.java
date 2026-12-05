package com.codexlight.android;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;

public class ServerConfigManager {
    private static final String PREFS_NAME = "codex_light_prefs";
    private static final String KEY_CURRENT_HOST_ID = "current_remote_host_id";
    private static final String KEY_CURRENT_SCHEME = "current_scheme";
    private static final String KEY_CURRENT_HOST = "current_host";
    private static final String KEY_CURRENT_PORT = "current_port";
    private static final String KEY_CURRENT_TOKEN = "current_token";
    private static final String KEY_HISTORY_JSON = "history_json";

    private static final String KEY_SECURE_TOKEN = "current_token_encrypted_v1";
    private static final String KEY_SECURE_HISTORY = "history_encrypted_v1";
    private static final String KEY_AUTO_CONNECT = "auto_connect";
    private final SharedPreferences prefs;
    private static final Object HISTORY_LOCK = new Object();
    private boolean storageError;
    public String getNetworkBinding() { return prefs.getString("connection_network_v1", ""); }
    public void saveNetworkBinding(String fingerprint) {
        if (!prefs.edit().putString("connection_network_v1", fingerprint).commit()) storageError = true;
    }
    public boolean hasStorageError() { return storageError; }
    public boolean isAutoConnectEnabled() { return prefs.getBoolean(KEY_AUTO_CONNECT, true); }
    public void setAutoConnectEnabled(boolean enabled) { prefs.edit().putBoolean(KEY_AUTO_CONNECT, enabled).apply(); }
    private String readSecret(String encryptedKey, String legacyKey, String fallback) {
        try {
            if (prefs.contains(encryptedKey)) return CredentialCipher.open(prefs.getString(encryptedKey, ""));
            String legacy = prefs.getString(legacyKey, fallback);
            if (prefs.contains(legacyKey)) {
                String encrypted = CredentialCipher.seal(legacy);
                if (!prefs.edit().putString(encryptedKey, encrypted).remove(legacyKey).commit())
                    throw new IllegalStateException("Cannot save connection");
            }
            return legacy;
        } catch (Exception failure) { storageError = true; return fallback; }
    }

    public ServerConfigManager(Context context) {
        this.prefs = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public void saveCurrent(ServerConfig config) { saveCurrent(config, ""); }

    public void saveCurrent(ServerConfig config, String networkBinding) {
        if (config == null) return;
        synchronized (HISTORY_LOCK) {
            try {
                List<ServerConfig> history = readHistory();
                if (storageError) return;
                SharedPreferences.Editor editor = prefs.edit()
                    .putString(KEY_CURRENT_HOST_ID, config.getRemoteHostId())
                    .putString(KEY_CURRENT_SCHEME, config.getScheme())
                    .putString(KEY_CURRENT_HOST, config.getHost())
                    .putInt(KEY_CURRENT_PORT, config.getPort())
                    .putString(KEY_SECURE_TOKEN, CredentialCipher.seal(config.getToken())).remove(KEY_CURRENT_TOKEN)
                    .putString("connection_network_v1", networkBinding);
                writeHistory(editor, ConnectionHistory.record(config, history));
            } catch (Exception failure) { storageError = true; }
        }
    }

    public ServerConfig getCurrent() {
        synchronized (HISTORY_LOCK) {
            String host = prefs.getString(KEY_CURRENT_HOST, "");
            if (host.isEmpty()) return null;
            return new ServerConfig(prefs.getString(KEY_CURRENT_SCHEME, "http"), host,
                    prefs.getInt(KEY_CURRENT_PORT, 0), readSecret(KEY_SECURE_TOKEN, KEY_CURRENT_TOKEN, ""),
                    prefs.getString(KEY_CURRENT_HOST_ID, ""));
        }
    }

    public List<ServerConfig> getHistory() {
        synchronized (HISTORY_LOCK) {
            List<ServerConfig> previous = readHistory();
            List<ServerConfig> compact = ConnectionHistory.compact(previous);
            if (!storageError && compact.size() < previous.size()) {
                try { writeHistory(prefs.edit(), compact); }
                catch (Exception failure) { storageError = true; }
            }
            return compact;
        }
    }

    private List<ServerConfig> readHistory() {
        List<ServerConfig> list = new ArrayList<>();
        String jsonStr = readSecret(KEY_SECURE_HISTORY, KEY_HISTORY_JSON, "[]");
        try {
            JSONArray arr = new JSONArray(jsonStr);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.getJSONObject(i);
                ServerConfig cfg = new ServerConfig(
                    obj.optString("scheme", "http"), obj.optString("host", ""),
                    obj.optInt("port", 80),
                    obj.optString("token", ""), obj.optString("remoteHostId", "")
                );
                cfg.setLastConnectedAt(obj.optLong("time", System.currentTimeMillis()));
                list.add(cfg);
            }
        } catch (Exception failure) { storageError = true; }
        return list;
    }

    private void writeHistory(SharedPreferences.Editor editor, List<ServerConfig> updated) throws Exception {
        JSONArray arr = new JSONArray();
        for (ServerConfig c : updated) {
            JSONObject obj = new JSONObject();
            obj.put("remoteHostId", c.getRemoteHostId());
            obj.put("scheme", c.getScheme());
            obj.put("host", c.getHost());
            obj.put("port", c.getPort());
            obj.put("token", c.getToken());
            obj.put("time", c.getLastConnectedAt());
            arr.put(obj);
        }
        String encrypted = CredentialCipher.seal(arr.toString());
        if (!editor.putString(KEY_SECURE_HISTORY, encrypted).remove(KEY_HISTORY_JSON).commit())
            throw new IllegalStateException("Cannot save connection history");
    }

    public void clearHistory() {
        synchronized (HISTORY_LOCK) {
            prefs.edit().remove(KEY_HISTORY_JSON).remove(KEY_SECURE_HISTORY).apply();
        }
    }
}
