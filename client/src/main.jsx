import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import Admin from "./admin/Admin.jsx";
import { TelegramProvider } from "./context/TelegramContext.jsx";
import "./styles/app.css";

const wantsAdmin = () => window.location.hash.startsWith("#/admin");

function Root() {
  const [admin, setAdmin] = useState(wantsAdmin());

  useEffect(() => {
    const onHash = () => setAdmin(wantsAdmin());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  return admin ? (
    <Admin />
  ) : (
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
