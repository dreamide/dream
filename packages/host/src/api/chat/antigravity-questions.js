const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export const ANTIGRAVITY_QUESTION_TOOL = "ask_question";

// agy sends each choice field with an optional sibling for its write-in answer.
export const parseAntigravityQuestions = (params) => {
  const { mode, requestedSchema } = params ?? {};
  if (
    mode !== "form" ||
    requestedSchema?.type !== "object" ||
    !isRecord(requestedSchema.properties)
  ) {
    return [];
  }

  const { properties } = requestedSchema;
  const questions = [];
  for (const [id, field] of Object.entries(properties)) {
    if (
      id.endsWith("_other") &&
      Object.hasOwn(properties, id.slice(0, -6)) &&
      field?.type === "string"
    ) {
      continue;
    }

    const multiSelect = field?.type === "array";
    const choices = multiSelect ? field.items?.anyOf : field?.oneOf;
    if (
      (!multiSelect && field?.type !== "string") ||
      typeof field.title !== "string" ||
      !Array.isArray(choices) ||
      choices.length === 0 ||
      !choices.every((choice) => typeof choice?.const === "string")
    ) {
      return [];
    }

    const writeIn = properties[`${id}_other`];
    questions.push({
      header: "",
      id,
      multiSelect,
      options: choices.map(({ const: value, title, description }) => ({
        description: typeof description === "string" ? description : "",
        label: typeof title === "string" ? title : value,
        value,
      })),
      question: field.title,
      writeInLabel:
        writeIn?.type === "string" && typeof writeIn.title === "string"
          ? writeIn.title
          : undefined,
    });
  }
  return questions;
};

export const readAntigravityQuestionResponse = (questions, reason) => {
  let response;
  try {
    response = JSON.parse(reason);
  } catch {
    return null;
  }
  if (
    !isRecord(response?.selectedOptions) ||
    !isRecord(response.writeInAnswers)
  ) {
    return null;
  }

  const answers = [];
  const content = [];
  for (const { id, multiSelect, options, writeInLabel } of questions) {
    const selected = Object.hasOwn(response.selectedOptions, id)
      ? response.selectedOptions[id]
      : [];
    const writeIn = Object.hasOwn(response.writeInAnswers, id)
      ? response.writeInAnswers[id]
      : "";
    if (
      !Array.isArray(selected) ||
      typeof writeIn !== "string" ||
      (writeIn && !writeInLabel) ||
      (!multiSelect && selected.length + Number(Boolean(writeIn)) > 1)
    ) {
      return null;
    }

    const labels = selected.map(
      (value) => options.find((option) => option.value === value)?.label,
    );
    if (labels.includes(undefined) || (!selected.length && !writeIn)) {
      return null;
    }
    if (selected.length) {
      content.push([id, multiSelect ? selected : selected[0]]);
    }
    if (writeIn) {
      content.push([`${id}_other`, writeIn]);
      labels.push(writeIn);
    }
    answers.push([id, labels.join(", ")]);
  }

  return {
    answers: Object.fromEntries(answers),
    content: Object.fromEntries(content),
  };
};
