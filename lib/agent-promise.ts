// Janet sometimes ends a turn with only a promise to act ("I'll check the
// trip checklists.") and no tool call, so the person waits for an answer that
// never comes. The agent loop (amplify/functions/agent/handler.ts) nudges her
// once to do it when a turn ends like that.

const PROMISE_START =
  /^(?:ok(?:ay)?[,.!]?\s+|sure[,.!]?\s+|got it[,.!]?\s+)?(?:i'?ll|i will|i'?m going to|let me|pulling|checking|looking|fetching|getting|grabbing|on it|one (?:sec|moment|minute)|give me a (?:sec|moment|minute)|working on)/i;

/** A short reply that only says Janet is about to do something, without doing it or asking anything. */
export function onlyPromisesToAct(text: string): boolean {
  const t = text.trim().replace(/[’]/g, "'");
  if (!t || t.length > 200) return false;
  if (t.includes("?")) return false; // asking the person something is a real answer
  return PROMISE_START.test(t);
}

/** What Janet is told when she stopped after a promise. */
export const PROMISE_NUDGE =
  "(Home Hub) You said you'd do that but ended your turn without doing it, so nothing was checked or changed. Do it now with your tools, then give the answer. Don't apologize or mention this note.";
