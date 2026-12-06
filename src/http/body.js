import { HttpError } from "./httpErrors.js";

/**
 * Read the request body and parse it as JSON.
 *
 * - No body (or only spaces) gives undefined.
 * - A body that is not valid JSON gives a 400 INVALID_JSON.
 * - A body bigger than maxBytes gives a 413 PAYLOAD_TOO_LARGE.
 *
 * Note: when a body is too big we keep READING it but throw the data away,
 * instead of stopping. Stopping early can close the connection before the
 * client has received our error message.
 */
export async function readJsonBody(req, maxBytes) {
  const declared = Number(req.headers["content-length"]);
  let tooLarge = Number.isFinite(declared) && declared > maxBytes;

  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) tooLarge = true;
    if (!tooLarge) chunks.push(chunk);
  }

  if (tooLarge) {
    throw new HttpError(
      413,
      "PAYLOAD_TOO_LARGE",
      `The request body is larger than ${maxBytes} bytes.`,
    );
  }

  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim() === "") return undefined;

  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "INVALID_JSON", "The request body is not valid JSON.");
  }
}