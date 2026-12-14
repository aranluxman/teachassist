// Which secret does which job. API_KEY used to do all of them; separate
// secrets now sign sessions and seal saved logins, with API_KEY kept as a
// fallback so tokens and boxes made before the switch still work.
//   API_KEY         owner key for the standalone Worker, and the key behind
//                   each student's one-way id (it files their saved data in
//                   Supabase, so never change it)
//   SESSION_SECRET  signs the one-hour session tokens
//   VAULT_SECRET    seals saved logins ("locked boxes")
// The first key in each list signs or seals; every key in it is accepted.
import { loginRevoked } from "./vault.js";
import { readSessionWith } from "./session.js";

const distinct = (...keys) => [...new Set(keys.filter(Boolean))];

export const sessionKeys = (env) => distinct(env.SESSION_SECRET, env.API_KEY);
export const vaultKeys = (env) => distinct(env.VAULT_SECRET, env.API_KEY);
export const idKey = (env) => env.API_KEY || '';

/** Cloud data and chat must follow sign-out for the same device login.
 * Older one-hour tokens without a login ID require a fresh session. */
export async function studentSession(request, env) {
  const token = request.headers.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  const session = await readSessionWith(token, sessionKeys(env));
  if (!session?.subject || !session.loginId) return null;
  try {
    return await loginRevoked(env.CHAT_LIMITS, session.loginId) ? null : session;
  } catch {
    return { unavailable: true };
  }
}
