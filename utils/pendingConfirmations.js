const pending = new Map();

function awaitConfirmation(chatJid, requesterJid, timeoutMs) {
    return new Promise((resolve) => {
        const timeoutHandle = setTimeout(() => {
            pending.delete(chatJid);
            resolve(null);
        }, timeoutMs);

        pending.set(chatJid, { requesterJid, resolve, timeoutHandle });
    });
}

function resolvePendingConfirmation(chatJid, senderJid, text) {
    const entry = pending.get(chatJid);
    if (!entry) return false;
    if (senderJid !== entry.requesterJid) return false;

    const normalized = (text || '').trim().toLowerCase();
    if (!['y', 'yes', 'n', 'no'].includes(normalized)) return false;

    clearTimeout(entry.timeoutHandle);
    pending.delete(chatJid);
    entry.resolve(normalized === 'y' || normalized === 'yes');
    return true;
}

function cancelPendingConfirmation(chatJid) {
    const entry = pending.get(chatJid);
    if (!entry) return;
    clearTimeout(entry.timeoutHandle);
    pending.delete(chatJid);
}

module.exports = { awaitConfirmation, resolvePendingConfirmation, cancelPendingConfirmation };
