import { DomainError, ErrorCodes } from "../domain/errors.js";

// EVERY error the server sends has the same shape:
//
//   { "error": { "code": "SOLD_OUT", "message": "..." } }
//
// A client (our own frontend, later) can then handle every failure the same
// way: look at error.code. Nothing else is ever sent: no stack trace, no file
// paths, no internal details.

/** An error that already knows its HTTP status. Thrown by the HTTP layer itself. */
export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

// Business-rule errors (DomainError) carry a code but know nothing about HTTP.
// This table is the ONE place that says which HTTP status each code becomes:
//   400  the request itself is wrong
//   401  we do not know who is asking
//   402  payment required (the payment was declined)
//   403  we know who is asking, but it is not theirs
//   404  the thing does not exist
//   409  the request is fine, but clashes with the current state of things
export const STATUS_BY_DOMAIN_CODE = Object.freeze({
  [ErrorCodes.VALIDATION]: 400,
  [ErrorCodes.UNAUTHENTICATED]: 401,
  [ErrorCodes.PAYMENT_DECLINED]: 402,
  [ErrorCodes.FORBIDDEN]: 403,
  [ErrorCodes.NOT_FOUND]: 404,
  [ErrorCodes.SOLD_OUT]: 409,
  [ErrorCodes.NOT_SOLD_OUT]: 409,
  [ErrorCodes.INVALID_STATE]: 409,
  [ErrorCodes.INVALID_TRANSITION]: 409,
  [ErrorCodes.ALREADY_CANCELLED]: 409,
  [ErrorCodes.ALREADY_WAITLISTED]: 409,
});

export function errorBody(code, message) {
  return { error: { code, message } };
}

/**
 * Turn ANY thrown value into { status, body } that is safe to send.
 *
 * - HttpError and DomainError were written by us with safe, human messages,
 *   so their code and message are sent.
 * - Anything else is a bug (a TypeError, a database failure...). Its details
 *   are logged on the SERVER and the client only gets a generic message.
 */
export function errorToResponse(error, logger = console) {
  if (error instanceof HttpError) {
    return { status: error.status, body: errorBody(error.code, error.message) };
  }

  if (
    error instanceof DomainError &&
    Object.hasOwn(STATUS_BY_DOMAIN_CODE, error.code)
  ) {
    return {
      status: STATUS_BY_DOMAIN_CODE[error.code],
      body: errorBody(error.code, error.message),
    };
  }

  // Unknown error, or a DomainError whose code nobody mapped to a status.
  logger.error(error);
  return {
    status: 500,
    body: errorBody("INTERNAL_ERROR", "Something went wrong on our side."),
  };
}