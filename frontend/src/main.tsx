import React from "react";
import ReactDOM from "react-dom/client";
import { HashRouter } from "react-router-dom";
import App from "./App";
import { BlockProvider, DirectoryProvider, ToastProvider, WalletProvider } from "./lib/state";
import "./styles.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <HashRouter>
      <ToastProvider>
        <BlockProvider>
          <DirectoryProvider>
            <WalletProvider>
              <App />
            </WalletProvider>
          </DirectoryProvider>
        </BlockProvider>
      </ToastProvider>
    </HashRouter>
  </React.StrictMode>
);
