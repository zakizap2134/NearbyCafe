import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { ErrorNotice, Field } from "./workflow";

function statusMetaBadge(status) {
  if (!status) {
    return { label: "Checking sync…", tone: "tone-muted" };
  }
  if (!status.is_local_host) {
    return {
      label: status.meta?.last_cloud_ingest_at
        ? "Cloud Backup Active"
        : "Cloud Standby",
      tone: "tone-ok",
    };
  }
  switch (String(status.state || "").toUpperCase()) {
    case "ONLINE":
      return { label: "Online · Live Sync", tone: "tone-ok" };
    case "AUTH_ERROR":
      return { label: "Cloud Login Error", tone: "tone-bad" };
    case "RATE_LIMITED":
      return { label: "Paused (Rate Limit)", tone: "tone-warn" };
    case "RECONNECTING":
      return { label: "Reconnecting…", tone: "tone-warn" };
    case "NOT_CONFIGURED":
      return { label: "Not Linked", tone: "tone-muted" };
    default:
      return { label: "Offline · Queued", tone: "tone-warn" };
  }
}

export default function CloudSyncPanel({ token, expired, onStatusChange }) {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState("");
  const [formOpen, setFormOpen] = useState(false);

  const [cloudUrl, setCloudUrl] = useState("https://nearbycafe.infinityfreeapp.com");
  const [cloudUser, setCloudUser] = useState("");
  const [cloudPass, setCloudPass] = useState("");
  const [shopId, setShopId] = useState("nearbycafe_intramuros_01");
  const [ownerPassword, setOwnerPassword] = useState("");

  const syncFormDefaults = useCallback((nextStatus) => {
    const cfg = nextStatus?.config;
    if (!cfg) return;
    setCloudUrl(cfg.cloud_url || "https://nearbycafe.infinityfreeapp.com");
    setCloudUser(cfg.cloud_user || "");
    setShopId(cfg.shop_id || "nearbycafe_intramuros_01");
    if (
      nextStatus?.is_local_host &&
      (!cfg.configured || String(nextStatus.state || "").toUpperCase() === "AUTH_ERROR")
    ) {
      setFormOpen(true);
    }
  }, []);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await api("management/sync-status", { token });
      setStatus(next);
      onStatusChange?.(next);
      syncFormDefaults(next);
    } catch (e) {
      setError(e);
      if (e.status === 401) expired?.();
    } finally {
      setLoading(false);
    }
  }, [token, expired, onStatusChange, syncFormDefaults]);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  async function runAction(actionName, successMsg) {
    setBusy(true);
    setError(null);
    setNotice("");
    try {
      const next = await api("management/sync-action", {
        token,
        body: { action: actionName },
      });
      setStatus(next);
      onStatusChange?.(next);
      setNotice(successMsg);
    } catch (e) {
      setError(e);
      if (e.status === 401) expired?.();
    } finally {
      setBusy(false);
    }
  }

  async function saveConfig(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice("");
    try {
      const next = await api("management/sync-config", {
        token,
        body: {
          cloud_url: cloudUrl,
          cloud_user: cloudUser,
          cloud_pass: cloudPass,
          shop_id: shopId,
          owner_password: ownerPassword,
        },
      });
      setStatus(next);
      onStatusChange?.(next);
      setCloudPass("");
      setOwnerPassword("");
      setNotice("Cloud sync settings saved. Bridge reconnect queued.");
    } catch (e2) {
      setError(e2);
      if (e2.status === 401) expired?.();
    } finally {
      setBusy(false);
    }
  }

  const badge = statusMetaBadge(status);
  const lastError =
    status?.bridge?.last_error || status?.meta?.sync_last_error || "";
  const isLocal = Boolean(status?.is_local_host);
  const lastSynced = isLocal
    ? status?.bridge?.last_sync_at || status?.meta?.last_successful_sync_at || "Not yet synced"
    : status?.meta?.last_cloud_ingest_at || "Waiting for shop sync";

  return (
    <section className="panel cloud-sync-panel" aria-label="Cloud sync & backup">
      <div className="cloud-sync-header">
        <div>
          <h2>{isLocal ? "Cloud Sync & Live Backup" : "Cloud Backup & Remote POS"}</h2>
          <p className="subtle small">
            {isLocal
              ? "Automatic two-way sync with the cloud database."
              : "Connected to the shop cloud database."}
          </p>
        </div>
        <span className={`cloud-sync-pill ${badge.tone}`}>{badge.label}</span>
      </div>

      <ErrorNotice error={error} />
      {notice && (
        <p className="success" role="status">
          {notice}
        </p>
      )}

      {loading && !status ? (
        <p role="status" className="subtle">
          Checking Cloud sync status…
        </p>
      ) : (
        status && (
          <>
            <div className="cloud-sync-grid">
              <div className="cloud-sync-stat">
                <span>{isLocal ? "Pending push" : "Pending pull to shop"}</span>
                <strong>{status.outbox?.pending ?? 0}</strong>
              </div>
              <div className="cloud-sync-stat">
                <span>Failed</span>
                <strong>{status.outbox?.failed ?? 0}</strong>
              </div>
              <div className="cloud-sync-stat">
                <span>Synced / Inbox</span>
                <strong>
                  {status.outbox?.synced ?? 0} sent · {status.inbox_total ?? 0} in
                </strong>
              </div>
              <div className="cloud-sync-stat">
                <span>{isLocal ? "Last synced" : "Last shop ingest"}</span>
                <strong className="cloud-sync-time">{lastSynced}</strong>
              </div>
            </div>

            {isLocal && (
              <p className="subtle small cloud-sync-target">
                Target: <code>{status.config?.cloud_url}</code> · Cloud user:{" "}
                <strong>{status.config?.cloud_user || "Not linked"}</strong> · Shop ID:{" "}
                <code>{status.config?.shop_id}</code>
                {status.meta?.last_reconcile_summary
                  ? ` · Last mirror: ${status.meta.last_reconcile_summary}`
                  : ""}
              </p>
            )}

            {lastError && (
              <div className="cloud-sync-error" role="alert">
                <strong>Latest sync issue:</strong> {lastError}
              </div>
            )}

            {isLocal && status.recent_items?.length > 0 && (
              <div className="cloud-sync-queue-list">
                <p className="subtle small" style={{ marginBottom: 6 }}>
                  Recent queued or failed events:
                </p>
                <ul>
                  {status.recent_items.map((item) => (
                    <li key={item.id}>
                      <code>{item.entity_type}</code> · {item.status} (tries:{" "}
                      {item.attempts})
                      {item.error_message ? ` — ${item.error_message}` : ""}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="button-row cloud-sync-actions">
              {isLocal && (
                <>
                  <button
                    type="button"
                    className="primary compact-btn"
                    disabled={busy}
                    onClick={() =>
                      runAction(
                        "sync_now",
                        "Sync requested.",
                      )
                    }
                  >
                    Sync now
                  </button>
                  <button
                    type="button"
                    className="compact-btn"
                    disabled={busy}
                    onClick={() =>
                      runAction(
                        "mirror_to_cloud",
                        "Local -> Cloud mirror queued.",
                      )
                    }
                  >
                    Mirror Local → Cloud
                  </button>
                  <button
                    type="button"
                    className="compact-btn"
                    disabled={busy}
                    onClick={() =>
                      runAction(
                        "pull_from_cloud",
                        "Cloud -> Local pull queued.",
                      )
                    }
                  >
                    Pull Cloud → Local
                  </button>
                  {(status.outbox?.failed ?? 0) > 0 && (
                    <button
                      type="button"
                      className="compact-btn"
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          "retry_failed",
                          "Failed events queued for retry.",
                        )
                      }
                    >
                      Retry failed ({status.outbox.failed})
                    </button>
                  )}
                  <button
                    type="button"
                    className="compact-btn"
                    disabled={busy}
                    onClick={() => setFormOpen((open) => !open)}
                  >
                    {formOpen ? "Hide Cloud account" : "Edit Cloud account"}
                  </button>
                </>
              )}
              <button
                type="button"
                className="compact-btn"
                disabled={busy || loading}
                onClick={loadStatus}
              >
                Refresh status
              </button>
            </div>

            {isLocal && formOpen && (
              <form className="cloud-sync-form" onSubmit={saveConfig}>
                <h3>Link or update Cloud account</h3>
                <p className="subtle small">
                  Save cloud credentials to reconnect background sync.
                </p>
                <fieldset disabled={busy}>
                  <div className="cloud-sync-form-grid">
                    <Field
                      label="Cloud URL"
                      required
                      value={cloudUrl}
                      onChange={(e) => setCloudUrl(e.target.value)}
                      placeholder="https://nearbycafe.infinityfreeapp.com"
                    />
                    <Field
                      label="Shop ID"
                      required
                      value={shopId}
                      onChange={(e) => setShopId(e.target.value)}
                      placeholder="nearbycafe_intramuros_01"
                    />
                    <Field
                      label="Cloud Owner username or email"
                      required
                      value={cloudUser}
                      onChange={(e) => setCloudUser(e.target.value)}
                    />
                    <Field
                      label="Cloud Owner password"
                      type="password"
                      autoComplete="new-password"
                      required={!status.config?.has_password}
                      placeholder={
                        status.config?.has_password
                          ? "Leave blank to keep saved password"
                          : "Enter Cloud Owner password"
                      }
                      value={cloudPass}
                      onChange={(e) => setCloudPass(e.target.value)}
                    />
                  </div>
                  <Field
                    label="Current local Owner password"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={ownerPassword}
                    onChange={(e) => setOwnerPassword(e.target.value)}
                  />
                  <div className="button-row">
                    <button className="primary" type="submit">
                      Save Cloud credentials & reconnect
                    </button>
                  </div>
                </fieldset>
              </form>
            )}
          </>
        )
      )}
    </section>
  );
}
