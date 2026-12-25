export type ErrorCode =
  | "UNAUTHORIZED"
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "CONFLICT"
  | "VALIDATION_ERROR"
  | "RESTAURANT_CLOSED"
  | "DIET_VIOLATION"
  | "ALLERGEN_VIOLATION"
  | "OVER_BUDGET_CONFIRM_REQUIRED"
  | "MIXED_RESTAURANT_CART"
  | "EMPTY_CART"
  | "CONFIRMATION_INVALID"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_ALREADY_USED"
  | "CONFIRMATION_STALE"
  | "CONFIRMATION_TURN_REQUIRED"
  | "HIGH_VALUE_RECONFIRM_REQUIRED"
  | "CANCEL_NOT_ALLOWED"
  | "INVALID_QUANTITY";

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCode;
  readonly details?: Record<string, unknown>;
  readonly alternatives?: unknown[];

  constructor(
    statusCode: number,
    code: ErrorCode,
    message: string,
    options?: { details?: Record<string, unknown>; alternatives?: unknown[] }
  ) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = options?.details;
    this.alternatives = options?.alternatives;
  }

  toPayload() {
    return {
      ok: false as const,
      error: {
        code: this.code,
        message: this.message,
        ...(this.details ? { details: this.details } : {}),
        ...(this.alternatives ? { alternatives: this.alternatives } : {}),
      },
    };
  }
}
