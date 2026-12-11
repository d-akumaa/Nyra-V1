'use strict';
/**
 * The pack name and author stamped on every sticker the bot creates.
 *
 *   author    the sender's WhatsApp name (msg.pushName). If they have none, AUTHOR below.
 *   packname  PACKNAME, unless the command lets you name the pack (".sp cats-My Pack",
 *             ".spm My Pack", ".take My Pack", ".packname My Pack").
 *
 * Every sticker plugin follows this (sticker, soundsticker, tenor, klipy, pinterest, react, nsfwreacts,
 * packname, sp, spm, tg, take). One exception on purpose: soundsticker keeps its own special pack name
 * (❀𝑬𝒍 𝒔𝒐𝒏𝒊𝒅𝒐 𝒅𝒆 𝑨𝒌𝒖𝒎𝒂❀) and only takes the author from here.
 */
const PACKNAME = 'Nyra';
const AUTHOR = '𝚴𝚾𝚸𝚨:零';        // used when the sender has no WhatsApp name

const MAX_AUTHOR_LENGTH = 50;

// The name to stamp as the author. serialize.js sets pushName to 'User' when WhatsApp sent none,
// so that counts as "no name" too.
function authorFor(msg) {
    const raw = msg && typeof msg.pushName === 'string' ? msg.pushName : '';
    const name = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name || name.toLowerCase() === 'user') return AUTHOR;
    return Array.from(name).slice(0, MAX_AUTHOR_LENGTH).join('');
}

module.exports = { PACKNAME, AUTHOR, authorFor };
