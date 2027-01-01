import { StrictMode, Suspense, lazy, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { TelegramProvider } from "./context/TelegramContext.jsx";
import "./styles/app.css";

const Admin = lazy(() => import("./admin/Admin.jsx"));
const RedeemPortal = lazy(() => import("./components/RedeemPortal.jsx"));
const LegalPage = lazy(() => import("./components/LegalPage.jsx"));

function resolveRoute() {
  const hash = window.location.hash || "";
  const pathname = (window.location.pathname || "/").replace(/\/+$/, "") || "/";
  if (hash.startsWith("#/admin")) return "admin";
  if (pathname.startsWith("/redeem") || hash.startsWith("#/redeem")) return "redeem";
  if (pathname === "/privacy" || hash === "#/privacy") return "privacy";
  if (pathname === "/terms" || hash === "#/terms") return "terms";
  return "store";
}

function RouteFallback() {
  return (
    <div style={{ minHeight: "100dvh", display: "grid", placeItems: "center", color: "#93a3b0" }}>
      Loading…
    </div>
  );
}

function Root() {
  const [route, setRoute] = useState(resolveRoute);

  useEffect(() => {
    const sync = () => setRoute(resolveRoute());
    window.addEventListener("hashchange", sync);
    window.addEventListener("popstate", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("popstate", sync);
    };
  }, []);

  if (route === "admin") {
    return (
      <Suspense fallback={<RouteFallback />}>
        <Admin />
      </Suspense>
    );
  }
  if (route === "redeem") {
    return (
      <TelegramProvider>
        <Suspense fallback={<RouteFallback />}>
          <RedeemPortal />
        </Suspense>
      </TelegramProvider>
    );
  }
  if (route === "privacy" || route === "terms") {
    return (
      <TelegramProvider>
        <Suspense fallback={<RouteFallback />}>
          <LegalPage mode={route} />
        </Suspense>
      </TelegramProvider>
    );
  }

  return (
    <TelegramProvider>
      <App />
    </TelegramProvider>
  );
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <Root />
  </StrictMode>
);
