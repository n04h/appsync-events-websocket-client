import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReconnectingWebSocket from "reconnecting-websocket";
import { SignatureV4 } from "@aws-sdk/signature-v4";
import { HttpRequest } from "@aws-sdk/protocol-http";
import { Sha256 } from "@aws-crypto/sha256-js";

type AuthMode = "API_KEY" | "IAM" | "COGNITO_ID_TOKEN";

type RealtimeEndpoint = {
  url: URL;
  hostHeader: string;
  httpUrl: URL;
};

type ConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "error";

type LogEntry = {
  id: string;
  direction: "in" | "out";
  message: string;
  raw: unknown;
  timestamp: string;
};

const base64Url = (input: string): string => {
  return btoa(input).replace(/=+$/u, "").replace(/\+/gu, "-").replace(/\//gu, "_");
};

const nowLabel = () => new Date().toLocaleTimeString("ja-JP", { hour12: false });

const App: React.FC = () => {
  const [apiUrl, setApiUrl] = useState("");
  const [region, setRegion] = useState("");
  const [authMode, setAuthMode] = useState<AuthMode>("API_KEY");
  const [apiKey, setApiKey] = useState("");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [sessionToken, setSessionToken] = useState("");
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>("disconnected");
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const socketRef = useRef<ReconnectingWebSocket | null>(null);
  const shouldReconnectRef = useRef(true);
  const [lastError, setLastError] = useState<string>("");
  const [idToken, setIdToken] = useState("");
  const [websocketUrl, setWebsocketUrl] = useState("");
  const [messageToSend, setMessageToSend] = useState("{}");
  const [subscribeChannel, setSubscribeChannel] = useState("/news");
  const [subscriptionIdInput, setSubscriptionIdInput] = useState("");
  const [unsubscribeId, setUnsubscribeId] = useState("");
  const [publishChannel, setPublishChannel] = useState("/news");
  const [publishEvents, setPublishEvents] = useState('["\\"Breaking news!\\""]');
  const [hasConnectionAck, setHasConnectionAck] = useState(false);

  useEffect(() => {
    const targetEndpoint = websocketUrl || apiUrl;
    if (!targetEndpoint) {
      return;
    }

    try {
      const url = new URL(targetEndpoint);
      const segments = url.hostname.split(".");
      const index = segments.findIndex((segment) => segment === "amazonaws");
      if (index > 0) {
        const maybeRegion = segments[index - 1];
        if (maybeRegion && maybeRegion !== region) {
          setRegion(maybeRegion);
        }
      }
    } catch {
      // no-op
    }
  }, [apiUrl, region, websocketUrl]);

  const realtimeEndpoint = useMemo<RealtimeEndpoint | null>(() => {
    const buildFromPair = (ws: URL, httpCandidate?: URL | null) => {
      if (ws.protocol !== "wss:" && ws.protocol !== "ws:") {
        throw new Error("WebSocket URLの形式が不正です。");
      }
      if (!ws.pathname) {
        ws.pathname = "/";
      }
      const httpUrl = httpCandidate
        ?? (() => {
          const httpHost = ws.host.includes("appsync-realtime-api")
            ? ws.host.replace("appsync-realtime-api", "appsync-api")
            : ws.host;
          const httpPath = ws.pathname.endsWith("/realtime")
            ? ws.pathname.slice(0, -"/realtime".length) || "/"
            : ws.pathname;
          const fallback = new URL(ws.toString());
          fallback.protocol = "https:";
          fallback.host = httpHost;
          fallback.pathname = httpPath || "/";
          fallback.search = "";
          return fallback;
        })();
      return {
        url: ws,
        hostHeader: ws.host,
        httpUrl
      };
    };

    if (websocketUrl) {
      try {
        const ws = new URL(websocketUrl);
        const httpCandidate = apiUrl ? (() => {
          try {
            return new URL(apiUrl);
          } catch {
            return null;
          }
        })() : null;
        return buildFromPair(ws, httpCandidate);
      } catch {
        return null;
      }
    }

    if (apiUrl) {
      try {
        const http = new URL(apiUrl);
        if (!http.protocol.startsWith("http")) {
          throw new Error("HTTPエンドポイントの形式が不正です。");
        }
        const realtimeHost = http.hostname.replace("appsync-api", "appsync-realtime-api");
        const ws = new URL(`wss://${realtimeHost}${http.pathname.endsWith("/realtime") ? http.pathname : `${http.pathname.replace(/\/$/, "")}/realtime`}`);
        return buildFromPair(ws, http);
      } catch {
        return null;
      }
    }

    return null;
  }, [apiUrl, websocketUrl]);

  const appendLog = useCallback((entry: Omit<LogEntry, "id">) => {
    setLogs((previous) => [
      {
        id: crypto.randomUUID(),
        ...entry
      },
      ...previous
    ]);
  }, []);

  const closeSocket = useCallback(
    (code?: number, reason?: string, keepReconnecting = false) => {
      shouldReconnectRef.current = keepReconnecting;
      const socket = socketRef.current;
      if (socket) {
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close(code, reason);
        } else {
          socket.close();
        }
      }
      socketRef.current = null;
      if (!keepReconnecting) {
        setConnectionStatus("disconnected");
      }
    },
    []
  );

  const buildHeaders = useCallback(async (): Promise<{
    header: Record<string, string>;
    payload: Record<string, unknown>;
  }> => {
    if (!realtimeEndpoint) {
      throw new Error("WebSocketエンドポイントを確認してください。");
    }

    const { url, hostHeader, httpUrl } = realtimeEndpoint;
    const baseHeader: Record<string, string> = {
      host: httpUrl.host
    };

    if (authMode === "API_KEY") {
      if (!apiKey) {
        throw new Error("APIキーを入力してください。");
      }
      return {
        header: { ...baseHeader, "x-api-key": apiKey },
        payload: {}
      };
    }

    if (authMode === "COGNITO_ID_TOKEN") {
      if (!idToken) {
        throw new Error("CognitoのIDトークンを入力してください。");
      }
      return {
        header: { ...baseHeader, Authorization: idToken },
        payload: {}
      };
    }

    if (!accessKeyId || !secretAccessKey || !region) {
      throw new Error("IAM認証にはリージョンとアクセスキー情報が必要です。");
    }

    const signer = new SignatureV4({
      credentials: {
        accessKeyId,
        secretAccessKey,
        sessionToken: sessionToken || undefined
      },
      region,
      service: "appsync",
      sha256: Sha256
    });

    const httpRequest = new HttpRequest({
      method: "POST",
      protocol: "https:",
      hostname: httpUrl.host,
      path: httpUrl.pathname || "/",
      headers: {
        host: httpUrl.host,
        "content-type": "application/json; charset=utf-8"
      }
    });

    const signed = await signer.sign(httpRequest);
    const headers = signed.headers;

    const authorization = headers["authorization"] ?? headers["Authorization"];
    const amzDate = headers["x-amz-date"] ?? headers["X-Amz-Date"];
    const securityToken = headers["x-amz-security-token"] ?? headers["X-Amz-Security-Token"];

    if (!authorization || !amzDate) {
      throw new Error("IAM認証ヘッダーの生成に失敗しました。");
    }

    const header = {
      ...baseHeader,
      Authorization: authorization,
      "X-Amz-Date": amzDate,
      ...(securityToken ? { "X-Amz-Security-Token": securityToken } : {})
    };

    return {
      header,
      payload: {}
    };
  }, [accessKeyId, apiKey, authMode, idToken, realtimeEndpoint, region, secretAccessKey, sessionToken]);

  const buildWebSocketUrl = useCallback(() => {
    if (!realtimeEndpoint) {
      throw new Error("WebSocketエンドポイントを確認してください。");
    }

    const connectionUrl = new URL(realtimeEndpoint.url.toString());
    connectionUrl.protocol = "wss:";
    return connectionUrl.toString();
  }, [realtimeEndpoint]);

  const handleConnect = useCallback(async () => {
    try {
      setLastError("");
      if (!realtimeEndpoint) {
        throw new Error("WebSocketエンドポイントの形式を確認してください。");
      }
      setHasConnectionAck(false);
      if (socketRef.current) {
        closeSocket(1000, "reconnect", true);
      }
      setConnectionStatus("connecting");
      shouldReconnectRef.current = true;
      const { header, payload } = await buildHeaders();
      const websocketUrl = buildWebSocketUrl();
      const authProtocol = `header-${base64Url(JSON.stringify(header))}`;
      const protocols = [authProtocol, "aws-appsync-event-ws"];
      const WebSocketImpl = typeof window !== "undefined" ? window.WebSocket : WebSocket;
      const socket = new ReconnectingWebSocket(websocketUrl, protocols, {
        WebSocket: WebSocketImpl,
        connectionTimeout: 5000,
        maxRetries: Infinity,
        startClosed: false,
        minReconnectionDelay: 2000,
        maxReconnectionDelay: 15000,
        shouldReconnect: () => shouldReconnectRef.current
      });
      socketRef.current = socket;

      socket.addEventListener("open", () => {
        setConnectionStatus("connected");
        appendLog({
          direction: "out",
          message: "connected",
          raw: {
            headers: header,
            payload
          },
          timestamp: nowLabel()
        });
        socket.send(
          JSON.stringify({
            type: "connection_init"
          })
        );
        appendLog({
          direction: "out",
          message: "connection_init",
          raw: {
            type: "connection_init"
          },
          timestamp: nowLabel()
        });
      });

      socket.addEventListener("message", (event) => {
        try {
          const data = JSON.parse(event.data as string);
          if (data.type === "connection_ack") {
            setHasConnectionAck(true);
          }
          appendLog({
            direction: "in",
            message: data.type ?? "message",
            raw: data,
            timestamp: nowLabel()
          });
        } catch (error) {
          appendLog({
            direction: "in",
            message: "raw",
            raw: event.data,
            timestamp: nowLabel()
          });
        }
      });

      socket.addEventListener("error", (event) => {
        console.error(event);
        setConnectionStatus("error");
        setHasConnectionAck(false);
        setLastError("WebSocketエラーが発生しました。ブラウザのコンソールも確認してください。");
      });

      socket.addEventListener("close", (event) => {
        socketRef.current = null;
        setHasConnectionAck(false);
        appendLog({
          direction: "in",
          message: `closed (${event.code})`,
          raw: {
            reason: event.reason,
            wasClean: event.wasClean
          },
          timestamp: nowLabel()
        });
        if (shouldReconnectRef.current) {
          setConnectionStatus("connecting");
        } else {
          setConnectionStatus("disconnected");
        }
      });
    } catch (error) {
      setConnectionStatus("error");
      setLastError((error as Error).message);
    }
  }, [appendLog, buildHeaders, buildWebSocketUrl, closeSocket, realtimeEndpoint]);

  const handleDisconnect = useCallback(() => {
    shouldReconnectRef.current = false;
    setHasConnectionAck(false);
    closeSocket(1000, "manual close");
  }, [closeSocket]);

  const handleSendMessage = useCallback(() => {
    if (!socketRef.current || socketRef.current.readyState !== WebSocket.OPEN) {
      setLastError("WebSocketが接続済みであることを確認してください。");
      return;
    }
    if (!hasConnectionAck) {
      setLastError("connection_ack 受信後に操作してください。");
      return;
    }

    const trimmed = messageToSend.trim();
    if (!trimmed) {
      setLastError("送信メッセージを入力してください。");
      return;
    }

    socketRef.current.send(trimmed);

    let raw: unknown = trimmed;
    try {
      raw = JSON.parse(trimmed);
    } catch {
      raw = trimmed;
    }

    appendLog({
      direction: "out",
      message: "send",
      raw,
      timestamp: nowLabel()
    });
    setLastError("");
  }, [appendLog, hasConnectionAck, messageToSend]);

  const ensureSocketReady = useCallback(() => {
    if (!socketRef.current || socketRef.current.readyState !== WebSocket.OPEN) {
      setLastError("WebSocketが接続済みであることを確認してください。");
      return false;
    }
    if (!hasConnectionAck) {
      setLastError("connection_ack 受信後に操作してください。");
      return false;
    }
    return true;
  }, [hasConnectionAck]);

  const handleSubscribe = useCallback(async () => {
    if (!ensureSocketReady()) {
      return;
    }

    const channel = subscribeChannel.trim();
    if (!channel) {
      setLastError("サブスクライブするチャネルを入力してください。");
      return;
    }

    try {
      const { header: authorization } = await buildHeaders();
      const id = subscriptionIdInput.trim() || crypto.randomUUID();
      const message = {
        id,
        type: "subscribe",
        channel,
        authorization
      };
      socketRef.current?.send(JSON.stringify(message));
      appendLog({
        direction: "out",
        message: "subscribe",
        raw: message,
        timestamp: nowLabel()
      });
      setSubscriptionIdInput(id);
      setUnsubscribeId(id);
      setLastError("");
    } catch (error) {
      setLastError(`サブスクライブ用認証情報の生成に失敗しました: ${(error as Error).message}`);
    }
  }, [appendLog, buildHeaders, ensureSocketReady, subscribeChannel, subscriptionIdInput]);

  const handleUnsubscribe = useCallback(() => {
    if (!ensureSocketReady()) {
      return;
    }

    const id = (unsubscribeId || subscriptionIdInput).trim();
    if (!id) {
      setLastError("サブスクライブIDを入力してください。");
      return;
    }

    const message = {
      id,
      type: "unsubscribe"
    };
    socketRef.current?.send(JSON.stringify(message));
    appendLog({
      direction: "out",
      message: "unsubscribe",
      raw: message,
      timestamp: nowLabel()
    });
    setLastError("");
  }, [appendLog, ensureSocketReady, subscriptionIdInput, unsubscribeId]);

  const handlePublish = useCallback(async () => {
    if (!ensureSocketReady()) {
      return;
    }

    const channel = publishChannel.trim();
    if (!channel) {
      setLastError("パブリッシュするチャネルを入力してください。");
      return;
    }

    let events: string[];
    try {
      const parsed = JSON.parse(publishEvents.trim() || "[]");
      if (!Array.isArray(parsed)) {
        throw new Error("配列で指定してください。");
      }
      events = parsed.map((item) => (typeof item === "string" ? item : JSON.stringify(item)));
      if (events.length === 0) {
        throw new Error("少なくとも1件のイベントを指定してください。");
      }
    } catch (error) {
      setLastError(`イベントデータの解析に失敗しました: ${(error as Error).message}`);
      return;
    }

    try {
      const { header: authorization } = await buildHeaders();
      const message = {
        type: "publish",
        channel,
        authorization,
        events
      };
      socketRef.current?.send(JSON.stringify(message));
      appendLog({
        direction: "out",
        message: "publish",
        raw: message,
        timestamp: nowLabel()
      });
      setLastError("");
    } catch (error) {
      setLastError(`パブリッシュ用認証情報の生成に失敗しました: ${(error as Error).message}`);
    }
  }, [appendLog, buildHeaders, ensureSocketReady, publishChannel, publishEvents]);

  const isConnected = connectionStatus === "connected";
  const isConnecting = connectionStatus === "connecting";

  return (
    <div style={{ maxWidth: 960, margin: "0 auto" }}>
      <h1>AppSync Events WebSocket検証ツール</h1>
      <p>AppSync EventsのWebSocket接続と認証をブラウザから手動検証するためのシンプルなツールです。</p>

      <section style={{ marginBottom: 24 }}>
        <h2>接続設定</h2>
        <div style={{ display: "grid", gap: 12 }}>
          <label>
            <span>WebSocketエンドポイント (wss://...)</span>
            <input
              type="text"
              placeholder="wss://ws.dev.example.com/event/realtime"
              value={websocketUrl}
              onChange={(event) => setWebsocketUrl(event.target.value)}
              style={{ width: "100%" }}
            />
          </label>

          <label>
            <span>イベントAPIエンドポイント (任意、HTTPS)</span>
            <input
              type="text"
              placeholder="https://xxxxxx.appsync-api.ap-northeast-1.amazonaws.com/event"
              value={apiUrl}
              onChange={(event) => setApiUrl(event.target.value)}
              style={{ width: "100%" }}
            />
          </label>

          <label>
            <span>リージョン</span>
            <input
              type="text"
              placeholder="ap-northeast-1"
              value={region}
              onChange={(event) => setRegion(event.target.value)}
              style={{ width: "100%" }}
            />
          </label>

          <label>
            <span>認証方式</span>
            <select value={authMode} onChange={(event) => setAuthMode(event.target.value as AuthMode)}>
              <option value="API_KEY">API_KEY</option>
              <option value="IAM">IAM (SigV4)</option>
              <option value="COGNITO_ID_TOKEN">Cognito IDトークン</option>
            </select>
          </label>

          {authMode === "API_KEY" ? (
            <label>
              <span>AppSync APIキー</span>
              <input
                type="password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                style={{ width: "100%" }}
              />
            </label>
          ) : authMode === "IAM" ? (
            <div style={{ display: "grid", gap: 12 }}>
              <label>
                <span>AWS Access Key ID</span>
                <input
                  type="text"
                  value={accessKeyId}
                  onChange={(event) => setAccessKeyId(event.target.value)}
                  style={{ width: "100%" }}
                />
              </label>
              <label>
                <span>AWS Secret Access Key</span>
                <input
                  type="password"
                  value={secretAccessKey}
                  onChange={(event) => setSecretAccessKey(event.target.value)}
                  style={{ width: "100%" }}
                />
              </label>
              <label>
                <span>AWS Session Token (任意、STS利用時)</span>
                <input
                  type="text"
                  value={sessionToken}
                  onChange={(event) => setSessionToken(event.target.value)}
                  style={{ width: "100%" }}
                />
              </label>
            </div>
          ) : (
            <label>
              <span>Cognito IDトークン</span>
              <input
                type="text"
                value={idToken}
                onChange={(event) => setIdToken(event.target.value)}
                style={{ width: "100%" }}
              />
            </label>
          )}

          <div>
            <button
              onClick={handleConnect}
              disabled={isConnecting || isConnected || !realtimeEndpoint}
              style={{ marginRight: 8 }}
            >
              接続
            </button>
            <button onClick={handleDisconnect} disabled={!isConnected && !isConnecting} style={{ marginRight: 8 }}>
              切断
            </button>
          </div>
          <div>状態: {connectionStatus}</div>
          <div>connection_ack: {hasConnectionAck ? "受信済" : "未受信"}</div>
          {lastError && <div style={{ color: "#b91c1c" }}>エラー: {lastError}</div>}
        </div>
      </section>

      <section style={{ marginBottom: 24 }}>
        <h2>サブスクライブ操作</h2>
        <div style={{ display: "grid", gap: 12 }}>
          <label>
            <span>チャネル</span>
            <input
              type="text"
              placeholder="/news"
              value={subscribeChannel}
              onChange={(event) => setSubscribeChannel(event.target.value)}
              style={{ width: "100%" }}
            />
          </label>
          <label>
            <span>サブスクライブID (任意)</span>
            <input
              type="text"
              placeholder="未入力時は自動生成"
              value={subscriptionIdInput}
              onChange={(event) => setSubscriptionIdInput(event.target.value)}
              style={{ width: "100%" }}
            />
          </label>
          <div>
            <button onClick={handleSubscribe} disabled={!isConnected || !hasConnectionAck} style={{ marginRight: 8 }}>
              サブスクライブ
            </button>
            <button onClick={handleUnsubscribe} disabled={!isConnected || !hasConnectionAck}>
              サブスクライブ解除
            </button>
          </div>
          <label>
            <span>解除対象のサブスクライブID</span>
            <input
              type="text"
              placeholder="解除対象のID"
              value={unsubscribeId}
              onChange={(event) => setUnsubscribeId(event.target.value)}
              style={{ width: "100%" }}
            />
          </label>
        </div>
      </section>

      <section style={{ marginBottom: 24 }}>
        <h2>イベント送信</h2>
        <div style={{ display: "grid", gap: 12 }}>
          <label>
            <span>チャネル</span>
            <input
              type="text"
              placeholder="/news"
              value={publishChannel}
              onChange={(event) => setPublishChannel(event.target.value)}
              style={{ width: "100%" }}
            />
          </label>
          <label>
            <span>イベント配列 (JSON文字列の配列)</span>
            <textarea
              rows={4}
              value={publishEvents}
              onChange={(event) => setPublishEvents(event.target.value)}
              style={{ width: "100%", fontFamily: "Menlo, Consolas, monospace" }}
            />
          </label>
          <div>
            <button onClick={handlePublish} disabled={!isConnected || !hasConnectionAck}>
              イベント送信
            </button>
          </div>
        </div>
      </section>

      <section style={{ marginBottom: 24 }}>
        <h2>メッセージ送信</h2>
        <textarea
          rows={6}
          value={messageToSend}
          onChange={(event) => setMessageToSend(event.target.value)}
          style={{ width: "100%", fontFamily: "Menlo, Consolas, monospace" }}
        />
        <div style={{ marginTop: 8 }}>
          <button onClick={handleSendMessage} disabled={!isConnected || !hasConnectionAck}>
            送信
          </button>
        </div>
      </section>

      <section>
        <h2>ログ</h2>
        <div
          style={{
            border: "1px solid #cbd5f5",
            background: "#ffffff",
            borderRadius: 8,
            padding: 12,
            maxHeight: 360,
            overflowY: "auto"
          }}
        >
          {logs.length === 0 ? (
            <p style={{ margin: 0 }}>ログはまだありません。</p>
          ) : (
            logs.map((log) => (
              <details key={log.id} style={{ marginBottom: 8 }}>
                <summary>
                  [{log.timestamp}] {log.direction === "out" ? "⇢" : "⇠"} {log.message}
                </summary>
                <pre style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", margin: 0 }}>
                  {JSON.stringify(log.raw, null, 2)}
                </pre>
              </details>
            ))
          )}
        </div>
      </section>
    </div>
  );
};

export default App;
