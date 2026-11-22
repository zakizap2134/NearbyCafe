import { useEffect, useState } from "react";
import { api } from "../api";
import Brand from "./Brand";
export const money = (value) =>
  new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" }).format(
    Number(value ?? 0),
  );
export const variantLabel = (v, products = []) =>
  `${v.product_name ?? products.find((p) => Number(p.id) === Number(v.product_id))?.name ?? "Drink"} ${v.size}${v.temperature === "NA" ? "" : ` ${v.temperature}`}`;
export const productImageUrl = (filename) =>
  filename
    ? `${import.meta.env.BASE_URL}api/index.php?route=product/image&file=${encodeURIComponent(filename)}`
    : "";
export const PAYMENT_METHODS = [
  { code: "CASH", label: "Cash" },
  { code: "GCASH", label: "GCash" },
  { code: "MAYA", label: "Maya" },
  { code: "CARD_QR", label: "QR Ph / Card" },
];
export const paymentMethodLabel = (method) => {
  const code = String(method || "CASH").toUpperCase();
  return PAYMENT_METHODS.find((m) => m.code === code)?.label || code;
};
/**
 * Derive a deterministic 6-character uppercase alphanumeric Order Code
 * from a sale's UUID transaction_key so Local and Cloud display identical #XXXXXX codes.
 */
export function orderCode(saleOrKey) {
  const raw =
    typeof saleOrKey === "string"
      ? saleOrKey
      : saleOrKey?.order_code ||
        saleOrKey?.transaction_key ||
        saleOrKey?.key ||
        "";
  const clean = String(raw)
    .replace(/[^a-zA-Z0-9]/g, "")
    .toUpperCase();
  if (clean.length >= 6) return clean.slice(0, 6);
  if (clean.length > 0) return clean;
  const fallback =
    typeof saleOrKey === "object" && saleOrKey
      ? (saleOrKey.id ?? saleOrKey.sale_id)
      : null;
  return fallback != null && fallback !== "" ? String(fallback) : "------";
}
export function ErrorNotice({ error }) {
  return (
    error && (
      <div className="error" role="alert">
        <strong>{error.message}</strong>
        {error.reference && <small>Support reference: {error.reference}</small>}
      </div>
    )
  );
}
export function Field({ label, children, ...props }) {
  return (
    <label>
      {label}
      {children ?? <input {...props} />}
    </label>
  );
}
export function Select({ label, children, ...props }) {
  return (
    <label>
      {label}
      <select aria-label={label} {...props}>
        {children}
      </select>
    </label>
  );
}
export function Receipt({ sale, onVoid, onReloadItems, onPrint, onClose }) {
  if (!sale) return null;
  const code = orderCode(sale);
  const isVoided = sale.status === "voided";
  const payMethod = String(sale.payment_method || "CASH").toUpperCase();
  const payLabel = paymentMethodLabel(payMethod);
  return (
    <section
      className={`panel receipt${isVoided ? " receipt-voided" : ""}`}
      aria-label="Sale receipt"
    >
      <Brand compact />
      <div className="section-heading">
        <h2>Sale #{code} confirmed</h2>
        <div className="button-row">
          {isVoided && <span className="pill pill-voided">VOIDED</span>}
          <span className="pill">{payLabel}</span>
          {onClose && (
            <button
              type="button"
              className="compact-btn no-print"
              onClick={onClose}
            >
              Close receipt
            </button>
          )}
        </div>
      </div>
      <p className="subtle">
        {sale.sale_at} · Manila time
        {sale.cashier_name ? ` · Cashier: ${sale.cashier_name}` : ""}
        {sale.payment_reference ? ` · ${payLabel} Ref #${sale.payment_reference}` : ""}
      </p>
      {isVoided && (
        <div className="void-banner">
          <strong>Order Voided</strong>
          <p>
            Reason: {sale.void_reason || "Voided by owner"}
            {sale.voided_at ? ` · ${sale.voided_at}` : ""}
            {sale.voided_by_name ? ` · Authorized by ${sale.voided_by_name}` : ""}
          </p>
        </div>
      )}
      {sale.customer_name && (
        <div className="receipt-customer-note">
          <span className="subtle">Customer / Cup Note: </span>
          <strong>{sale.customer_name}</strong>
        </div>
      )}
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Item</th>
              <th>Qty</th>
              <th>Price</th>
            </tr>
          </thead>
          <tbody>
            {(sale.items ?? []).map((line, i) => (
              <tr key={i}>
                <td>{line.variant_label}</td>
                <td>{line.qty}</td>
                <td>{money(line.line_gross)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="sale-totals">
        {[
          ...(sale.customer_name ? [["Customer / Note", sale.customer_name, true]] : []),
          ["Payment Method", sale.payment_reference ? `${payLabel} (Ref #${sale.payment_reference})` : payLabel, true],
          ["VATable Sales", sale.total_net, false],
          ["VAT (12%)", sale.total_vat, false],
          ["VAT-Exempt", "0", false],
          ["Zero-Rated", "0", false],
          ["Total", sale.total_gross, false, true],
          [payMethod === "CASH" ? "Cash received" : `${payLabel} amount`, sale.cash_received, false],
          ["Change", sale.change_due, false],
        ].map(([name, value, isText, isMainTotal]) => (
          <div key={name} className={isMainTotal ? "sale-total-highlight" : undefined}>
            <dt>{name}</dt>
            <dd>{isText ? value : money(value)}</dd>
          </div>
        ))}
      </dl>
      <div className="receipt-print-footer">
        <p>Thank you for visiting Nearby Café!</p>
        <small>Good coffee, always nearby. · Please keep this receipt.</small>
      </div>
      <div className="button-row receipt-actions no-print">
        {onPrint && (
          <button type="button" onClick={onPrint}>
            Print receipt
          </button>
        )}
        {!isVoided && onVoid && (
          <button
            type="button"
            className="danger"
            onClick={() => onVoid(sale)}
          >
            Void order #{code}
          </button>
        )}
        {isVoided && onReloadItems && (
          <button type="button" onClick={() => onReloadItems(sale)}>
            Load items into current order
          </button>
        )}
      </div>
      <p className="subtle receipt-note">
        Nearby Café · Sale Summary
      </p>
    </section>
  );
}
export function OrderSuccessModal({
  sale,
  cashierName,
  onClose,
  onPrint,
  onVoid,
}) {
  useEffect(() => {
    if (!sale) return;
    function onKey(e) {
      if (e.key === "Enter" || e.key === "Escape" || e.key === " ") {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sale, onClose]);
  if (!sale) return null;
  const code = orderCode(sale);
  const payMethod = String(sale.payment_method || "CASH").toUpperCase();
  const payLabel = paymentMethodLabel(payMethod);
  return (
    <div
      className="order-success-overlay no-print"
      role="dialog"
      aria-modal="true"
      aria-label="Order registered successfully"
      onClick={onClose}
    >
      <div
        className="panel order-success-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="order-success-header">
          <span className="order-success-badge" aria-hidden="true">
            ✓
          </span>
          <div>
            <p className="eyebrow">CHECKOUT COMPLETE · {payLabel.toUpperCase()}</p>
            <h2>Order Registered Successfully</h2>
            <h3 className="order-success-subhead">
              Sale #{code} confirmed ({payLabel}
              {sale.payment_reference ? ` · Ref #${sale.payment_reference}` : ""})
            </h3>
            <p className="subtle">
              {sale.sale_at} · {sale.cashier_name || cashierName || "Staff"}
            </p>
            {sale.customer_name && (
              <div className="order-customer-banner">
                <span aria-hidden="true">🏷️</span>
                <span>
                  Customer / Note: <strong>{sale.customer_name}</strong>
                </span>
              </div>
            )}
          </div>
        </div>
        <div className="order-success-cash-grid">
          <div className="order-cash-box">
            <span>Total</span>
            <strong>{money(sale.total_gross)}</strong>
          </div>
          <div className="order-cash-box">
            <span>{payMethod === "CASH" ? "Cash Tendered" : `${payLabel} Paid`}</span>
            <strong>{money(sale.cash_received)}</strong>
          </div>
          <div className="order-cash-box highlight">
            <span>Change Due</span>
            <strong>{money(sale.change_due)}</strong>
          </div>
        </div>
        <div className="order-success-items">
          <h3>Items ({sale.items?.reduce((n, l) => n + Number(l.qty), 0) ?? 0})</h3>
          <ul>
            {sale.items?.map((line, i) => (
              <li key={i}>
                <span>
                  <strong>{line.qty}×</strong> {line.variant_label}
                </span>
                <strong>{money(line.line_gross)}</strong>
              </li>
            ))}
          </ul>
        </div>
        <div className="button-row order-success-actions">
          <button type="button" className="primary" onClick={onClose}>
            New Order (Enter)
          </button>
          {onPrint && (
            <button type="button" onClick={onPrint}>
              Print / View Receipt
            </button>
          )}
          {onVoid && sale.status !== "voided" && (
            <button
              type="button"
              className="danger"
              onClick={() => onVoid(sale)}
            >
              Void / Modify Order
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
const VOID_PRESETS = [
  "Wrong customer selection",
  "Customer cancelled before brewing",
  "Spilled / Damaged during preparation",
  "Incorrect quantity or size entered",
];
export function VoidSaleModal({
  sale,
  user,
  token,
  allowReload = false,
  onClose,
  onVoided,
}) {
  const [reason, setReason] = useState("Wrong customer selection"),
    [restoreStock, setRestoreStock] = useState("1"),
    [ownerPassword, setOwnerPassword] = useState(""),
    [reloadToBasket, setReloadToBasket] = useState(allowReload),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(null);
  if (!sale) return null;
  const code = orderCode(sale);
  const isOwner = user?.role === "OWNER";
  async function handleSubmit(e) {
    e.preventDefault();
    if (busy) return;
    if (!isOwner && !ownerPassword.trim()) {
      setError(
        new Error(
          "Owner password is required to authorize voiding this order.",
        ),
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = {
        sale_id: sale.id,
        transaction_key: sale.transaction_key,
        reason: reason.trim(),
        restore_stock: restoreStock === "1",
        ...(ownerPassword ? { owner_password: ownerPassword } : {}),
      };
      const updated = await api("sales/void", { token, body });
      onVoided(updated, reloadToBasket);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      className="order-success-overlay no-print"
      role="dialog"
      aria-label={`Void sale #${code}`}
    >
      <div className="panel order-success-dialog void-dialog">
        <div className="section-heading">
          <div>
            <p className="eyebrow">OWNER AUTHORIZATION</p>
            <h2>Void Order #{code}</h2>
          </div>
          <span className="pill">{money(sale.total_gross)}</span>
        </div>
        <p className="subtle">
          Voided orders are excluded from shift totals and logged in the audit
          trail.
        </p>
        <ErrorNotice error={error} />
        <form onSubmit={handleSubmit}>
          <fieldset disabled={busy}>
            <div className="void-presets">
              {VOID_PRESETS.map((preset) => (
                <button
                  type="button"
                  key={preset}
                  className={reason === preset ? "primary" : ""}
                  onClick={() => setReason(preset)}
                >
                  {preset}
                </button>
              ))}
            </div>
            <Field
              label="Void reason"
              required
              maxLength={200}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Explain why this order is being voided"
            />
            <Select
              label="Stock handling"
              value={restoreStock}
              onChange={(e) => setRestoreStock(e.target.value)}
            >
              <option value="1">
                Return ingredients to stock (drink not prepared yet)
              </option>
              <option value="0">
                Keep stock deducted as waste (drink already prepared / spoiled)
              </option>
            </Select>
            {allowReload && (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={reloadToBasket}
                  onChange={(e) => setReloadToBasket(e.target.checked)}
                />
                <span>
                  Load items back into Current Order to modify and re-ring
                </span>
              </label>
            )}
            <Field
              label={
                isOwner
                  ? "Owner password (optional confirmation)"
                  : "Owner password (required to authorize void)"
              }
              type="password"
              required={!isOwner}
              maxLength={72}
              value={ownerPassword}
              onChange={(e) => setOwnerPassword(e.target.value)}
              placeholder="Enter Owner password"
            />
            {!isOwner && (
              <p className="subtle" style={{ margin: "4px 0 12px", fontSize: "12px" }}>
                Baristas cannot void orders alone. An owner or manager must enter their password to authorize this action.
              </p>
            )}
            <div className="button-row">
              <button type="button" onClick={onClose} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="danger" disabled={busy}>
                {busy ? "Voiding order…" : `Confirm Void #${code}`}
              </button>
            </div>
          </fieldset>
        </form>
      </div>
    </div>
  );
}
