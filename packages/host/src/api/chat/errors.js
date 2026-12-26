const isGeneric = (s) =>
  !s || s === "Error" || s === "error" || s === "Unknown error";

const appendError = (details, type, message, original) => {
  if (typeof type === "string" && type.length > 0)
    details.push(type.replaceAll("_", " "));
  if (
    typeof message === "string" &&
    !isGeneric(message) &&
    message !== original
  )
    details.push(message);
};

const appendResponse = (details, responseBody, msg) => {
  if (typeof responseBody !== "string" || !responseBody.length) return;
  try {
    const body = JSON.parse(responseBody);
    appendError(
      details,
      body?.error?.type ?? body?.error?.code,
      body?.error?.message ?? body?.message ?? body?.error_description,
      msg,
    );
  } catch {
    const trimmed = responseBody.trim();
    if (trimmed.length > 0 && trimmed.length < 500 && trimmed !== msg) {
      details.push(trimmed);
    }
  }
};

const appendCause = (details, error, msg) => {
  let cause = error.cause;
  const seen = new Set();
  while (cause && !seen.has(cause)) {
    seen.add(cause);
    const causeMsg =
      cause instanceof Error
        ? cause.message
        : typeof cause?.message === "string"
          ? cause.message
          : "";
    const causeCode =
      typeof cause?.code === "string" && !causeMsg.includes(cause.code)
        ? cause.code
        : "";
    const causeLocation =
      typeof cause?.address === "string" && !causeMsg.includes(cause.address)
        ? `${cause.address}${cause.port ? `:${cause.port}` : ""}`
        : "";
    const causeDetail = [causeMsg, causeCode, causeLocation]
      .filter(Boolean)
      .join(" ");
    if (!isGeneric(causeDetail) && causeDetail !== msg) {
      details.push(causeDetail);
      break;
    }
    cause = cause?.cause;
  }
};

export const formatStreamError = (error) => {
  if (error == null) return "An unknown error occurred.";
  if (typeof error === "string") return error || "An unknown error occurred.";
  if (typeof error !== "object") {
    return String(error) || "An unknown error occurred.";
  }

  const details = [];
  const rawErrorData =
    error.data && typeof error.data === "object" ? error.data : null;
  const statusCode =
    error.statusCode ??
    error.status ??
    rawErrorData?.statusCode ??
    rawErrorData?.status;
  if (statusCode) details.push(`[${statusCode}]`);

  const msg = error.message;
  if (!isGeneric(msg)) {
    details.push(msg);
  }

  if (typeof error.stderr === "string" && error.stderr.trim().length > 0) {
    details.push(error.stderr.trim());
  }

  const errData = rawErrorData?.error ?? rawErrorData;
  if (errData && typeof errData === "object") {
    appendError(details, errData.type ?? errData.code, errData.message, msg);
  }
  appendResponse(
    details,
    error.responseBody ?? rawErrorData?.responseBody,
    msg,
  );
  appendCause(details, error, msg);
  if (details.length > 0) return Array.from(new Set(details)).join(" — ");

  return "An unexpected error occurred. Check the server console for details.";
};
