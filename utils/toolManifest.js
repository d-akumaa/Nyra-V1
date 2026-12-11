'use strict';
/**
 * Plugin "tool" manifest: how a plugin tells the chatbot that it may be triggered from natural language.
 *
 *   module.exports = {
 *     name: 'play', aliases: [...], description: '...',
 *     tool: {
 *       natural: true,                         // opt-in. Without it a plugin is prefix-only (moderation, owner, ...)
 *       usage: 'play <song name or artist>',   // what follows the prefix, shown to the model as the call shape
 *       does: 'sends a song as audio',         // one short line for the model
 *       keywords: ['song', 'music', 'listen'], // words that make the model see this tool (name + aliases always count)
 *       fast: true,                            // optional: "nyra <name> <args>" runs with NO model call
 *       needs: 'text'                          // 'none' | 'text' | 'reply' | 'media': what the call needs from the chat
 *     }
 *   };
 *
 * The model only ever PICKS a command and its arguments. Running it goes through executeCommand, so
 * permissions, cooldowns and group/private rules all still apply.
 */

const NEEDS = ['none', 'text', 'reply', 'media'];
const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** @returns {null | {natural:true, usage:string, does:string, keywords:string[], fast:boolean, needs:string}} */
function normalizeTool(plugin) {
    const t = plugin && plugin.tool;
    if (!t || t.natural !== true) return null;
    const name = String(plugin.name || '').toLowerCase();
    const firstSentence = String(plugin.description || '').split(/(?<=[.!?])\s/)[0];
    const needs = NEEDS.includes(t.needs) ? t.needs : 'text';
    return {
        natural: true,
        usage: clean(t.usage, 80) || `${name} <text>`,
        does: clean(t.does, 90) || clean(firstSentence, 90),
        keywords: [...new Set((Array.isArray(t.keywords) ? t.keywords : []).map(k => clean(k, 30).toLowerCase()).filter(Boolean))],
        fast: t.fast === true,
        needs
    };
}

module.exports = { normalizeTool, NEEDS };
