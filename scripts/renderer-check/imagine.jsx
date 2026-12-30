import {
  getChatSession,
  startChatRuntime,
} from "@/components/ide/chat/chat-runtime";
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
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 64 64"><rect width="64" height="64" fill="hsl(${hue * 7} 60% 70%)"/><circle cx="32" cy="32" r="18" fill="hsl(${hue * 7 + 180} 60% 45%)"/></svg>`;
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
  const history = [];
  window.fetch = async (input, init) => {
    const url = new URL(String(input), "http://fixture");
    if (url.pathname === "/api/project-file-raw")
      return new Response(picture(url.searchParams.get("filePath")), {
        headers: { "content-type": "image/svg+xml" },
      });
    if (url.pathname === "/api/project-files")
      return Response.json({ count: files.length, files });
    if (url.pathname === "/api/collection-history")
      return Response.json({ images: history });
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
    rememberHostCapabilities(["image-collections", "image-edits"]);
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
      savedPrompts: [{ id: "night", name: "Night", prompt: "make it night" }],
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
    button(messages.imagine.backToGallery).click();
    const openMenu = async (file) => {
      await waitFor(
        () => button(`${messages.common.more}: ${file}`),
        `${file} should be in the gallery`,
      );
      button(`${messages.common.more}: ${file}`).click();
    };
    const menuItem = (label) =>
      [...document.querySelectorAll('[role="menuitem"]')].find(
        (item) => item.innerText.trim() === label,
      );
    await openMenu("fox-2.png");
    await waitFor(
      () => menuItem(messages.imagine.useInChat),
      "An image's menu should offer it to the chat",
    );
    menuItem(messages.imagine.useInChat).click();
    await waitFor(
      () =>
        composer().value.includes("fox-2.png") &&
        document.activeElement === composer(),
      "Using an image should mention it in the message",
    );
    const type = (input, value) => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      ).set.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    type(composer(), `${composer().value}make it red`);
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

    // Editing: the change is described under the image, not in the chat.
    button(messages.imagine.backToGallery).click();
    await openMenu("fox-2.png");
    await waitFor(
      () => menuItem(messages.common.edit),
      "An image's menu should offer to edit it",
    );
    menuItem(messages.common.edit).click();
    const editBox = () => document.querySelector('textarea[name="image-edit"]');
    await waitFor(
      () => editBox() && document.activeElement === editBox(),
      "Editing should show the image with the caret in its box",
    );
    // The chat's + menu: files, and saved prompts put in this box.
    editBox()
      .form.querySelector(`button[title="${messages.chat.attachFile}"]`)
      .click();
    await waitFor(
      () => menuItem(messages.savedPrompts.addPrompt),
      "The edit box should have the chat's + menu",
    );
    menuItem(messages.savedPrompts.addPrompt).click();
    const saved = () =>
      [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
        item.innerText.startsWith("Night"),
      );
    await waitFor(saved, "The + menu should list saved prompts");
    saved().click();
    await waitFor(
      () => editBox().value === "make it night" && composer().value === "",
      "A saved prompt should go in the box whose menu was opened",
    );
    const picked = new DataTransfer();
    picked.items.add(new File(["hat"], "hat.txt", { type: "text/plain" }));
    editBox().form.dispatchEvent(
      new DragEvent("drop", { bubbles: true, dataTransfer: picked }),
    );
    await waitFor(
      () => editBox().form.innerText.includes("hat.txt"),
      "A file should attach to the edit",
    );
    type(editBox(), "add a hat");
    await waitFor(
      () => !button(messages.imagine.sendEdit).disabled,
      "A described edit can be sent",
    );
    button(messages.imagine.sendEdit).click();
    await waitFor(() => submitted.length === 2, "The edit was never sent");
    const edit = submitted[1].message;
    check(
      edit.metadata.imageEdit.file === "fox-2.png" &&
        edit.metadata.imageEdit.prompt === "add a hat" &&
        edit.parts.some((part) => part.text === "@fox-2.png add a hat") &&
        edit.parts.some((part) => part.filename === "hat.txt") &&
        submitted[1].projectReferences[0].path === "fox-2.png" &&
        composer().value === "",
      `The edit lost its image: ${JSON.stringify(submitted[1])}`,
    );
    await waitFor(
      () => !useIdeStore.getState().sendingChatIds[chat.id],
      "The sent edit never settled",
    );

    // Its image arrives: one tile, whose versions are reached from it.
    render(null);
    files.unshift("fox-3.png", "fox-4.png");
    history.push(
      { file: "fox-2.png", parent: null, prompt: "A fox", stack: "fox" },
      {
        file: "fox-4.png",
        parent: "fox-2.png",
        prompt: "add a hat",
        stack: "fox",
      },
      {
        file: "fox-3.png",
        parent: "fox-2.png",
        prompt: "make it night",
        stack: "fox",
      },
    );
    project.path = `${project.path}/edited`;
    useIdeStore.setState({
      messagesByChatId: { [chat.id]: [message] },
      projects: [{ ...project }],
    });
    mount();
    await waitFor(
      () => document.querySelectorAll("#root .aspect-square img").length === 3,
      `An image and its edits should be one tile: ${text()}`,
    );
    document
      .querySelector('#root .aspect-square button[aria-label="fox-3.png"]')
      .click();
    const versions = () =>
      document.querySelectorAll(
        `#root fieldset[aria-label="${messages.imagine.versions}"] button`,
      );
    await waitFor(
      () => versions().length === 3 && versions()[2].ariaCurrent === "true",
      "The latest version should show with those before it",
    );
    check(
      text().includes("make it night") && text().includes("from version 1"),
      `A version should say how it was made: ${text()}`,
    );
    check(
      button(messages.imagine.compare),
      "An edited version should compare with its source",
    );
    // Clicked, the image shows full size; Escape closes only that.
    const lightbox = () =>
      document.querySelector('[role="dialog"][data-open] img');
    const shown = () => document.querySelector('#root img[alt="fox-3.png"]');
    await waitFor(
      () => shown()?.closest("button"),
      "The shown image should load as a button",
    );
    shown().closest("button").click();
    await waitFor(
      () =>
        lightbox()?.alt === "fox-3.png" &&
        document.activeElement.closest('[role="dialog"]'),
      "Clicking the image should show it full size",
    );
    document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Escape",
      }),
    );
    await waitFor(() => !lightbox(), "Escape should close the full size image");
    check(
      versions().length === 3,
      "The image should stay open beside the chat",
    );
    versions()[0].click();
    await waitFor(
      () => versions()[0].ariaCurrent === "true" && editBox(),
      "An older version can be continued from",
    );

    // An edit seen being made shows its image once it is there.
    const setRunning = (running) =>
      useIdeStore.getState().setChatSending(chat.id, running);
    setRunning(true);
    getChatSession(chat.id).chat.messages = [edit];
    await waitFor(
      () => text().includes(messages.imagine.editing),
      "A running edit should show under its image",
    );
    files.unshift("fox-5.png");
    history.push({
      file: "fox-5.png",
      parent: "fox-2.png",
      prompt: "add a hat",
      stack: "fox",
    });
    getChatSession(chat.id).chat.messages = [
      edit,
      created("edit", "add a hat", ["fox-5.png"])[1],
    ];
    useIdeStore.getState().bumpProjectFilesRefreshKey(project.id);
    await waitFor(
      () => versions().length === 4 && versions()[3].ariaCurrent === "true",
      "The new version should replace the image it was made from",
    );
    setRunning(false);
    await waitFor(
      () => !text().includes(messages.imagine.editing),
      "A finished edit should stop showing as running",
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
