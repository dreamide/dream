import { startChatRuntime } from "@/components/ide/chat/chat-runtime";
import { useIdeStore } from "@/components/ide/ide-store";
import { ImagineSidebar } from "@/components/ide/imagine/imagine-sidebar";
import { ImagineWorkspace } from "@/components/ide/imagine/imagine-workspace";
import {
  forgetHostCapabilities,
  rememberHostCapabilities,
} from "@/components/ide/store/host-capabilities";
import messages from "@/i18n/messages/en.json";
import { connectionSupervisor } from "@/lib/connections/runtime";
import { createChatConfig, createProjectConfig } from "@/lib/ide-defaults";

const picture = (name) => {
  const hue = [...name].reduce((sum, letter) => sum + letter.charCodeAt(0), 0);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="hsl(${hue * 7} 60% 70%)"/><circle cx="32" cy="32" r="18" fill="hsl(${hue * 7 + 180} 60% 45%)"/></svg>`;
};

const created = (id, prompt, files) => [
  {
    id,
    role: "user",
    parts: [{ type: "text", text: prompt }],
  },
  {
    id: `${id}-reply`,
    role: "assistant",
    metadata: { provider: "openai" },
    parts: files.map((file, index) => ({
      type: "tool-generateImage",
      toolCallId: `${id}-${index}`,
      state: "output-available",
      input: { prompt },
      output: { file },
    })),
  },
];

/** Shows a collection's chat beside its images, and sends one back to it. */
export async function checkImagine({ check, render, theme, waitFor }) {
  const original = useIdeStore.getState();
  const originalFetch = window.fetch;
  const home = connectionSupervisor.get();
  const listing = original.providerModels.openai;
  const settings = {
    ...original.settings,
    defaultModel: "gpt-test",
    openAiSelectedModels: ["gpt-test"],
  };
  const project = {
    ...createProjectConfig(`/images/${theme}`, settings),
    name: "Foxes",
    standalone: { createdAt: "2026-01-01T00:00:00Z", kind: "dream.image" },
  };
  const chat = {
    ...createChatConfig(project, { title: "A fox in the snow" }),
    messageCount: 2,
    model: "gpt-test",
    provider: "openai",
  };
  project.ui = { ...project.ui, activeChatId: chat.id };
  const submitted = [];
  const files = ["fox.png", "fox-2.png", "sketch.png"];
  window.fetch = async (input, init) => {
    const url = new URL(String(input), "http://fixture");
    if (url.pathname === "/api/project-file-raw")
      return new Response(picture(url.searchParams.get("filePath")), {
        headers: { "content-type": "image/svg+xml" },
      });
    if (url.pathname === "/api/project-files")
      return Response.json({ count: files.length, files });
    if (url.pathname === "/api/chat/submit") {
      const body = JSON.parse(String(init.body));
      submitted.push(body);
      return Response.json({ duplicate: false, id: body.requestId });
    }
    if (url.pathname === "/api/chat/queue")
      return Response.json({ paused: false, runs: [] });
    if (url.pathname === "/api/catalog/changes")
      return Response.json({
        chatIds: [],
        conflicts: [],
        projectIds: [],
        removedChatIds: [],
        removedProjectIds: [],
      });
    return new Response("{}", { status: 404 });
  };
  const button = (label) =>
    [...document.querySelectorAll("#root button")].find(
      (item) =>
        !item.closest("[inert]") &&
        (item.innerText.trim() === label || item.ariaLabel === label),
    );
  const text = () => document.querySelector("#root").innerText;
  const stopRuntime = startChatRuntime();
  try {
    connectionSupervisor.set("ready");
    rememberHostCapabilities(["image-collections"]);
    useIdeStore.setState({
      activeProjectId: project.id,
      chats: [chat],
      homeCatalog: { error: null, loaded: true },
      messagesByChatId: { [chat.id]: [] },
      projects: [project],
      providerModels: {
        ...original.providerModels,
        openai: {
          ...listing,
          installed: true,
          models: [
            {
              id: "gpt-test",
              label: "GPT Test",
              reasoningEfforts: [],
              speedTiers: ["standard"],
            },
          ],
        },
      },
      settings,
      stateHydrated: true,
    });
    const mount = () =>
      render(
        <div className="flex h-screen bg-surface-50 text-foreground dark:bg-surface-900">
          <div className="relative w-64 shrink-0">
            <ImagineSidebar project={project} />
          </div>
          <div className="min-w-0 flex-1">
            <ImagineWorkspace active project={project} />
          </div>
        </div>,
      );

    files.length = 0;
    mount();
    await waitFor(
      () =>
        text().includes(messages.imagine.emptyTitle) &&
        text().includes(messages.imagine.noImages),
      "A new collection should show an empty chat and an empty folder",
    );

    render(null);
    files.push("fox-2.png", "fox.png", "sketch.png");
    project.path = `${project.path}/made`;
    useIdeStore.setState({
      messagesByChatId: {
        [chat.id]: created("one", "A fox in the snow", [
          "fox.png",
          "fox-2.png",
        ]),
      },
      projects: [{ ...project }],
    });
    mount();
    const composer = () =>
      document.querySelector(`#chat-panel-${chat.id} textarea`);
    const chatImages = () =>
      document.querySelectorAll(`#chat-panel-${chat.id} img[alt]`);
    await waitFor(
      () =>
        chatImages().length === 2 &&
        document.querySelectorAll("#root .aspect-square img").length === 3,
      `The chat and the folder's images should show together: ${text()}`,
    );
    check(composer(), "The chat should keep its composer beside the images");

    chatImages()[1].closest("button").click();
    await waitFor(
      () => button(messages.imagine.backToGallery),
      "An image in the chat should open beside it",
    );
    check(composer(), "The chat should stay while an image is shown");
    button(messages.imagine.useInChat).click();
    await waitFor(
      () =>
        composer().value.includes("fox-2.png") &&
        document.activeElement === composer(),
      "Using an image should mention it in the message",
    );
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    ).set.call(composer(), `${composer().value}make it red`);
    composer().dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(
      () => !composer().form.querySelector('[type="submit"]').disabled,
      "A described change can be sent",
    );
    composer().form.requestSubmit();
    await waitFor(() => submitted.length === 1, "The message was never sent");
    const { message, provider } = submitted[0];
    check(
      provider === "openai" &&
        message.parts.some(
          (part) => part.text?.trim() === "@fox-2.png make it red",
        ) &&
        message.metadata.projectReferences[0].path === "fox-2.png",
      `The message lost its image: ${JSON.stringify(submitted[0])}`,
    );
    await waitFor(
      () => !useIdeStore.getState().sendingChatIds[chat.id],
      "The sent message never settled",
    );

    // The fixture Host keeps no transcript, so the sent message is put in it.
    render(null);
    useIdeStore.setState({ messagesByChatId: { [chat.id]: [message] } });
    mount();
    const mention = () =>
      document.querySelector(
        `#chat-panel-${chat.id} [data-slot="badge"][title="fox-2.png"]`,
      );
    await waitFor(
      () => mention() && button("fox-2.png"),
      "A sent image mention should be a badge",
    );
    check(
      mention().closest("p")?.innerText.includes("make it red") &&
        mention().querySelector("svg, img"),
      "The image badge should have an icon and stay in the sentence",
    );
    mention().click();
    await waitFor(
      () => button(messages.imagine.backToGallery),
      "An image badge should open its image beside the chat",
    );

    const panels = document.querySelectorAll(
      ["files", "globe", "square-terminal", "inbox", "folder"]
        .map((icon) => `#root button svg.lucide-${icon}`)
        .join(),
    );
    check(
      panels.length === 0,
      `A collection should offer no panels: ${[...panels].map((icon) => icon.getAttribute("class"))}`,
    );
  } finally {
    render(null);
    stopRuntime();
    window.fetch = originalFetch;
    connectionSupervisor.set(home.status, home.error);
    forgetHostCapabilities();
    useIdeStore.setState(original, true);
  }
}
