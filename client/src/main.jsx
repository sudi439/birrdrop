import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import Admin from "./admin/Admin.jsx";
import RedeemPortal from "./components/RedeemPortal.jsx";
import { TelegramProvider } from "./context/TelegramContext.jsx";
import "./styles/app.css";

function resolveRoute() {
  const hash = window.location.hash || "";
  const pathname = window.location.pathname || "/";
  if (hash.startsWith("#/admin")) return "admin";
  if (pathname.startsWith("/redeem") || hash.startsWith("#/redeem")) return "redeem";
  return "store";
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

  if (route === "admin") return <Admin />;
  if (route === "redeem") return <RedeemPortal />;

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
