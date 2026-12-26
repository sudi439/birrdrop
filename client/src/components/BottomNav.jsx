import { CircleUser, ReceiptText, Store, Wallet } from "lucide-react";

const TABS = [
  { key: "store", label: "Store", Icon: Store },
  { key: "wallet", label: "Wallet", Icon: Wallet },
  { key: "orders", label: "Orders", Icon: ReceiptText },
  { key: "account", label: "Account", Icon: CircleUser }
];

export default function BottomNav({ active, onChange, hasActiveOrders }) {
  return (
    <nav className="bottom-nav" aria-label="Primary navigation">
      {TABS.map(({ key, label, Icon }) => {
        const on = active === key;
        return (
          <button
            key={key}
            type="button"
            className={`bn-item ${on ? "on" : ""}`}
            aria-current={on ? "page" : undefined}
            onClick={() => onChange(key)}
          >
            <span className="bn-icon">
              <Icon size={21} strokeWidth={on ? 2.2 : 1.8} aria-hidden="true" />
              {key === "orders" && hasActiveOrders && (
                <span className="bn-dot" role="img" aria-label="Orders in progress" />
              )}
            </span>
            <span className="bn-label">{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
