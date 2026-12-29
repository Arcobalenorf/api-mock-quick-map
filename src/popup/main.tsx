import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { initializeLanguage } from "../i18n";
import { App } from "./App";
import "./styles.css";

const root = document.querySelector<HTMLDivElement>("#root");

if (root === null) {
  throw new Error("Popup root element was not found.");
}

void initializeLanguage().then(() =>
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
