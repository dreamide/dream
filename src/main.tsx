import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { AppErrorBoundary } from "./components/app-error-boundary";
import { reattachChatStreams } from "./components/ide/chat/chat-runtime";
import { watchCommitMessageWarming } from "./components/ide/git-commit-warming";
import { bindWorkspaceRecovery } from "./components/ide/ide-store";
import "./app/globals.css";
import { startConnectionRuntime } from "./lib/connections/runtime";

bindWorkspaceRecovery(reattachChatStreams);
watchCommitMessageWarming();

startConnectionRuntime();

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Root element not found");
}

createRoot(rootElement).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
