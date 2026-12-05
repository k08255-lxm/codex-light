package com.codexlight.android;

import java.util.ArrayList;
import java.util.List;

final class ConnectionHistory {
    static List<ServerConfig> record(ServerConfig connected, List<ServerConfig> previous) {
        List<ServerConfig> ordered = new ArrayList<>(previous.size() + 1);
        ordered.add(connected);
        ordered.addAll(previous);
        return compact(ordered);
    }

    // History has always been saved newest successful connection first, even if the clock changes.
    static List<ServerConfig> compact(List<ServerConfig> ordered) {
        List<ServerConfig> result = new ArrayList<>();
        for (ServerConfig candidate : ordered) {
            boolean replaced = false;
            for (ServerConfig newer : result) {
                if (candidate.sameRoute(newer) || (candidate.getRemoteHostId().isEmpty()
                        && candidate.origin().equals(newer.origin()) && candidate.getToken().equals(newer.getToken()))) {
                    replaced = true;
                    break;
                }
            }
            if (!replaced) result.add(candidate);
            if (result.size() == 8) break;
        }
        return result;
    }

    static String deviceLabel(ServerConfig selected, List<ServerConfig> history) {
        String id = selected.getRemoteHostId();
        if (id.isEmpty()) return "旧连接 · 未记录电脑 ID";
        String prefix = id.substring(0, 8);
        for (ServerConfig other : history) {
            if (other.origin().equals(selected.origin()) && !other.getRemoteHostId().equals(id)
                    && other.getRemoteHostId().startsWith(prefix)) return "电脑 ID " + id;
        }
        return "电脑 ID " + prefix;
    }
}
