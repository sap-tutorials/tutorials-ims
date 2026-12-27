// srv/lib/chat-invocation.js
// Shared chat-setup used by BOTH the /chat/stream Express route (srv/server.js)
// and the A2A chat skill (srv/lib/a2a/skills.js). Extracted verbatim from the
// businessHandler so the two entrypoints cannot drift (#1220). Pure aside from
// the two awaited helpers it delegates to; does no DB read of its own — the
// caller passes `settings` (already read fresh) in.
import { toolsForContext } from './chat-orchestrator.js';
import { buildSystemPrompt } from './chat-context.js';

/**
 * @param {{pageContext:object, user:object, settings:object, isAdmin:boolean}} p
 * @returns {Promise<{system:string, tools:Array, effectivePageContext:object, memoryRefMap:Map<string,string>, userMemoryState:object|null}>}
 */
export async function buildChatInvocation({ pageContext = { kind: 'generic' }, user, settings, isAdmin = false }) {
  const effectivePageContext = { ...pageContext };
  if (effectivePageContext.kind === 'admin' && !isAdmin) {
    effectivePageContext.kind = 'generic'; // forged context — degrade gracefully
  }
  const nameInfo = {
    firstName: user?.attr?.given_name || user?.attr?.givenName || '',
    lastName:  user?.attr?.family_name || user?.attr?.familyName || ''
  };
  const memoryRefMap = new Map();

  // Joule Memory (#3476): when enabled on platform, build the system prompt first
  // so the turn's memoryRefMap (`m1..mN` -> UUID) and userMemoryState are resolved
  // once and shared with toolsForContext and streamChat without duplicate DB reads.
  if (settings?.memoryEnabled) {
    const memoryMeta = { user, memoryRefMap, userMemoryStateOut: null };
    const system = await buildSystemPrompt(effectivePageContext, nameInfo, settings, memoryMeta);
    const userMemoryState = memoryMeta.userMemoryStateOut ?? null;
    const tools = await toolsForContext({
      pageContext: effectivePageContext,
      isAdmin,
      user,
      settings,
      userMemoryState: userMemoryState ?? undefined,
    });
    return { system, tools, effectivePageContext, memoryRefMap, userMemoryState };
  }

  const tools = await toolsForContext({ pageContext: effectivePageContext, isAdmin });
  const system = await buildSystemPrompt(effectivePageContext, nameInfo, settings, { user });
  return { system, tools, effectivePageContext, memoryRefMap, userMemoryState: null };
}
