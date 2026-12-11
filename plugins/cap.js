const { line, FOOTER } = require('../utils/ui');
const path = require('path');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');


const FONT_FAMILY = 'Meme Impact';
const FONT_PATH = path.join(__dirname, '..', 'assets', 'fonts', 'Anton-Regular.ttf');

let fontRegistered = false;
function ensureFont() {
    if (fontRegistered) return;
    try {
        GlobalFonts.registerFromPath(FONT_PATH, FONT_FAMILY);
        fontRegistered = true;
    } catch (e) {
        console.error('Cap Plugin: could not load meme font, falling back to default:', e.message);
    }
}


function wrapText(ctx, text, maxWidth) {
    const words = text.split(/\s+/);
    const lines = [];
    let current = '';

    for (const word of words) {
        const attempt = current ? `${current} ${word}` : word;
        if (ctx.measureText(attempt).width > maxWidth && current) {
            lines.push(current);
            current = word;
        } else {
            current = attempt;
        }
    }
    if (current) lines.push(current);
    return lines;
}

function fitFontSize(ctx, text, imageWidth) {
    const maxWidth = imageWidth * 0.92;
    let size = Math.round(imageWidth / 8);
    size = Math.max(28, Math.min(size, 140));

    while (size > 18) {
        ctx.font = `${size}px "${FONT_FAMILY}"`;
        const lines = wrapText(ctx, text, maxWidth);
        if (lines.length <= 3) return { size, lines };
        size -= 4;
    }
    ctx.font = `${size}px "${FONT_FAMILY}"`;
    return { size, lines: wrapText(ctx, text, maxWidth) };
}

function drawCaption(ctx, canvasWidth, canvasHeight, text, position) {
    const upperText = text.toUpperCase();
    const { size, lines } = fitFontSize(ctx, upperText, canvasWidth);

    const lineHeight = size * 1.15;
    const padding = Math.max(12, Math.round(canvasWidth * 0.02));

    ctx.font = `${size}px "${FONT_FAMILY}"`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.lineWidth = Math.max(4, Math.round(size / 10));
    ctx.strokeStyle = '#000000';
    ctx.fillStyle = '#FFFFFF';

    const blockHeight = lines.length * lineHeight;
    let startY = position === 'top'
        ? padding
        : canvasHeight - blockHeight - padding;

    for (const line of lines) {
        ctx.strokeText(line, canvasWidth / 2, startY);
        ctx.fillText(line, canvasWidth / 2, startY);
        startY += lineHeight;
    }
}

async function downloadImageBuffer(imageMessageContent) {
    const stream = await downloadContentFromMessage(imageMessageContent, 'image');
    let buffer = Buffer.from([]);
    for await (const chunk of stream) {
        buffer = Buffer.concat([buffer, chunk]);
    }
    return buffer;
}

const runCap = async ({ sock, msg, remoteJid, param, args, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const prefixStr = PREFIX || prefix || '.';
    const text = (param || (Array.isArray(args) ? args.join(' ') : '') || '').trim();

    const isQuotedImage = msg?.quoted?.isMedia && msg?.quoted?.type === 'imageMessage';

    if (!isQuotedImage) {
        return await msg.reply(line(
            `(・∀・) Reply to an image with a caption to use this.\n` +
            `${prefixStr}cap TOP TEXT — single caption\n` +
            `${prefixStr}cap TOP TEXT | BOTTOM TEXT — top & bottom`
        ));
    }

    if (!text) {
        return await msg.reply(line(
            `(￢_￢) You forgot the actual text, baka.\n${prefixStr}cap TOP TEXT | BOTTOM TEXT`
        ));
    }

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    }

    try {
        ensureFont();

        const [topText, bottomText] = text.split('|').map(t => t?.trim()).filter(Boolean);

        const buffer = await downloadImageBuffer(msg.quoted.message.imageMessage);
        const image = await loadImage(buffer);

        const canvas = createCanvas(image.width, image.height);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0, image.width, image.height);

        if (topText) drawCaption(ctx, image.width, image.height, topText, 'top');
        if (bottomText) drawCaption(ctx, image.width, image.height, bottomText, 'bottom');

        const outBuffer = await canvas.encode('jpeg');

        await msg.reply({
            image: outBuffer,
            caption: FOOTER
        });

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
        }
    } catch (error) {
        console.error('Cap Plugin Error:', error);
        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        }
        await msg.reply(line('(╥﹏╥) The caption spell fizzled out. Try again?'));
    }
};

module.exports = {
    name: 'cap',
    aliases: ['caption', 'meme'],
    category: 'image',
    description: 'Adds meme-style top/bottom text to a replied image.',
    cooldown: 5,
    enabled: true,

    exec: async (ctx) => runCap(ctx),
    execute: async (ctx) => runCap(ctx)
};
