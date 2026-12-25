import crypto from "node:crypto";
import { getPool } from "../db/pool.js";
import type { UserProfile } from "./authService.js";
import { loadCartSnapshot } from "./cartService.js";
import { AppError } from "./errors.js";
import { computeCartHash } from "./orderService.js";

const NEGATION_OR_EDIT_WORDS = new Set([
  "no",
  "not",
  "dont",
  "don't",
  "never",
  "cancel",
  "wait",
  "stop",
  "hold",
  "maybe",
  "but",
  "change",
  "swap",
  "instead",
  "remove",
  "add",
  "actually",
  "except",
  "only",
  "under",
  "without",
  "unless",
  "make",
  "switch",
  "different",
  "less",
  "more",
]);

const AFFIRMATIVE_REGEX =
  /^(yes|y|yeah|yep|yup|ok|okay|sure|confirm|confirmed|go ahead|place it|place the order|do it|looks good|approve|approved|yes please|yes confirm|confirm order|yes place it|yes i confirm|confirm again|yes proceed|confirm over budget|yes confirm over budget|yes confirm again)$/;

export function isStrictAffirmative(rawText: string): boolean {
  if (!rawText || rawText.includes("?")) return false;
  const normalized = rawText
    .trim()
    .toLowerCase()
    .replace(/[.!,]+$/g, "")
    .replace(/\s+/g, " ");

  if (!normalized) return false;

  const words = normalized.split(" ");
  for (const w of words) {
    if (NEGATION_OR_EDIT_WORDS.has(w)) {
      return false;
    }
  }

  return AFFIRMATIVE_REGEX.test(normalized);
}

export interface ConfirmActionInput {
  confirmation_id: string;
  step: 1 | 2;
}

export async function getOrCreateChatSession(
  userId: string,
  sessionId?: string
): Promise<{ id: string; turnIndex: number }> {
  const pool = getPool();

  if (sessionId) {
    const { rows } = await pool.query<{
      id: string;
      user_id: string;
      turn_index: number;
    }>("SELECT id, user_id, turn_index FROM chat_sessions WHERE id = $1", [
      sessionId,
    ]);
    if (rows.length > 0) {
      if (rows[0].user_id !== userId) {
        throw new AppError(403, "FORBIDDEN", "Chat session belongs to another user.");
      }
      return { id: rows[0].id, turnIndex: rows[0].turn_index };
    }
  }

  // Otherwise return latest session for user or create one
  const latest = await pool.query<{ id: string; turn_index: number }>(
    "SELECT id, turn_index FROM chat_sessions WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 1",
    [userId]
  );
  if (latest.rows.length > 0 && !sessionId) {
    return { id: latest.rows[0].id, turnIndex: latest.rows[0].turn_index };
  }

  const newId = sessionId ?? `chat_${crypto.randomUUID()}`;
  await pool.query(
    "INSERT INTO chat_sessions (id, user_id, turn_index) VALUES ($1, $2, 0)",
    [newId, userId]
  );
  return { id: newId, turnIndex: 0 };
}

export async function createNewChatSession(userId: string): Promise<string> {
  const newId = `chat_${crypto.randomUUID()}`;
  await getPool().query(
    "INSERT INTO chat_sessions (id, user_id, turn_index) VALUES ($1, $2, 0)",
    [newId, userId]
  );
  return newId;
}

export async function advanceTurnAndRecordConfirmation(params: {
  user: UserProfile;
  sessionId: string;
  messageText: string;
  confirmAction?: ConfirmActionInput;
}): Promise<{
  turnIndex: number;
  recordedStep: 1 | 2 | null;
  confirmationId: string | null;
}> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");

    const sessRes = await client.query<{ turn_index: number }>(
      `UPDATE chat_sessions
          SET turn_index = turn_index + 1,
              updated_at = NOW()
        WHERE id = $1 AND user_id = $2
        RETURNING turn_index`,
      [params.sessionId, params.user.id]
    );
    if (sessRes.rows.length === 0) {
      throw new AppError(404, "NOT_FOUND", "Chat session not found.");
    }
    const turnIndex = sessRes.rows[0].turn_index;

    await client.query(
      `INSERT INTO chat_messages (id, session_id, turn_index, role, content)
       VALUES ($1, $2, $3, 'user', $4)`,
      [`msg_${crypto.randomUUID()}`, params.sessionId, turnIndex, params.messageText]
    );

    let recordedStep: 1 | 2 | null = null;
    let confirmationId: string | null = null;

    const isAffirmative =
      Boolean(params.confirmAction) || isStrictAffirmative(params.messageText);

    if (isAffirmative) {
      const cart = await loadCartSnapshot(client, params.user);
      if (cart.items.length > 0 && cart.restaurant) {
        const cartHash = computeCartHash(params.user, cart);

        const confRes = await client.query<{
          id: string;
          preview_turn_index: number | null;
          first_confirm_turn_index: number | null;
          second_confirm_turn_index: number | null;
          requires_second_confirmation: boolean;
        }>(
          `SELECT id, preview_turn_index, first_confirm_turn_index,
                  second_confirm_turn_index, requires_second_confirmation
           FROM order_confirmations
           WHERE user_id = $1
             AND chat_session_id = $2
             AND consumed_at IS NULL
             AND expires_at > NOW()
             AND cart_version = $3
             AND cart_hash = $4
             AND ($5::text IS NULL OR id = $5)
           ORDER BY created_at DESC
           LIMIT 1
           FOR UPDATE`,
          [
            params.user.id,
            params.sessionId,
            cart.version,
            cartHash,
            params.confirmAction?.confirmation_id ?? null,
          ]
        );

        if (confRes.rows.length > 0) {
          const conf = confRes.rows[0];
          const previewTurn = conf.preview_turn_index ?? 0;

          if (
            conf.first_confirm_turn_index === null &&
            turnIndex > previewTurn &&
            (!params.confirmAction || params.confirmAction.step === 1)
          ) {
            await client.query(
              "UPDATE order_confirmations SET first_confirm_turn_index = $2 WHERE id = $1",
              [conf.id, turnIndex]
            );
            recordedStep = 1;
            confirmationId = conf.id;
          } else if (
            conf.requires_second_confirmation &&
            conf.first_confirm_turn_index !== null &&
            conf.second_confirm_turn_index === null &&
            turnIndex > conf.first_confirm_turn_index &&
            (!params.confirmAction || params.confirmAction.step === 2)
          ) {
            await client.query(
              "UPDATE order_confirmations SET second_confirm_turn_index = $2 WHERE id = $1",
              [conf.id, turnIndex]
            );
            recordedStep = 2;
            confirmationId = conf.id;
          }
        }
      }
    }

    await client.query("COMMIT");
    return { turnIndex, recordedStep, confirmationId };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function verifyConfirmationTurnForGenie(params: {
  userId: string;
  sessionId: string;
  confirmationId: string;
}): Promise<{
  confirm_over_budget: boolean;
  confirm_high_value: boolean;
}> {
  const { rows } = await getPool().query<{
    user_id: string;
    chat_session_id: string | null;
    preview_turn_index: number | null;
    first_confirm_turn_index: number | null;
    second_confirm_turn_index: number | null;
    requires_budget_confirmation: boolean;
    requires_second_confirmation: boolean;
    total: number;
  }>(
    `SELECT user_id, chat_session_id, preview_turn_index,
            first_confirm_turn_index, second_confirm_turn_index,
            requires_budget_confirmation, requires_second_confirmation, total
     FROM order_confirmations
     WHERE id = $1`,
    [params.confirmationId]
  );

  if (rows.length === 0) {
    throw new AppError(
      404,
      "CONFIRMATION_INVALID",
      "Confirmation ID not found. Please run preview_order first."
    );
  }
  const conf = rows[0];
  if (conf.user_id !== params.userId) {
    throw new AppError(403, "FORBIDDEN", "Confirmation belongs to another user.");
  }
  if (conf.chat_session_id && conf.chat_session_id !== params.sessionId) {
    throw new AppError(
      409,
      "CONFIRMATION_TURN_REQUIRED",
      "Confirmation belongs to a different chat session. Please preview again."
    );
  }

  const previewTurn = conf.preview_turn_index ?? 0;
  if (
    conf.first_confirm_turn_index === null ||
    conf.first_confirm_turn_index <= previewTurn
  ) {
    throw new AppError(
      409,
      "CONFIRMATION_TURN_REQUIRED",
      "Explicit user confirmation in a turn after preview_order is required before placing the order."
    );
  }

  if (conf.requires_second_confirmation) {
    if (
      conf.second_confirm_turn_index === null ||
      conf.second_confirm_turn_index <= conf.first_confirm_turn_index
    ) {
      throw new AppError(
        409,
        "HIGH_VALUE_RECONFIRM_REQUIRED",
        `Order total ₹${conf.total} is above ₹2,000 and requires a second explicit confirmation in a later turn before placing.`
      );
    }
  }

  return {
    confirm_over_budget: conf.requires_budget_confirmation
      ? conf.first_confirm_turn_index !== null
      : false,
    confirm_high_value: conf.requires_second_confirmation
      ? conf.second_confirm_turn_index !== null
      : false,
  };
}
